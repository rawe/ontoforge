/**
 * The lock of app data writes on PostgreSQL (`appDataStore.ts`): one per
 * ontology, apart from the design lock, not taken by reads, and a conflict
 * after a bounded wait.
 */

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { holdDesignExclusive } from "../../../src/adapters/postgres/design.js";
import { withTransaction, type Querier } from "../../../src/adapters/postgres/errors.js";
import { ConflictError } from "../../../src/core/exceptions.js";
import { closeStores, getOntologyRegistry, getRuntimeStore, initStores } from "../../../src/core/ports.js";
import { wipeDatabase } from "../reset.js";

beforeAll(async () => {
  await initStores();
  await wipeDatabase();
  for (const key of ["one", "two"]) await getOntologyRegistry().createOntology(randomUUID(), key, null, null);
});

afterAll(async () => {
  await wipeDatabase();
  await closeStores();
});

const appData = async (key: string) => (await getRuntimeStore(key)).appData();

/** Run `work` while a transaction in ontology `one` holds what `hold` takes. */
async function whileHeld(hold: (querier: Querier) => Promise<unknown>, work: () => Promise<void>): Promise<void> {
  await withTransaction(
    async (querier) => {
      await hold(querier);
      await work();
    },
    "READ COMMITTED",
    "ont_one",
  );
}

describe("the app data lock", () => {
  it("refuses a write after 5 seconds as a conflict, changing nothing, while reads and other ontologies go on", async () => {
    const one = await appData("one");
    await one.put("c", "k", 1);
    await whileHeld(
      (querier) => querier.query(`SELECT pg_advisory_xact_lock(hashtextextended('ontoforge.app_data.ont_one', 0))`),
      async () => {
        const started = Date.now();
        const writes = Promise.allSettled([
          one.put("c", "k", 2),
          one.delete("c", "k"),
          one.batch([{ operation: "put", collection: "c", key: "other", value: 2 }]),
        ]);
        expect(await one.list("c", 50, 0)).toEqual([[{ collection: "c", key: "k", value: 1 }], 1]);
        expect(await (await appData("two")).put("c", "k", 2)).toBe(true);
        expect(Date.now() - started).toBeLessThan(3000);
        for (const result of await writes) {
          expect(result.status === "rejected" && result.reason).toBeInstanceOf(ConflictError);
        }
        expect(Date.now() - started).toBeGreaterThanOrEqual(4900);
      },
    );
    expect(await one.list("c", 50, 0)).toEqual([[{ collection: "c", key: "k", value: 1 }], 1]);
  }, 15000);

  it("does not wait for a design change", async () => {
    await whileHeld(holdDesignExclusive, async () => {
      const started = Date.now();
      await (await appData("one")).put("c", "during", 1);
      expect(Date.now() - started).toBeLessThan(3000);
    });
  });
});
