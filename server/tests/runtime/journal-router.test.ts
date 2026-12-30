/**
 * The journal over REST with a mocked store: what a request may look like,
 * the scope the store is given, the shape of each answer, and the reads
 * again when the design changed in between.
 */

import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { NotFoundError } from "../../src/core/exceptions.js";
import { invalidateLoadedSchemaCache } from "../../src/runtime/schemaCache.js";
import { createMockJournalStore } from "../mockJournalStore.js";
import { TEST_DESIGN } from "../mockSearchIndexStore.js";
import { createMockRuntimeStore, makeScopedSchema } from "./helpers.js";

const holder = { store: createMockRuntimeStore(), modeling: createMockJournalStore() };
vi.mock("../../src/core/ports.js", () => ({
  getModelingStore: async () => ({ journal: () => holder.modeling }),
  getRuntimeStore: async (key: string) => {
    if (key === "missing") throw new NotFoundError("Ontology 'missing' not found");
    return holder.store;
  },
  supportsKeywordRanking: async () => false,
}));

const url = "/api/ontologies/test_ont/runtime/lenses/hr_view/journal";
const settings = "/api/ontologies/test_ont/model/journal-settings";
let app: FastifyInstance;

beforeAll(async () => {
  app = await (await import("../../src/app.js")).createApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(() => {
  holder.store = createMockRuntimeStore();
  holder.modeling = createMockJournalStore();
  holder.store.getFullSchemaWithLensInclusions.mockResolvedValue(makeScopedSchema());
  invalidateLoadedSchemaCache();
});

const get = (path = "") => app.inject({ method: "GET", url: `${url}${path}` });
const AT = new Date("2025-06-01T08:00:00.120Z");
const SCOPE = { entity: { person: ["name", "email"], company: ["name"] }, relation: { works_for: ["role", "since"] } };
const entry = { seq: 42, at: AT, note: null };
const update = {
  id: "p", kind: "entity", typeKey: "person", action: "update", fromId: null, toId: null, properties: ["email"],
};
const relation = {
  id: "r", kind: "relation", typeKey: "works_for", action: "create", fromId: "p", toId: "c", properties: null,
};

describe("a request", () => {
  it("may name after or before, a limit and one object; the store gets the lens's scope", async () => {
    const { journalStore } = holder.store;
    journalStore.entries.mockResolvedValue({ head: 50, oldest: 1, design: TEST_DESIGN, entries: [] });
    journalStore.entry.mockResolvedValue({ design: TEST_DESIGN, entry: { ...entry, objectCount: 0, objects: [] } });
    const maxObjects = 100;
    for (const [query, expected] of [
      ["", { limit: 100, objectId: null, maxObjects }],
      ["?after=0", { after: 0, limit: 100, objectId: null, maxObjects }],
      ["?after=50&limit=1000&objectId=p", { after: 50, limit: 1000, objectId: "p", maxObjects }],
      ["?before=0&limit=1", { before: 0, limit: 1, objectId: null, maxObjects }],
    ] as const) {
      expect((await get(query)).statusCode).toBe(200);
      expect(journalStore.entries.mock.lastCall).toEqual([expected, SCOPE]);
    }
    expect((await get("/42")).statusCode).toBe(200);
    expect(journalStore.entry.mock.lastCall).toEqual([42, { limit: 100, offset: 0, objectId: null }, SCOPE]);
    expect((await get("/42?limit=7&offset=9&objectId=p")).statusCode).toBe(200);
    expect(journalStore.entry.mock.lastCall).toEqual([42, { limit: 7, offset: 9, objectId: "p" }, SCOPE]);
  });

  it("is refused before the store is asked when it breaks a rule", async () => {
    const { journalStore } = holder.store;
    for (const [path, at] of [
      ["?after=1&before=9", "/"],
      ["?objectId=a&objectId=b", "/objectId"],
      ...["limit=0", "limit=1001", "limit=x", "limit=1.5", "after=-1", "after=1.5", "after=", "after=x", "after=1&after=2",
        "before=-1", "before=1.5", "before=", "after=99999999999999999999", "after=%20", "after=0x0", "after=1e0", "after=%2B1", "before=%201", "limit=", "limit=0x9"].map((q) => [`?${q}`, `/${q.split("=")[0]}`]),
      ...["limit=0", "limit=1001", "offset=-1", "offset=x", "offset=0.5", "offset=", "offset=%20", "offset=1e1"].map((q) => [`/1?${q}`, `/${q.split("=")[0]}`]),
      ["/1?objectId=a&objectId=b", "/objectId"],
      ["/x", "/seq"], ["/-1", "/seq"], ["/1.5/objects/p", "/seq"],
    ] as [string, string][]) {
      const response = await get(path);
      expect(response.statusCode, path).toBe(422);
      expect(response.json().error.code).toBe("VALIDATION_ERROR");
      expect(response.json().error.details.errors[0].path, path).toBe(at);
    }
    for (const read of [journalStore.entries, journalStore.entry, journalStore.object]) expect(read).not.toHaveBeenCalled();
  });

  it("for what comes after the head is refused, not answered with nothing new", async () => {
    holder.store.journalStore.entries.mockResolvedValue({ head: 5, oldest: 1, design: TEST_DESIGN, entries: [] });
    expect((await get("?after=5")).statusCode).toBe(200);
    expect((await get("?before=99")).statusCode).toBe(200);
    const response = await get("?after=6");
    expect(response.statusCode).toBe(422);
    expect(response.json().error.details).toEqual({ fields: { after: "The highest journal sequence number is 5" } });
  });
});

describe("an answer", () => {
  it("lists the entries, with null for the objects of a large one", async () => {
    holder.store.journalStore.entries.mockResolvedValue({
      head: 43, oldest: 7, design: TEST_DESIGN,
      entries: [
        { ...entry, note: "Shorter", objectCount: 2, objects: [update, relation] },
        { ...entry, seq: 43, objectCount: 101, objects: null },
      ],
    });
    const at = "2025-06-01T08:00:00.120Z";
    expect((await get("?after=41")).json()).toEqual({
      head: 43, oldest: 7, design: TEST_DESIGN,
      entries: [
        {
          seq: 42, at, note: "Shorter", objectCount: 2,
          objects: [
            { kind: "entity", id: "p", type: "person", action: "update", properties: ["email"] },
            { kind: "relation", id: "r", type: "works_for", action: "create", fromEntityId: "p", toEntityId: "c" },
          ],
        },
        { seq: 43, at, note: null, objectCount: 101, objects: null },
      ],
    });
  });

  it("gives an object's values by property, null where there was or is none", async () => {
    holder.store.journalStore.object.mockResolvedValue({
      design: TEST_DESIGN,
      object: { ...entry, ...update, before: { name: "Ada", email: "a" }, after: { email: "b", active: false } },
    });
    expect((await get("/42/objects/p")).json().object).toEqual({
      kind: "entity", id: "p", type: "person", action: "update",
      values: [
        { property: "active", before: null, after: false },
        { property: "email", before: "a", after: "b" },
        { property: "name", before: "Ada", after: null },
      ],
    });
  });

  it("takes no value for a property key that every JavaScript object has", async () => {
    const values = async (before: object, after: object) => {
      holder.store.journalStore.object.mockResolvedValue({
        design: TEST_DESIGN,
        object: { ...entry, ...update, before, after },
      });
      return (await get("/42/objects/p")).json().object.values;
    };
    expect(await values({}, { constructor: "x" })).toEqual([{ property: "constructor", before: null, after: "x" }]);
    expect(await values({ constructor: "x" }, {})).toEqual([{ property: "constructor", before: "x", after: null }]);
  });

  it("is 409 JOURNAL_OFF at every level while the journal is off, even for a number never given", async () => {
    for (const path of ["", "?after=99", "/1", "/1/objects/p"]) {
      const response = await get(path);
      expect(response.statusCode, path).toBe(409);
      expect(response.json().error).toMatchObject({ code: "RESOURCE_CONFLICT", details: { code: "JOURNAL_OFF" } });
    }
  });

  it("is 404 without an entry, an object, the lens or the ontology", async () => {
    holder.store.journalStore.entry.mockResolvedValue({ design: TEST_DESIGN, entry: null });
    holder.store.journalStore.object.mockResolvedValue({ design: TEST_DESIGN, object: null });
    expect((await get("/9")).json().error).toEqual({ code: "RESOURCE_NOT_FOUND", message: "Journal entry 9 not found" });
    expect((await get("/9/objects/p")).json().error).toEqual({
      code: "RESOURCE_NOT_FOUND", message: "Object 'p' not found in journal entry 9",
    });
    expect((await app.inject({ method: "GET", url: url.replace("test_ont", "missing") })).statusCode).toBe(404);
    holder.store.getFullSchemaWithLensInclusions.mockResolvedValue(null);
    invalidateLoadedSchemaCache();
    expect((await get()).statusCode).toBe(404);
  });

  it("is read again when the design changed after the lens was loaded", async () => {
    const newer = { ...TEST_DESIGN, revision: TEST_DESIGN.revision + 1 };
    const { journalStore } = holder.store;
    journalStore.entries.mockImplementationOnce(async () => {
      holder.store.designRevision.mockResolvedValue(newer);
      holder.store.getFullSchemaWithLensInclusions.mockResolvedValue({ ...makeScopedSchema(), design: newer });
      return { head: 1, oldest: 1, design: newer, entries: [] };
    });
    journalStore.entries.mockResolvedValue({ head: 1, oldest: 1, design: newer, entries: [] });
    const response = await get();
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().design).toEqual(newer);
    expect(journalStore.entries).toHaveBeenCalledTimes(2);
  });
});

describe("the settings", () => {
  const put = (payload: object) => app.inject({ method: "PUT", url: settings, payload });

  it("are read, and changed in what is given only", async () => {
    expect((await app.inject({ method: "GET", url: settings })).json()).toEqual({ enabled: false, retentionDays: null });
    for (const change of [{}, { enabled: true }, { retentionDays: null }, { enabled: false, retentionDays: 1 }]) {
      expect((await put(change)).statusCode).toBe(200);
      expect(holder.modeling.changeSettings.mock.lastCall).toEqual([change]);
    }
  });

  it("are refused with another field or value", async () => {
    for (const wrong of [{ retentionDays: 0 }, { retentionDays: -1 }, { retentionDays: 1.5 }, { retentionDays: 2 ** 31 },
      { retentionDays: "7" }, { enabled: null }, { enabled: "true" }, { head: 0 }]) {
      expect((await put(wrong)).statusCode, JSON.stringify(wrong)).toBe(422);
    }
    expect(holder.modeling.changeSettings).not.toHaveBeenCalled();
  });
});

it("the API document says what switching off does, and gives numbers with their rules", async () => {
  const { paths } = (await app.inject({ method: "GET", url: "/openapi.json" })).json();
  const change = paths["/api/ontologies/{ontologyKey}/model/journal-settings"].put;
  expect(change.description).toMatch(/enabled: false\) deletes every entry .* at once and for good/);
  expect(change.description).toContain("start again at 1");
  const list = paths["/api/ontologies/{ontologyKey}/runtime/lenses/{lensKey}/journal"].get;
  const schemas = Object.fromEntries(list.parameters.map((p: { name: string; schema: object }) => [p.name, p.schema]));
  expect(schemas.limit).toEqual({ type: "integer", minimum: 1, maximum: 1000, default: 100 });
  expect(schemas.after).toMatchObject({ type: "integer", minimum: 0 });
  expect(Object.keys(list.responses).sort()).toEqual(["200", "401", "403", "404", "409", "422"]);
});
