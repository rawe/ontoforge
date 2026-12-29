/**
 * The journal on PostgreSQL (`journalStore.ts`), where its promises rest on
 * locks and triggers: numbers in commit order with a writer waiting, the
 * wait before and not during it, a relation created while its entity goes,
 * a transaction that leaves out its entry, switching under readers and
 * writers, and the deletion of expired entries.
 */

import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { runQuery, withTransaction } from "../../../src/adapters/postgres/errors.js";
import { ConflictError, IdentityTakenError } from "../../../src/core/exceptions.js";
import {
  closeStores,
  getModelingStore,
  getOntologyRegistry,
  getRuntimeStore,
  initStores,
  type JournalScope,
  type RuntimeStore,
} from "../../../src/core/ports.js";
import { deleteExpiredEntries, startJournalRetention, stopJournalRetention } from "../../../src/runtime/journalRetention.js";
import { wipeDatabase } from "../reset.js";

type Row = Record<string, any>;

const NS = "ont_one";
const SCOPE: JournalScope = { entity: { thing: ["name", "text"] }, relation: { link: [] } };
const PLAIN = { search: null, propertyDefs: {} } as const;

let store: RuntimeStore;

beforeAll(async () => {
  await initStores();
});

afterAll(async () => {
  await wipeDatabase();
  await closeStores();
});

beforeEach(async () => {
  await wipeDatabase();
  for (const key of ["one", "two"]) await getOntologyRegistry().createOntology(randomUUID(), key, null, null);
  store = await getRuntimeStore("one");
  await settings({ enabled: true });
});

const settings = async (change: Row, key = "one") => (await getModelingStore(key)).journal().changeSettings(change);

async function sql(text: string, params: unknown[] = []): Promise<Row[]> {
  return (await runQuery(text, params, NS)).rows;
}

/** One transaction as the service runs it: `work`, then the entry. */
async function write<T>(work: (tx: RuntimeStore) => Promise<T>, on = store): Promise<T> {
  return on.transaction(await on.designRevision(), async (tx) => {
    const answer = await work(tx);
    await tx.journal().finish(null);
    return answer;
  });
}

const create = (tx: RuntimeStore, id: string, identity: string | null = null) =>
  tx.createEntities([{ entityTypeKey: "thing", entityId: id, properties: { name: id }, identity, ...PLAIN }]);
const rename = (tx: RuntimeStore, id: string, name: string, identity?: string) =>
  tx.updateEntities([
    { entityTypeKey: "thing", entityId: id, setProperties: { name }, removeProperties: [], identity, ...PLAIN },
  ]);
const link = (tx: RuntimeStore, id: string, from: string, to: string) =>
  tx.createRelations([
    { relationTypeKey: "link", relationId: id, fromEntityId: from, toEntityId: to, properties: {}, ...PLAIN },
  ]);

async function things(count: number): Promise<string[]> {
  const ids = Array.from({ length: count }, () => randomUUID());
  await write(async (tx) => {
    for (const id of ids) await create(tx, id);
  });
  return ids;
}

const list = async (query: Row = {}) =>
  (await store.journal().entries({ after: 0, limit: 1000, objectId: null, maxObjects: 100, ...query }, SCOPE))!;
const seqs = async (): Promise<number[]> => (await list()).entries.map((entry) => entry.seq);

function gate(): { opened: Promise<void>; open: () => void } {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

/** Wait until `n` statements of this database wait for a lock. */
async function waitingForLocks(n: number): Promise<void> {
  await vi.waitFor(
    async () => {
      const [row] = await sql(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()`,
      );
      expect(row!.n).toBeGreaterThanOrEqual(n);
    },
    { timeout: 4000, interval: 20 },
  );
}

describe("numbers", () => {
  it("follow the commit order: a second writer waits for the first one's commit; another ontology does not", async () => {
    const [a, b] = (await things(2)) as [string, string];
    const [finished, release] = [gate(), gate()];
    const design = await store.designRevision();
    const first = store.transaction(design, async (tx) => {
      await rename(tx, a, "first");
      await tx.journal().finish(null);
      finished.open();
      await release.opened;
    });
    await finished.opened;
    const second = write((tx) => rename(tx, b, "second"));
    await waitingForLocks(1);
    expect(await seqs()).toEqual([1]);
    await settings({ enabled: true }, "two");
    const two = await getRuntimeStore("two");
    await write((tx) => create(tx, randomUUID()), two);
    expect((await two.journal().entries({ limit: 10, objectId: null, maxObjects: 100 }, SCOPE))!.head).toBe(1);
    release.open();
    await Promise.all([first, second]);
    const { entries } = await list();
    expect(entries.map(({ seq, objects }) => [seq, objects!.map((object) => object.id)])).toEqual([
      [1, expect.any(Array)], [2, [a]], [3, [b]],
    ]);
  });

  it("have no gap when the first writer rolls back, or fails at COMMIT, after taking one", async () => {
    const [a, b] = (await things(2)) as [string, string];
    const [finished, release] = [gate(), gate()];
    const first = store.transaction(await store.designRevision(), async (tx) => {
      await rename(tx, a, "first");
      await tx.journal().finish(null);
      finished.open();
      await release.opened;
      throw new Error("rolled back");
    });
    await finished.opened;
    const second = write((tx) => rename(tx, b, "second"));
    await waitingForLocks(1);
    release.open();
    await expect(first).rejects.toThrow("rolled back");
    await second;
    expect(await seqs()).toEqual([1, 2]);
    expect((await list()).entries[1]!.objects![0]!.id).toBe(b);
  });

  it("a wait past 5 seconds is a conflict that changes nothing", async () => {
    const [a, b] = (await things(2)) as [string, string];
    await withTransaction(
      async (querier) => {
        await querier.query(`SELECT 1 FROM journal FOR UPDATE`);
        const began = Date.now();
        await expect(write((tx) => rename(tx, b, "late"))).rejects.toBeInstanceOf(ConflictError);
        expect(Date.now() - began).toBeGreaterThanOrEqual(4900);
        // Who changes nothing takes no number and does not wait.
        await write((tx) => rename(tx, a, a));
      },
      "READ COMMITTED",
      NS,
    );
    expect((await sql(`SELECT props->>'name' AS name FROM entity WHERE id = $1`, [b]))[0]!.name).toBe(b);
    expect(await seqs()).toEqual([1]);
  }, 15_000);

  it("two writers of one identity end in one entry and one conflict, never in a deadlock", async () => {
    for (let round = 0; round < 20; round++) {
      const [a, b] = [randomUUID(), randomUUID()];
      const identity = `same-${round}`;
      const direct = write((tx) => create(tx, a, identity));
      // As a commit does: checked at the end, but before the entry.
      const commit = write(async (tx) => {
        await tx.setIdentityCheck("deferred");
        await create(tx, b, identity);
        await tx.setIdentityCheck("immediate");
      });
      const results = await Promise.allSettled([direct, commit]);
      const refused = results.filter((result) => result.status === "rejected");
      expect(refused).toHaveLength(1);
      expect(refused[0]!.reason).toBeInstanceOf(IdentityTakenError);
    }
    expect(await seqs()).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  }, 30_000);
});

describe("capturing", () => {
  it("names every relation that goes with its entity, one created just before included", async () => {
    const [hub, ...others] = (await things(202)) as [string, ...string[]];
    const links = others.map(() => randomUUID());
    await write(async (tx) => {
      for (const [i, id] of links.slice(0, 200).entries()) {
        await (i % 2 === 0 ? link(tx, id, hub, others[i]!) : link(tx, id, others[i]!, hub));
      }
    });
    const [linked, release] = [gate(), gate()];
    const late = write(async (tx) => {
      await link(tx, links[200]!, hub, others[200]!);
      linked.open();
      await release.opened;
    });
    await linked.opened;
    const gone = write((tx) => tx.deleteEntities([{ typeKey: "thing", id: hub, search: null }]));
    await waitingForLocks(1);
    release.open();
    await Promise.all([late, gone]);
    const head = (await list()).head;
    const { entry } = (await store.journal().entry(head, { limit: 1000, offset: 0, objectId: hub }, SCOPE))!;
    expect(entry!.objectCount).toBe(202);
    expect(entry!.objects!.map((object) => object.id).sort()).toEqual([hub, ...links].sort());
    expect(entry!.objects!.every((object) => object.action === "delete")).toBe(true);
  });

  it("an object written more than once in a transaction is named once, from its first to its last state, or not at all", async () => {
    const [a, b, c] = (await things(3)) as [string, string, string];
    const made = randomUUID();
    const never = randomUUID();
    await write(async (tx) => {
      await rename(tx, a, "x");
      await rename(tx, a, "y");
      await rename(tx, b, "x");
      await rename(tx, b, b);
      await create(tx, made);
      await rename(tx, made, "made");
      await create(tx, never);
      await tx.deleteEntities([{ typeKey: "thing", id: never, search: null }]);
      await rename(tx, c, "x");
      await tx.deleteEntities([{ typeKey: "thing", id: c, search: null }]);
    });
    const { entry } = (await store.journal().entry(2, { limit: 100, offset: 0, objectId: null }, SCOPE))!;
    expect(new Map(entry!.objects!.map((object) => [object.id, object.action]))).toEqual(
      new Map([[a, "update"], [made, "create"], [c, "delete"]]),
    );
    const values = async (id: string) => {
      const { object } = (await store.journal().object(2, id, SCOPE))!;
      return [object!.before, object!.after];
    };
    expect(await values(a)).toEqual([{ name: a }, { name: "y" }]);
    expect(await values(made)).toEqual([null, { name: "made" }]);
    expect(await values(c)).toEqual([{ name: c }, null]);
  });

  it("costs a large transaction no more for what it captured before, in a journal with statistics", async () => {
    // Many small entries, analyzed: the planner expects one object per entry.
    const count = 6000;
    const ids = Array.from({ length: count + 1 }, () => randomUUID());
    const entity = (id: string) => ({ entityTypeKey: "thing", entityId: id, properties: { name: id }, identity: null, ...PLAIN });
    const relations = () =>
      ids.slice(1).map((to) => ({
        relationTypeKey: "link", relationId: randomUUID(), fromEntityId: ids[0]!, toEntityId: to, properties: {}, ...PLAIN,
      }));
    for (let i = 0; i < 50; i++) await things(1);
    await sql(`ANALYZE journal_object`);
    const timed = async (tx: RuntimeStore) => {
      const began = performance.now();
      await tx.createRelations(relations());
      return performance.now() - began;
    };
    // The same statement after 6,000 captured objects, and after none.
    const after = await write(async (tx) => {
      await tx.createEntities(ids.map(entity));
      return timed(tx);
    });
    const alone = await write(timed);
    expect(after).toBeLessThan(alone * 4);
  }, 30_000);

  it("a transaction that changes data and writes no entry fails, and so does one from outside", async () => {
    const [a] = (await things(1)) as [string];
    await expect(store.transaction(await store.designRevision(), (tx) => rename(tx, a, "x"))).rejects.toThrow();
    await expect(sql(`UPDATE entity SET props = props || '{"name": "x"}'`)).rejects.toThrow();
    // A change to nothing the journal records is no change to it.
    await sql(`UPDATE entity SET updated_at = now()`);
    expect((await sql(`SELECT props->>'name' AS name FROM entity`))[0]!.name).toBe(a);
    expect(await seqs()).toEqual([1]);
  });
});

describe("switching", () => {
  it("waits for a running write and is refused after 5 seconds", async () => {
    const [a] = (await things(1)) as [string];
    const [writing, release] = [gate(), gate()];
    const running = write(async (tx) => {
      await rename(tx, a, "x");
      writing.open();
      await release.opened;
    });
    await writing.opened;
    await expect(settings({ enabled: false })).rejects.toBeInstanceOf(ConflictError);
    release.open();
    await running;
    expect(await seqs()).toEqual([1, 2]);
  }, 15_000);

  it("never tears a read or a write: each answer is of one journal, each write whole in it or not at all", async () => {
    const [a, b] = (await things(2)) as [string, string];
    let running = true;
    let [on, off] = [0, 0];
    const reader = async (): Promise<void> => {
      while (running) {
        const answer = await store.journal().entries({ after: 0, limit: 1000, objectId: null, maxObjects: 100 }, SCOPE);
        if (answer === null) off++;
        else {
          on++;
          expect(answer.oldest).toBe(1);
          expect(answer.entries.map((entry) => entry.seq)).toEqual(Array.from({ length: answer.head }, (_, i) => i + 1));
          for (const entry of answer.entries) expect(entry.objectCount).toBe(2);
        }
      }
    };
    const writer = async (name: string): Promise<void> => {
      for (let i = 0; running; i++) {
        await write(async (tx) => {
          await tx.updateEntities([a, b].map((id) => ({
            entityTypeKey: "thing", entityId: id, setProperties: { name: `${name}-${i}` }, removeProperties: [], ...PLAIN,
          })));
        });
      }
    };
    const all = Promise.all([reader(), reader(), writer("x"), writer("y")]);
    for (let i = 0; i < 30; i++) {
      await settings({ enabled: i % 2 === 1 });
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    running = false;
    await all;
    expect(Math.min(on, off)).toBeGreaterThan(5);
  }, 60_000);
});

describe("retention", () => {
  afterEach(stopJournalRetention);

  /** Entries 1 to `count`; those named in `days` are that many days old. */
  async function aged(count: number, days: (seq: number) => number): Promise<void> {
    const [a] = (await things(1)) as [string];
    for (let i = 2; i <= count; i++) await write((tx) => rename(tx, a, `${i}`));
    for (const seq of await seqs()) {
      await sql(`UPDATE journal_entry SET at = now() - make_interval(days => $2) WHERE seq = $1`, [seq, days(seq)]);
    }
  }

  it("deletes expired entries with their objects from the oldest on, up to the first that is not", async () => {
    // Entry 4 is old by a clock set back; nothing may be missing in the middle.
    await aged(6, (seq) => (seq <= 2 || seq === 4 ? 8 : 6));
    await deleteExpiredEntries();
    expect(await seqs()).toEqual([1, 2, 3, 4, 5, 6]);
    await settings({ retentionDays: 9 });
    await deleteExpiredEntries();
    expect(await seqs()).toEqual([1, 2, 3, 4, 5, 6]);
    await settings({ retentionDays: 7 });
    await deleteExpiredEntries();
    expect(await list()).toMatchObject({ head: 6, oldest: 3 });
    expect(await seqs()).toEqual([3, 4, 5, 6]);
    expect((await sql(`SELECT count(*)::int AS n FROM journal_object`))[0]!.n).toBe(4);
    await settings({ retentionDays: 1 });
    await deleteExpiredEntries();
    expect(await list()).toMatchObject({ head: 6, oldest: 7, entries: [] });
    // The numbers go on.
    await things(1);
    expect(await list()).toMatchObject({ head: 7, oldest: 7 });
  });

  it("works in portions; two runs and writers beside them do not disturb each other", async () => {
    await aged(1, () => 0);
    await sql(`INSERT INTO journal_entry (seq, entry_id, at)
               SELECT i, gen_random_uuid(), now() - make_interval(days => 1000 - i) FROM generate_series(2, 900) i`);
    await sql(`UPDATE journal SET head = 900`);
    await sql(`UPDATE journal_entry SET at = now() - interval '2000 days' WHERE seq = 1`);
    await settings({ retentionDays: 500 });
    expect(await store.journal().deleteExpired(100)).toBe(100);
    const [a] = (await things(1)) as [string];
    await Promise.all([
      deleteExpiredEntries(),
      deleteExpiredEntries(),
      ...Array.from({ length: 10 }, (_, i) => write((tx) => rename(tx, a, `${i}`))),
    ]);
    await deleteExpiredEntries();
    // From the table: the entries made here name no object, so no list has them.
    const left = (await sql(`SELECT seq::int FROM journal_entry ORDER BY seq`)).map((row) => row.seq as number);
    expect(left[0]).toBe(501);
    expect(left.at(-1)).toBe(911);
    expect(left).toEqual(Array.from({ length: left.length }, (_, i) => left[0]! + i));
  });

  it("gives way to another run and does not wait for a writer", async () => {
    await aged(3, () => 8);
    await settings({ retentionDays: 7 });
    await withTransaction(
      async (querier) => {
        await querier.query(`SELECT 1 FROM journal FOR UPDATE`);
        await querier.query(
          `SELECT pg_advisory_xact_lock(hashtextextended('ontoforge.journal_retention.' || current_schema(), 0))`,
        );
        expect(await store.journal().deleteExpired(100)).toBe(0);
      },
      "READ COMMITTED",
      NS,
    );
    await withTransaction(
      async (querier) => {
        await querier.query(`SELECT 1 FROM journal FOR UPDATE`);
        expect(await store.journal().deleteExpired(100)).toBe(3);
      },
      "READ COMMITTED",
      NS,
    );
  });

  it("runs right after the start, and an off journal is left alone", async () => {
    await aged(2, () => 8);
    await settings({ retentionDays: 7 });
    await settings({ retentionDays: 1 }, "two");
    startJournalRetention();
    await vi.waitFor(async () => expect((await list()).oldest).toBe(3), { timeout: 4000 });
    await stopJournalRetention();
  });
});
