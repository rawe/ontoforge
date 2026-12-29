/**
 * The app data store of the persistence port (`AppDataStore`): values come
 * back as the same JSON value, names compare exactly and sort by code
 * point, pages and their totals, all-or-nothing batches, and writers that
 * wait for each other instead of deadlocking.
 */

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { AppDataOperation, AppDataStore } from "../../src/core/ports.js";
import { closeStores, getOntologyRegistry, getRuntimeStore, initStores } from "../../src/core/ports.js";
import { wipeDatabase } from "./reset.js";

let store: AppDataStore;

beforeAll(async () => {
  await initStores();
});

afterAll(async () => {
  await wipeDatabase();
  await closeStores();
});

beforeEach(async () => {
  await wipeDatabase();
  await getOntologyRegistry().createOntology(randomUUID(), "one", null, null);
  store = (await getRuntimeStore("one")).appData();
});

const put = (collection: string, key: string, value: unknown): AppDataOperation => ({ operation: "put", collection, key, value });
const remove = (collection: string, key: string): AppDataOperation => ({ operation: "delete", collection, key });

/** Values that a store could plausibly change or refuse. */
const VALUES: Record<string, unknown> = {
  object: { remoteId: "c91e", nested: { list: [1, { deep: null }] }, empty: {} },
  list: [1, "two", null, [], [[]]],
  text: "plain",
  emptyText: "",
  number: -12.5e-7,
  integer: 9007199254740991,
  true: true,
  false: false,
  null: null,
  nul: "a\u0000b",
  nulInKey: { "\u0000": "\u0000" },
  emoji: "👩‍👩‍👧 Ünit 漢字",
  loneSurrogate: "\ud800",
  quoting: `"'\\{},NULL\n\t$1`,
  literalNull: "null",
  proto: JSON.parse('{"__proto__": {"a": 1}, "constructor": 2}'),
};

describe("values", () => {
  it("come back as sent, written singly and in a batch", async () => {
    for (const [key, value] of Object.entries(VALUES)) await store.put("single", key, value);
    await store.batch(Object.entries(VALUES).map(([key, value]) => put("batch", key, value)));
    for (const collection of ["single", "batch"]) {
      for (const [key, value] of Object.entries(VALUES)) {
        const record = await store.get(collection, key);
        expect(JSON.stringify(record), key).toBe(JSON.stringify({ collection, key, value }));
      }
      const [records, total] = await store.list(collection, 100, 0);
      expect(total).toBe(Object.keys(VALUES).length);
      expect(new Map(records.map((record) => [record.key, JSON.stringify(record.value)]))).toEqual(
        new Map(Object.entries(VALUES).map(([key, value]) => [key, JSON.stringify(value)])),
      );
    }
  });

  it("a stored null is a record, a missing record is null", async () => {
    expect(await store.get("c", "k")).toBeNull();
    await store.put("c", "k", null);
    expect(await store.get("c", "k")).toEqual({ collection: "c", key: "k", value: null });
  });
});

describe("one record", () => {
  it("put says whether it created, and replaces the whole value; delete says whether there was one", async () => {
    expect(await store.put("c", "k", { a: 1, b: 2 })).toBe(true);
    expect(await store.put("c", "k", { a: 3 })).toBe(false);
    expect((await store.get("c", "k"))!.value).toEqual({ a: 3 });
    expect(await store.delete("c", "k")).toBe(true);
    expect(await store.delete("c", "k")).toBe(false);
    expect(await store.get("c", "k")).toBeNull();
  });

  it("names compare exactly: case, spaces and normalization count", async () => {
    const names = ["a", "A", " a", "a ", "\u00e9", "e\u0301", "a/b", "a%2Fb"];
    for (const name of names) {
      expect(await store.put(name, "k", name)).toBe(true);
      expect(await store.put("c", name, name)).toBe(true);
    }
    for (const name of names) {
      expect((await store.get(name, "k"))!.value).toBe(name);
      expect((await store.get("c", name))!.value).toBe(name);
    }
  });

  it("takes the longest names", async () => {
    const [collection, key] = ["😀".repeat(64), "😀".repeat(512)];
    expect(await store.put(collection, key, 1)).toBe(true);
    expect((await store.get(collection, key))!.value).toBe(1);
  });
});

describe("the lists", () => {
  // By code point; by UTF-16 unit, U+FFFD would come after the emoji.
  const SORTED = ["", "A", "Z", "_", "a", "ab", "b", "\u00e4", "\ufffd", "😀"].map((name) => `x${name}`);

  it("sort by code point and page with the whole total", async () => {
    await store.batch([...SORTED].reverse().flatMap((name) => [put("c", name, 1), put(name, "k", 1), put(name, "l", 1)]));
    expect((await store.list("c", 100, 0))[0].map((record) => record.key)).toEqual(SORTED);
    expect(await store.collections(100, 0)).toEqual([["c", ...SORTED], SORTED.length + 1]);
    expect(await store.collections(2, 1)).toEqual([SORTED.slice(0, 2), SORTED.length + 1]);
    const [records, total] = await store.list("c", 3, 2);
    expect([records.map((record) => record.key), total]).toEqual([SORTED.slice(2, 5), SORTED.length]);
  });

  it("past the end and for an unknown collection are empty, and a collection goes with its last record", async () => {
    expect(await store.collections(50, 0)).toEqual([[], 0]);
    expect(await store.list("nope", 50, 0)).toEqual([[], 0]);
    await store.put("c", "k", 1);
    expect(await store.list("c", 50, 1)).toEqual([[], 1]);
    expect(await store.collections(50, 1)).toEqual([[], 1]);
    await store.delete("c", "k");
    expect(await store.collections(50, 0)).toEqual([[], 0]);
  });
});

describe("a batch", () => {
  it("puts and deletes together, and again to the same state", async () => {
    await store.batch([put("pending", "t-42", {}), put("mapping", "old", 1)]);
    const batch = [put("mapping", "7f3a", 2), put("mapping", "old", 3), remove("pending", "t-42"), remove("pending", "never")];
    for (let i = 0; i < 2; i++) {
      await store.batch(batch);
      expect(await store.collections(50, 0)).toEqual([["mapping"], 1]);
      expect((await store.list("mapping", 50, 0))[0].map(({ key, value }) => [key, value])).toEqual([["7f3a", 2], ["old", 3]]);
    }
  });

  it("writes nothing when one operation fails", async () => {
    await store.put("c", "kept", 1);
    // A value the storage cannot hold; the service never lets one through.
    await expect(store.batch([remove("c", "kept"), put("c", "a", 1), put("c", "b", undefined)])).rejects.toThrow();
    expect((await store.list("c", 50, 0))[0].map((record) => record.key)).toEqual(["kept"]);
  });
});

describe("concurrent writers", () => {
  it("exactly one of many puts of a new record creates it", async () => {
    const created = await Promise.all(Array.from({ length: 20 }, (_, i) => store.put("c", "k", i)));
    expect(created.filter(Boolean)).toHaveLength(1);
  });

  it("batches naming the same records in different orders neither deadlock nor mix", async () => {
    const keys = Array.from({ length: 300 }, (_, i) => `k${i}`);
    await Promise.all(
      Array.from({ length: 8 }, (_, writer) => {
        const order = keys.map((_, i) => keys[(i * 7 + writer * 31) % keys.length]!);
        // Even writers put the first half and delete the second, odd ones the other way round.
        return store.batch(
          order.map((key) =>
            Number(key.slice(1)) % 2 === writer % 2 ? put("c", key, writer) : remove("c", key),
          ),
        );
      }),
    );
    // The last batch alone shows: its writer's value under every key it put, no other key.
    const [records] = await store.list("c", 1000, 0);
    const [writer] = [...new Set(records.map((record) => record.value))] as [number];
    expect(new Set(records.map((record) => record.value)).size).toBe(1);
    expect(records.map((record) => record.key).sort()).toEqual(
      keys.filter((key) => Number(key.slice(1)) % 2 === writer % 2).sort(),
    );
  });
});

describe("the ontology", () => {
  it("bounds its app data, and takes it along when deleted", async () => {
    await getOntologyRegistry().createOntology(randomUUID(), "two", null, null);
    const other = (await getRuntimeStore("two")).appData();
    await store.put("c", "k", "one");
    expect(await other.get("c", "k")).toBeNull();
    await other.put("c", "k", "two");
    expect((await store.get("c", "k"))!.value).toBe("one");
    await getOntologyRegistry().deleteOntology("one");
    await getOntologyRegistry().createOntology(randomUUID(), "one", null, null);
    expect(await (await getRuntimeStore("one")).appData().collections(50, 0)).toEqual([[], 0]);
    expect((await other.get("c", "k"))!.value).toBe("two");
  });

  it("keeps its design revision", async () => {
    const runtime = await getRuntimeStore("one");
    const before = await runtime.designRevision();
    await store.put("c", "k", 1);
    await store.batch([remove("c", "k")]);
    expect(await runtime.designRevision()).toEqual(before);
  });
});
