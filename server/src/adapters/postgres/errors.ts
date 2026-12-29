/**
 * The adapter's two database doors and driver-error translation.
 *
 * Port contract rule 4 (`core/ports.ts`): driver exceptions never cross
 * the port. This module is the only place in the adapter that imports
 * `pg` — it owns the connection pool and exports exactly two query
 * doors:
 *
 * - `runQuery(sql, params)` — a single statement via `pool.query`, plus
 *   `runArrayQuery`, the same door in `rowMode: "array"` for the OQL
 *   compiler's positional result contract.
 * - `withTransaction(work)` — `pool.connect()`, `BEGIN` … `COMMIT`, with
 *   `ROLLBACK` + `release()` on failure. Any method issuing two or more
 *   statements uses it, reads included; there is deliberately no bare
 *   `withClient`.
 * - `withBoundTransaction(work)` — door two for the store a
 *   `RuntimeStore.transaction` binds: while `work` runs, every statement
 *   goes through its one connection, and a pool checkout is an assertion
 *   failure, never a silent second connection.
 *
 * Besides them, `listen` holds a dedicated connection for `LISTEN` — the
 * search worker's wake-up — and issues no other statement.
 *
 * Every door takes an optional `namespace` — the ontology binding. A
 * bound call runs inside a transaction whose first statement is
 * `SET LOCAL search_path TO <namespace>, public`, so every unqualified
 * name in the statement resolves inside that ontology's namespace and
 * the setting can never leak to another pooled connection (`SET LOCAL`
 * dies with the transaction). An unbound call runs against the
 * connection's default namespace, exactly as before.
 *
 * `pg` has no single error hierarchy (server errors are `DatabaseError`;
 * connection failures are plain `Error`s), so the catch is placed instead
 * of filtered: translation happens only at the driver boundaries —
 * connect and query. `work` receives a thin `Querier` wrapper, never the
 * raw `PoolClient`; code between statements sits outside every catch, so
 * domain exceptions and programming errors propagate as themselves.
 *
 * Named-constraint violations that a service pre-check already guards are
 * translated to the exact domain error the pre-check would have raised
 * had it won the race (the truth table below). A lock not available
 * (55P03: NOWAIT, or `lock_timeout`) is a `ConflictError`. Everything
 * else becomes `StoreError`: 22P02 (a bug above the `isUuid` guard, never a phantom
 * not-found), 23502/23514 (adapter bugs), 40001/40P01 (no automatic
 * retry), and the connection/resource classes 08/53/57. What was withheld
 * from the client is logged against the error's `errorId`.
 */

import { AsyncLocalStorage } from "node:async_hooks";

import pg from "pg";
import type { PoolClient } from "pg";

import { settings } from "../../config.js";
import {
  ConflictError,
  IdentityTakenError,
  NotFoundError,
  OntoForgeError,
  StoreError,
} from "../../core/exceptions.js";
import type { Row } from "../../core/ports.js";
import { observePool } from "../../metrics.js";
import { quoteIdent } from "./oql/bindings.js";

/** A statement result with every driver type stripped. */
export interface DbResult {
  rows: Row[];
  rowCount: number;
}

/** The statement surface handed to `withTransaction` work functions. */
export interface Querier {
  query(text: string, params?: unknown[]): Promise<DbResult>;
}

/** Transaction isolation. REPEATABLE READ is used only by modeling's
 * `getFullSchema`, runtime's `getFullSchemaWithLensInclusions` (their
 * coherent-snapshot obligation), the app data lists (a page and its total
 * of one state) and the journal's reads (an answer of one journal);
 * everything else stays at the READ COMMITTED default. */
export type IsolationLevel = "READ COMMITTED" | "REPEATABLE READ";

let pool: pg.Pool | null = null;

/** Set while the work of a bound transaction runs (`withBoundTransaction`). */
const boundWork = new AsyncLocalStorage<true>();

/**
 * Create the process-lifetime pool from the config surface and verify
 * connectivity (the one sanctioned translation site outside the
 * doors).
 *
 * The DSN is parsed once into a fully discrete `pg` config — never
 * `connectionString` plus discrete credentials mixed, whose merge
 * semantics are a version-dependent sharp edge in `pg`. Credentials ride
 * separately in `DB_USER`/`DB_PASSWORD`; libpq env vars are not used.
 * The pool opens at most `DB_POOL_SIZE` connections; its counts are
 * reported as metrics.
 */
export async function initPool(): Promise<void> {
  pool = new pg.Pool({ ...connectionConfig(settings.DB_URI), max: settings.DB_POOL_SIZE });
  observePool("ontology", () => pool);
  try {
    await pool.query("SELECT 1");
  } catch (exc) {
    const failed = pool;
    pool = null;
    await failed.end().catch(() => undefined);
    throw toStoreError(exc);
  }
}

/** The discrete connection settings for `uri`, credentials from the config surface. */
function connectionConfig(uri: string): pg.ClientConfig {
  const url = new URL(uri);
  return {
    host: url.hostname,
    port: url.port === "" ? 5432 : Number(url.port),
    database: url.pathname.replace(/^\//, ""),
    user: settings.DB_USER,
    password: settings.DB_PASSWORD,
  };
}

/** A `LISTEN` subscription on a connection of its own. */
export interface Listener {
  /** True once closed or once the connection was lost. */
  readonly closed: boolean;
  close(): Promise<void>;
}

/**
 * Door three: `LISTEN` on one channel over a dedicated connection — a
 * pooled one would be handed back with the subscription on it. It goes to
 * `DB_LISTEN_URI` when set: a transaction-mode pooler in front of `DB_URI`
 * cannot hold a subscription. Each notification's payload goes to
 * `onNotify`. A lost connection is logged
 * and ends the subscription (`closed`); the caller subscribes again.
 */
export async function listen(channel: string, onNotify: (payload: string) => void): Promise<Listener> {
  const client = new pg.Client(connectionConfig(settings.DB_LISTEN_URI ?? settings.DB_URI));
  let closed = false;
  client.on("notification", (message) => {
    if (message.channel === channel) onNotify(message.payload ?? "");
  });
  client.on("error", (exc) => {
    if (!closed) console.warn(`LISTEN ${channel} connection lost: ${exc.message}`);
    closed = true;
    void client.end().catch(() => undefined);
  });
  try {
    await client.connect();
    await client.query(`LISTEN ${quoteIdent(channel)}`);
  } catch (exc) {
    await client.end().catch(() => undefined);
    throw translate(exc);
  }
  return {
    get closed() {
      return closed;
    },
    async close() {
      if (closed) return;
      closed = true;
      await client.end().catch(() => undefined);
    },
  };
}

export async function closePool(): Promise<void> {
  if (pool !== null) {
    await pool.end();
    pool = null;
  }
}

function getPool(): pg.Pool {
  if (boundWork.getStore() === true) {
    throw new Error("Pool checkout inside a bound transaction: every statement must use its connection");
  }
  if (pool === null) {
    throw new Error("PostgreSQL pool not initialized");
  }
  return pool;
}

/** The `SET LOCAL` that binds a transaction to one ontology's namespace.
 * `public` stays on the path for the pgvector type; the namespace comes
 * first, so every unqualified name resolves there. */
export function searchPathStatement(namespace: string): string {
  return `SET LOCAL search_path TO ${quoteIdent(namespace)}, public`;
}

/**
 * The one transaction skeleton every multi-statement or bound path
 * shares: connect, BEGIN (with isolation), the optional namespace
 * `SET LOCAL`, the work, COMMIT — with ROLLBACK + `release()` on
 * failure. The bracket statements are translated here; `work` receives
 * the raw client and translates at its own statement boundaries, so
 * code between statements sits outside every catch and domain
 * exceptions propagate as themselves.
 */
async function inTransaction<T>(
  isolation: IsolationLevel,
  namespace: string | undefined,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const active = getPool();
  let client: PoolClient;
  try {
    client = await active.connect();
  } catch (exc) {
    throw translate(exc);
  }
  let committed = false;
  try {
    try {
      await client.query(
        isolation === "REPEATABLE READ" ? "BEGIN ISOLATION LEVEL REPEATABLE READ" : "BEGIN",
      );
      if (namespace !== undefined) {
        await client.query(searchPathStatement(namespace));
      }
    } catch (exc) {
      throw translate(exc);
    }
    const result = await work(client);
    try {
      await client.query("COMMIT");
    } catch (exc) {
      throw translate(exc);
    }
    committed = true;
    return result;
  } finally {
    if (!committed) {
      // The failure that got us here is what matters; a rollback error
      // on a broken connection must not mask it.
      await client.query("ROLLBACK").catch(() => undefined);
    }
    client.release();
  }
}

/** Door one: a single statement on the shared pool. Bound calls run the
 * statement inside a transaction carrying the namespace's search path. */
export async function runQuery(
  text: string,
  params?: unknown[],
  namespace?: string,
): Promise<DbResult> {
  if (namespace !== undefined) {
    return withTransaction((querier) => querier.query(text, params), "READ COMMITTED", namespace);
  }
  const active = getPool();
  try {
    const result = await active.query(text, params);
    return { rows: result.rows as Row[], rowCount: result.rowCount ?? 0 };
  } catch (exc) {
    throw translate(exc);
  }
}

/**
 * Door one in `rowMode: "array"`: positional rows instead of key/value
 * ones. The OQL compiler names its own columns — several of them may
 * repeat, and only the compiled plan knows which is which — so the
 * result rows must arrive in projection order, unkeyed.
 */
export async function runArrayQuery(
  text: string,
  params?: unknown[],
  namespace?: string,
): Promise<unknown[][]> {
  if (namespace !== undefined) {
    return inTransaction("READ COMMITTED", namespace, async (client) => {
      try {
        const result = await client.query({ text, values: params, rowMode: "array" });
        return result.rows as unknown[][];
      } catch (exc) {
        throw translate(exc);
      }
    });
  }
  const active = getPool();
  try {
    const result = await active.query({ text, values: params, rowMode: "array" });
    return result.rows as unknown[][];
  } catch (exc) {
    throw translate(exc);
  }
}

/** Door two: `work` runs inside one transaction on one connection. */
export async function withTransaction<T>(
  work: (querier: Querier) => Promise<T>,
  isolation: IsolationLevel = "READ COMMITTED",
  namespace?: string,
): Promise<T> {
  return inTransaction(isolation, namespace, (client) => {
    const querier: Querier = {
      async query(text: string, params?: unknown[]): Promise<DbResult> {
        try {
          const result = await client.query(text, params);
          return { rows: result.rows as Row[], rowCount: result.rowCount ?? 0 };
        } catch (exc) {
          throw translate(exc);
        }
      },
    };
    return work(querier);
  });
}

/**
 * Door two for a bound store: `work` runs inside one READ COMMITTED
 * transaction on one connection, COMMIT on return, ROLLBACK on throw.
 * Until `work` settles, a pool checkout from its async context — a nested
 * transaction, a door call that bypasses the querier — is an assertion
 * failure.
 */
export async function withBoundTransaction<T>(
  work: (querier: Querier) => Promise<T>,
  namespace?: string,
): Promise<T> {
  return withTransaction((querier) => boundWork.run(true, () => work(querier)), "READ COMMITTED", namespace);
}

/** Log a driver failure and return the `StoreError` that replaces it:
 * SQLSTATE, constraint
 * name, driver message, and stack go to the server log against the
 * generated `errorId`; the client message stays the generic default. */
export function toStoreError(exc: unknown): StoreError {
  const error = new StoreError();
  const storage =
    exc instanceof pg.DatabaseError
      ? ` [sqlstate ${exc.code ?? "?"}, constraint ${exc.constraint ?? "-"}]`
      : "";
  if (exc instanceof Error) {
    error.cause = exc;
    console.error(
      `Storage failure ${error.errorId}:${storage} ${exc.name}: ${exc.message}`,
      exc.stack ?? "",
    );
  } else {
    console.error(`Storage failure ${error.errorId}: ${String(exc)}`);
  }
  return error;
}

/** Translate whatever the driver threw at a door boundary. */
function translate(exc: unknown): OntoForgeError {
  if (exc instanceof pg.DatabaseError) {
    // lock_not_available: a NOWAIT lock, or a wait past `lock_timeout`.
    if (exc.code === "55P03") {
      return new ConflictError(LOCKED_MESSAGE);
    }
    const domain = translateConstraint(exc);
    if (domain !== null) {
      return domain;
    }
  }
  return toStoreError(exc);
}

/** The answer to a lock that could not be taken (55P03). */
export const LOCKED_MESSAGE = "Another operation holds this data; try again";

/** The insert-side FK constraints whose vanished parent is an entity. */
const ENTITY_FKS = new Set(["relation_from_fk", "relation_to_fk"]);

/** The relation-type endpoint FKs: NotFound on the insert side, Conflict
 * when their RESTRICT fires on an entity-type DELETE. */
const ENDPOINT_FKS = new Set(["relation_type_source_fk", "relation_type_target_fk"]);

/** The entity type's name-property FK (deferred). */
const NAME_PROPERTY_FK = "entity_type_name_property_fk";

/**
 * The named-constraint truth table: one lookup, keyed by the constraint
 * name PG reports plus the violation direction, mapping to the exact
 * domain error the service pre-check would have raised had it won the
 * race. PG distinguishes the directions by SQLSTATE: the insert-side
 * check raises 23503 (foreign_key_violation) while a firing `ON DELETE
 * RESTRICT` raises 23001 (restrict_violation). The table only claims
 * constraints whose pre-check already exists; anything else falls
 * through to `StoreError` (rule 4's "violations the code did not
 * anticipate"). The two upsert arbiters (`assistant_agent_key_unique`,
 * `saved_query_key_unique`) never surface — they arbitrate `ON CONFLICT`.
 */
function translateConstraint(exc: pg.DatabaseError): OntoForgeError | null {
  const constraint = exc.constraint;
  if (constraint === undefined) {
    return null;
  }
  const value = detailKeyValue(exc.detail) ?? "unknown";
  switch (exc.code) {
    case "23503": // insert side: the parent vanished between pre-check and INSERT
      if (
        constraint === "assistant_retriever_lens_fk" ||
        constraint === "assistant_navigator_lens_fk" ||
        constraint === "changeset_lens_fk"
      ) {
        return new NotFoundError("Lens not found");
      }
      if (ENTITY_FKS.has(constraint)) {
        return new NotFoundError(`Entity '${value}' not found`);
      }
      if (ENDPOINT_FKS.has(constraint)) {
        return new NotFoundError(`Entity type '${value}' not found`);
      }
      // Deferred, so it fires at commit — on either side, the name
      // property went missing underneath the service's pre-check.
      if (constraint === NAME_PROPERTY_FK) {
        return new ConflictError(
          `Property '${value}' is the name property of its entity type. ` +
            "Choose another name property first.",
        );
      }
      return null;
    case "23001": // delete side: RESTRICT fired on an entity-type DELETE
      if (ENDPOINT_FKS.has(constraint)) {
        return new ConflictError(
          `Entity type '${value}' is referenced by one or more relation types`,
        );
      }
      return null;
    case "23505":
      switch (constraint) {
        case "assistant_retriever_key_unique":
          return new ConflictError("Retriever key already exists in the target lens");
        case "assistant_navigator_key_unique":
          return new ConflictError("Navigator key already exists in the target lens");
        case "ontology_key_unique":
          return new ConflictError(`Ontology with key '${value}' already exists`);
        case "ontology_display_name_unique":
          return new ConflictError(`Ontology with display name '${value}' already exists`);
        case "lens_key_unique":
          return new ConflictError(`Lens with key '${value}' already exists`);
        case "lens_name_unique":
          return new ConflictError(`Lens with name '${value}' already exists`);
        case "entity_type_key_unique":
          return new ConflictError(`Entity type with key '${value}' already exists`);
        case "relation_type_key_unique":
          return new ConflictError(`Relation type with key '${value}' already exists`);
        case "property_def_entity_key_unique":
        case "property_def_relation_key_unique":
          return new ConflictError(`Property with key '${value}' already exists on this type`);
        case "lens_includes_entity_unique":
          return new ConflictError("Entity type is already included in this lens");
        case "lens_includes_relation_unique":
          return new ConflictError("Relation type is already included in this lens");
        case "lens_includes_search_index_unique":
          return new ConflictError("Search index is already included in this lens");
        case "search_index_key_unique":
          return new ConflictError(`Search index with key '${value}' already exists`);
        // The one constraint no pre-check fully guards: concurrent writes,
        // and a changeset commit's deferred check (ADR 0033).
        case IDENTITY_UNIQUE:
          return identityTaken(exc.detail);
        default:
          return null;
      }
    default:
      return null;
  }
}

/** The entity identity's unique constraint, over `(type_key, identity)`. */
export const IDENTITY_UNIQUE = "entity_identity_unique";

/** The identity refusal for a violation of `IDENTITY_UNIQUE`: the type key
 * and the identity from its DETAIL. A type key never holds `, `, so the
 * identity is everything after the first one, whatever it holds. */
function identityTaken(detail: string | undefined): IdentityTakenError {
  const match = /^Key \(type_key, identity\)=\((?<type>[^,]*), (?<identity>.*)\) already exists/s.exec(
    detail ?? "",
  );
  return new IdentityTakenError(match?.groups?.["type"] ?? "unknown", match?.groups?.["identity"] ?? "unknown");
}

/**
 * Extract the interesting value from a constraint violation's DETAIL
 * line, `Key (col[, col])=(value[, value]) …`. For a single-column key
 * the whole value is returned verbatim (it may contain commas); for a
 * composite key the last component is the one worth naming (the leading
 * components are uuids, which never contain `, `).
 */
function detailKeyValue(detail: string | undefined): string | null {
  if (detail === undefined) {
    return null;
  }
  const match = /^Key \((?<cols>[^)]+)\)=\((?<vals>.*)\) /.exec(detail);
  if (!match?.groups) {
    return null;
  }
  const cols = (match.groups["cols"] as string).split(", ");
  const vals = match.groups["vals"] as string;
  if (cols.length === 1) {
    return vals;
  }
  const parts = vals.split(", ");
  return parts[parts.length - 1] ?? null;
}
