/**
 * `AppDataStore` on PostgreSQL: one row per record in the `app_data` table
 * of an ontology's namespace.
 *
 * - The value column is `json`, not `jsonb`: nothing filters by content,
 *   and `jsonb` refuses `\u0000` in a string. Values travel as JSON text.
 * - Every write runs in its own transaction and first takes an exclusive
 *   transaction-scoped advisory lock keyed by the namespace, so two
 *   batches naming the same records in different orders never deadlock.
 *   A wait past the lock timeout is the doors' 55P03, a conflict. It is
 *   not the design lock (`design.ts`): app data is no part of the design
 *   and no write of it waits for a design change. Reads take no lock.
 */

import type { AppDataOperation, AppDataRecord, AppDataStore } from "../../core/ports.js";
import { runQuery, withTransaction, type Querier } from "./errors.js";

/** How long a write waits for the app data write before it. */
const LOCK_TIMEOUT = "5s";

const LOCK_KEY = "hashtextextended('ontoforge.app_data.' || current_schema(), 0)";

export class PostgresAppDataStore implements AppDataStore {
  constructor(private readonly namespace: string) {}

  /** One write transaction, holding the ontology's app data. */
  private write<T>(work: (querier: Querier) => Promise<T>): Promise<T> {
    return withTransaction(
      async (querier) => {
        await querier.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
        await querier.query(`SELECT pg_advisory_xact_lock(${LOCK_KEY})`);
        return work(querier);
      },
      "READ COMMITTED",
      this.namespace,
    );
  }

  async get(collection: string, key: string): Promise<AppDataRecord | null> {
    const result = await runQuery(
      `SELECT value FROM app_data WHERE collection = $1 AND key = $2`,
      [collection, key],
      this.namespace,
    );
    const row = result.rows[0];
    return row === undefined ? null : { collection, key, value: row["value"] };
  }

  async list(collection: string, limit: number, offset: number): Promise<[AppDataRecord[], number]> {
    return withTransaction(
      async (querier) => {
        const total = await querier.query(`SELECT count(*)::int AS total FROM app_data WHERE collection = $1`, [
          collection,
        ]);
        const page = await querier.query(
          `SELECT key, value FROM app_data WHERE collection = $1 ORDER BY key LIMIT $2 OFFSET $3`,
          [collection, limit, offset],
        );
        return [
          page.rows.map((row) => ({ collection, key: row["key"] as string, value: row["value"] })),
          total.rows[0]!["total"] as number,
        ];
      },
      "REPEATABLE READ",
      this.namespace,
    );
  }

  async collections(limit: number, offset: number): Promise<[string[], number]> {
    return withTransaction(
      async (querier) => {
        const total = await querier.query(`SELECT count(DISTINCT collection)::int AS total FROM app_data`);
        const page = await querier.query(
          `SELECT DISTINCT collection FROM app_data ORDER BY collection LIMIT $1 OFFSET $2`,
          [limit, offset],
        );
        return [page.rows.map((row) => row["collection"] as string), total.rows[0]!["total"] as number];
      },
      "REPEATABLE READ",
      this.namespace,
    );
  }

  async put(collection: string, key: string, value: unknown): Promise<boolean> {
    return this.write(async (querier) => {
      const params = [collection, key, JSON.stringify(value)];
      // The lock keeps every other write out between the two statements.
      const replaced = await querier.query(
        `UPDATE app_data SET value = $3::json WHERE collection = $1 AND key = $2`,
        params,
      );
      if (replaced.rowCount > 0) return false;
      await querier.query(`INSERT INTO app_data (collection, key, value) VALUES ($1, $2, $3::json)`, params);
      return true;
    });
  }

  async delete(collection: string, key: string): Promise<boolean> {
    return this.write(async (querier) => {
      const result = await querier.query(`DELETE FROM app_data WHERE collection = $1 AND key = $2`, [collection, key]);
      return result.rowCount > 0;
    });
  }

  /** One statement for every `put`, one for every `delete`. */
  async batch(operations: AppDataOperation[]): Promise<void> {
    const puts = operations.filter((operation) => operation.operation === "put");
    const deletes = operations.filter((operation) => operation.operation === "delete");
    const names = (records: { collection: string; key: string }[]): string[][] => [
      records.map((record) => record.collection),
      records.map((record) => record.key),
    ];
    await this.write(async (querier) => {
      if (deletes.length > 0) {
        await querier.query(
          `DELETE FROM app_data a USING unnest($1::text[], $2::text[]) AS d(collection, key)
           WHERE a.collection = d.collection AND a.key = d.key`,
          names(deletes),
        );
      }
      if (puts.length > 0) {
        await querier.query(
          `INSERT INTO app_data (collection, key, value)
           SELECT p.collection, p.key, p.value::json
           FROM unnest($1::text[], $2::text[], $3::text[]) AS p(collection, key, value)
           ON CONFLICT (collection, key) DO UPDATE SET value = EXCLUDED.value`,
          [...names(puts), puts.map((record) => JSON.stringify(record.value))],
        );
      }
    });
  }
}
