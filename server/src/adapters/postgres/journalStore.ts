/**
 * `JournalStore` on PostgreSQL: the `journal` row with the settings and the
 * last sequence number, one `journal_entry` row per entry and one
 * `journal_object` row per entity or relation it names, in an ontology's
 * namespace.
 *
 * - Capturing is the triggers' work (`journalStatements`, `ddl.ts`): they
 *   see every write of `entity` and `relation`, the foreign keys' cascades
 *   included. They stand in every ontology and are disabled while its
 *   journal is off. The transaction names its entry in the setting
 *   `ontoforge.journal_entry`; the captured rows wait for that entry, which
 *   the deferred foreign key demands at COMMIT.
 * - `finish` takes the next number by updating the `journal` row, whose
 *   lock holds until COMMIT: numbers have no gap, and who reads one can
 *   read every one before it. It is the last lock a transaction waits for,
 *   so it closes no cycle with another.
 * - Switching holds the design exclusively (`design.ts`), so no write is
 *   captured in part. Off empties the tables with TRUNCATE. A read
 *   therefore first locks the tables against it and only then takes its
 *   snapshot; under REPEATABLE READ alone a TRUNCATE would empty them
 *   underneath it.
 * - Only `object` reads the values; the lists tell what is in scope from
 *   the type and the `properties` column.
 */

import type {
  DesignRevision,
  JournalEntriesQuery,
  JournalEntryObjects,
  JournalEntryRecord,
  JournalObjectRecord,
  JournalScope,
  JournalSettings,
  JournalState,
  JournalStore,
  Row,
  StagedAction,
  StagedKind,
} from "../../core/ports.js";
import { holdDesignExclusive, readDesign } from "./design.js";
import { runQuery, withTransaction, type Querier } from "./errors.js";
import { isUuid } from "./rows.js";

/** The id of the transaction's entry. */
const ENTRY = "current_setting('ontoforge.journal_entry')::uuid";

const RETENTION_LOCK = "hashtextextended('ontoforge.journal_retention.' || current_schema(), 0)";

/** The scope as rows; its parameter is always the first. */
const SCOPE = `scope AS MATERIALIZED (
  SELECT * FROM jsonb_to_recordset($1::jsonb) AS s (kind text, type_key text, properties text[]))`;

/** The objects `o` in scope. */
const IN_SCOPE = `journal_object o JOIN scope s ON s.kind = o.kind AND s.type_key = o.type_key
       AND (o.action <> 'update' OR o.properties && s.properties)`;

const OBJECT_COLS = "o.object_id, o.kind, o.type_key, o.action, o.from_id, o.to_id, o.properties";

/** The condition that `o` is the object `param`, or a relation at it. */
function touches(param: string): string {
  return `(o.object_id = ${param}::uuid OR o.from_id = ${param}::uuid OR o.to_id = ${param}::uuid)`;
}

/** Name the entry that the transaction's changes are captured under. */
export async function openJournalEntry(querier: Querier): Promise<void> {
  await querier.query(`SELECT set_config('ontoforge.journal_entry', gen_random_uuid()::text, true)`);
}

function scopeRows(scope: JournalScope): string {
  return JSON.stringify(
    (["entity", "relation"] as const).flatMap((kind) =>
      Object.entries(scope[kind]).map(([typeKey, properties]) => ({ kind, type_key: typeKey, properties })),
    ),
  );
}

function toSettings(row: Row | undefined): JournalSettings {
  return { enabled: row!.enabled as boolean, retentionDays: row!.retention_days as number | null };
}

/** `bigint` arrives as text; sequence numbers stay far below 2^53. */
function toEntry(row: Row): JournalEntryRecord {
  return { seq: Number(row.seq), at: row.at as Date, note: row.note as string | null };
}

function toObject(row: Row, scope: JournalScope): JournalObjectRecord {
  const kind = row.kind as StagedKind;
  const typeKey = row.type_key as string;
  const properties = row.properties as string[] | null;
  return {
    id: row.object_id as string,
    kind,
    typeKey,
    action: row.action as StagedAction,
    fromId: row.from_id as string | null,
    toId: row.to_id as string | null,
    properties: properties && properties.filter((key) => scope[kind][typeKey]!.includes(key)),
  };
}

export class PostgresJournalStore implements JournalStore {
  /** `bound`: the connection of the runtime store's transaction. */
  constructor(
    private readonly namespace: string,
    private readonly bound?: Querier,
  ) {}

  async settings(): Promise<JournalSettings> {
    return toSettings((await runQuery(`SELECT enabled, retention_days FROM journal`, [], this.namespace)).rows[0]);
  }

  async changeSettings(change: Partial<JournalSettings>): Promise<JournalSettings> {
    const current = await this.settings();
    const changes = (from: JournalSettings): boolean =>
      (change.enabled ?? from.enabled) !== from.enabled ||
      (change.retentionDays === undefined ? from.retentionDays : change.retentionDays) !== from.retentionDays;
    if (!changes(current)) return current;
    return withTransaction(
      async (querier) => {
        await holdDesignExclusive(querier);
        const held = toSettings((await querier.query(`SELECT enabled, retention_days FROM journal`)).rows[0]);
        const next = { ...held, ...change };
        if (next.enabled !== held.enabled) {
          for (const table of ["entity", "relation"]) {
            await querier.query(`ALTER TABLE ${table} ${next.enabled ? "ENABLE" : "DISABLE"} TRIGGER USER`);
          }
          await querier.query(`UPDATE journal SET head = 0`);
          await querier.query(`TRUNCATE journal_entry, journal_object`);
        }
        const result = await querier.query(
          `UPDATE journal SET enabled = $1, retention_days = $2 RETURNING enabled, retention_days`,
          [next.enabled, next.retentionDays],
        );
        return toSettings(result.rows[0]);
      },
      "READ COMMITTED",
      this.namespace,
    );
  }

  async finish(note: string | null): Promise<void> {
    if (this.bound === undefined) {
      throw new Error("finish runs inside a bound store only");
    }
    const captured = await this.bound.query(
      `SELECT EXISTS (SELECT 1 FROM journal_object WHERE entry_id = ${ENTRY}) AS captured`,
    );
    if (captured.rows[0]!.captured !== true) return;
    await this.bound.query(
      `WITH next AS (UPDATE journal SET head = head + 1 RETURNING head)
       INSERT INTO journal_entry (seq, entry_id, at, note)
       SELECT head, ${ENTRY}, clock_timestamp(), $1 FROM next`,
      [note],
    );
  }

  /** One read of a journal that is on, from one snapshot; null while it is off. */
  private read<T>(work: (querier: Querier, design: DesignRevision, head: number) => Promise<T>): Promise<T | null> {
    return withTransaction(
      async (querier) => {
        await querier.query(`LOCK TABLE journal, journal_entry, journal_object IN ACCESS SHARE MODE`);
        const journal = (await querier.query(`SELECT enabled, head FROM journal`)).rows[0]!;
        if (journal.enabled !== true) return null;
        return work(querier, await readDesign(querier, this.namespace), Number(journal.head));
      },
      "REPEATABLE READ",
      this.namespace,
    );
  }

  entries(
    { after, before, limit, objectId, maxObjects }: JournalEntriesQuery,
    scope: JournalScope,
  ): Promise<(JournalState & { entries: JournalEntryObjects[] }) | null> {
    return this.read(async (querier, design, head) => {
      const first = await querier.query(`SELECT min(seq) AS oldest FROM journal_entry`);
      const oldest = first.rows[0]!.oldest === null ? head + 1 : Number(first.rows[0]!.oldest);

      const params: unknown[] = [scopeRows(scope), limit];
      const bind = (value: unknown): string => `$${params.push(value)}`;
      const range = [
        ...(after === undefined ? [] : [`e.seq > ${bind(after)}`]),
        ...(before === undefined ? [] : [`e.seq < ${bind(before)}`]),
      ];
      // Every entry counted in turn from the start of the range until the
      // page is full; with an object, its few rows found by index first.
      const counted =
        objectId === null
          ? `journal_entry e CROSS JOIN LATERAL (
               SELECT count(*)::int AS objects FROM ${IN_SCOPE} WHERE o.entry_id = e.entry_id) c`
          : `journal_entry e JOIN (
               SELECT o.entry_id, count(*)::int AS objects FROM ${IN_SCOPE}
                WHERE ${touches(bind(isUuid(objectId) ? objectId : null))} GROUP BY o.entry_id) c USING (entry_id)`;
      const page = await querier.query(
        `WITH ${SCOPE}
         SELECT e.seq, e.entry_id, e.at, e.note, c.objects FROM ${counted}
          WHERE ${[...range, "c.objects > 0"].join(" AND ")}
          ORDER BY e.seq ${after === undefined ? "DESC" : "ASC"} LIMIT $2`,
        params,
      );

      const small = page.rows.filter((row) => (row.objects as number) <= maxObjects).map((row) => row.entry_id);
      const listed = new Map<unknown, JournalObjectRecord[]>(small.map((id) => [id, []]));
      if (small.length > 0) {
        const objectParams: unknown[] = [scopeRows(scope), small];
        if (objectId !== null) objectParams.push(objectId);
        const objects = await querier.query(
          `WITH ${SCOPE}
           SELECT o.entry_id, ${OBJECT_COLS} FROM ${IN_SCOPE}
            WHERE o.entry_id = ANY($2::uuid[])${objectId === null ? "" : ` AND ${touches("$3")}`}
            ORDER BY o.entry_id, o.kind, o.object_id`,
          objectParams,
        );
        for (const row of objects.rows) listed.get(row.entry_id)!.push(toObject(row, scope));
      }
      const entries = page.rows.map((row) => ({
        ...toEntry(row),
        objectCount: row.objects as number,
        objects: listed.get(row.entry_id) ?? null,
      }));
      return { head, oldest, design, entries };
    });
  }

  entry(
    seq: number,
    { limit, offset, objectId }: { limit: number; offset: number; objectId: string | null },
    scope: JournalScope,
  ): Promise<{ design: DesignRevision; entry: JournalEntryObjects | null } | null> {
    return this.read(async (querier, design) => {
      const params: unknown[] = [scopeRows(scope), seq];
      let filter = "true";
      if (objectId !== null) {
        params.push(isUuid(objectId) ? objectId : null);
        filter = touches("$3");
      }
      const found = await querier.query(
        `WITH ${SCOPE}
         SELECT e.seq, e.at, e.note, c.shown, c.objects FROM journal_entry e CROSS JOIN LATERAL (
           SELECT count(*)::int AS shown, (count(*) FILTER (WHERE ${filter}))::int AS objects
             FROM ${IN_SCOPE} WHERE o.entry_id = e.entry_id) c
          WHERE e.seq = $2`,
        params,
      );
      const row = found.rows[0];
      if (row === undefined || row.shown === 0) return { design, entry: null };
      const objects = await querier.query(
        `WITH ${SCOPE}
         SELECT ${OBJECT_COLS} FROM ${IN_SCOPE}
          WHERE o.entry_id = (SELECT entry_id FROM journal_entry WHERE seq = $2) AND ${filter}
          ORDER BY o.kind, o.object_id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset],
      );
      return {
        design,
        entry: {
          ...toEntry(row),
          objectCount: row.objects as number,
          objects: objects.rows.map((object) => toObject(object, scope)),
        },
      };
    });
  }

  object(seq: number, objectId: string, scope: JournalScope): ReturnType<JournalStore["object"]> {
    return this.read(async (querier, design) => {
      if (!isUuid(objectId)) return { design, object: null };
      const result = await querier.query(
        `WITH ${SCOPE}
         SELECT e.seq, e.at, e.note, ${OBJECT_COLS}, o.before, o.after
           FROM ${IN_SCOPE} JOIN journal_entry e ON e.entry_id = o.entry_id
          WHERE e.seq = $2 AND o.object_id = $3`,
        [scopeRows(scope), seq, objectId],
      );
      const row = result.rows[0];
      if (row === undefined) return { design, object: null };
      const object = toObject(row, scope);
      const shown = new Set(scope[object.kind][object.typeKey]);
      const visible = (values: unknown): Row | null =>
        values === null ? null : Object.fromEntries(Object.entries(values as Row).filter(([key]) => shown.has(key)));
      return { design, object: { ...toEntry(row), ...object, before: visible(row.before), after: visible(row.after) } };
    });
  }

  /** The objects go with their entries. Writers are not waited for: the
   * `journal` row is only read. */
  async deleteExpired(limit: number): Promise<number> {
    return withTransaction(
      async (querier) => {
        const lock = await querier.query(`SELECT pg_try_advisory_xact_lock(${RETENTION_LOCK}) AS taken`);
        if (lock.rows[0]!.taken !== true) return 0;
        const deleted = await querier.query(
          `WITH first AS (
             SELECT seq, bool_and(now() - at > make_interval(days => retention_days)) OVER (ORDER BY seq) AS expired
               FROM (SELECT seq, at FROM journal_entry ORDER BY seq LIMIT $1) oldest CROSS JOIN journal
              WHERE enabled AND retention_days IS NOT NULL)
           DELETE FROM journal_entry e USING first WHERE e.seq = first.seq AND first.expired`,
          [limit],
        );
        return deleted.rowCount;
      },
      "READ COMMITTED",
      this.namespace,
    );
  }
}
