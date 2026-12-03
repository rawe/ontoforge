/**
 * Schema transfer (export / import) over a mocked store, including the two
 * import guarantees: key patterns are validated, and import is
 * validate-then-write with collect-all reporting — a rejected payload
 * writes NOTHING.
 */

import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { setEmbeddingProvider } from "../../src/core/embedding.js";
import { createMockModelingStore, NOW, type MockModelingStore } from "./helpers.js";

const holder: { store: MockModelingStore } = { store: createMockModelingStore() };

vi.mock("../../src/core/ports.js", () => ({
  getModelingStore: async () => holder.store,
  getSearchIndexStore: async () => holder.store.searchIndices(),
  getRuntimeStore: async () => ({}),
}));

// A store with search indices syncs them with an import; the sync itself
// is the pipeline's business, covered by the PostgreSQL tier.
vi.mock("../../src/runtime/indexing/managed.js", () => ({
  syncManagedDefinitions: vi.fn(async () => ({ created: [], updated: [], deleted: [] })),
  afterDesignChange: vi.fn(async () => []),
}));

const FULL_SCHEMA = {
  entityTypes: [
    {
      entityTypeId: "et-1",
      key: "person",
      displayName: "Person",
      description: null,
      nameProperty: "full_name",
      properties: [
        {
          propertyId: "p-1",
          key: "full_name",
          displayName: "Full Name",
          dataType: "string",
          required: true,
          defaultValue: null,
        },
      ],
    },
    {
      entityTypeId: "et-2",
      key: "company",
      displayName: "Company",
      description: null,
      nameProperty: "name",
      properties: [
        {
          propertyId: "p-2",
          key: "name",
          displayName: "Name",
          dataType: "string",
          required: false,
          defaultValue: null,
        },
      ],
    },
  ],
  relationTypes: [
    {
      relationTypeId: "rt-1",
      key: "works_for",
      displayName: "Works For",
      description: null,
      sourceKey: "person",
      targetKey: "company",
      properties: [],
    },
  ],
  lenses: [
    {
      lensId: "lens-1",
      key: "test_lens",
      name: "Test Lens",
      description: null,
      createdAt: NOW,
      updatedAt: NOW,
      entityInclusions: [
        { key: "person", properties: ["full_name"] },
        { key: "company", properties: null },
      ],
      relationInclusions: [{ key: "works_for", properties: null }],
    },
  ],
};

let app: FastifyInstance;

beforeAll(async () => {
  const { createApp } = await import("../../src/app.js");
  app = await createApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  holder.store = createMockModelingStore();
});

afterEach(() => {
  setEmbeddingProvider(null);
});

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

/** The mock store with a search-index store whose settings it records. */
/** A custom index as stored: every default applied. */
const PEOPLE_INDEX = {
  key: "people",
  name: "People",
  description: "People by name",
  entityType: "person",
  fields: ["name"],
  header: null,
  relations: [],
  semantic: { enabled: true, template: null },
  keyword: { enabled: true },
};

function withSearchIndices() {
  const settings = { keywordLanguages: ["german", "english"], disabledDefaults: { "x~default": true } };
  const indices = {
    ontologyKey: "onto",
    getSearchSettings: vi.fn(async () => settings),
    setSearchSettings: vi.fn(async (next: unknown) => next),
    listIndices: vi.fn(async () => [
      { key: "x~default", kind: "default", definition: { key: "x~default" } },
      { key: "people", kind: "custom", definition: PEOPLE_INDEX },
    ]),
    getIndex: vi.fn(async () => null),
    createIndex: vi.fn(async () => ({})),
    // What the schema sync included on its own, by lens id.
    listLensIndexInclusions: vi.fn(async (_lensId: string): Promise<string[]> => []),
    includeIndexInLens: vi.fn(async () => true),
    excludeIndexFromLens: vi.fn(async () => true),
    listRetrievers: vi.fn(async (_lensId: string): Promise<unknown[]> => []),
    saveRetriever: vi.fn(async () => [{}, true]),
  };
  (holder.store as unknown as { searchIndices: () => unknown }).searchIndices = () => indices;
  return indices;
}

describe("export", () => {
  it("exports the whole design in the transfer format", async () => {
    holder.store.getFullSchema.mockResolvedValue(FULL_SCHEMA);
    const res = await app.inject({ method: "GET", url: "/api/ontologies/onto/model/export" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.formatVersion).toBe("8.0");
    expect(body.entityTypes).toHaveLength(2);
    expect(body.relationTypes).toHaveLength(1);
    expect(body.lenses).toHaveLength(1);
    const person = body.entityTypes[0];
    expect(person.key).toBe("person");
    expect(person.nameProperty).toBe("full_name");
    expect(person.properties).toHaveLength(1);
    expect(person.properties[0].key).toBe("full_name");
    const rt = body.relationTypes[0];
    expect(rt.fromEntityTypeKey).toBe("person");
    expect(rt.toEntityTypeKey).toBe("company");
    const lens = body.lenses[0];
    expect(lens.key).toBe("test_lens");
    expect(lens.includes.entityTypes[0].key).toBe("person");
    expect(lens.includes.relationTypes[0].key).toBe("works_for");
    // No timestamps, no internal ids anywhere.
    expect(lens.lensId).toBeUndefined();
    expect(lens.createdAt).toBeUndefined();
    expect(person.entityTypeId).toBeUndefined();
    expect(person.properties[0].propertyId).toBeUndefined();
  });

  it("exports an empty design", async () => {
    holder.store.getFullSchema.mockResolvedValue({
      entityTypes: [],
      relationTypes: [],
      lenses: [],
    });
    const res = await app.inject({ method: "GET", url: "/api/ontologies/onto/model/export" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      formatVersion: "8.0",
      keywordLanguages: ["german", "english"],
      searchIndices: { custom: [], disabled: [] },
      entityTypes: [],
      relationTypes: [],
      lenses: [],
    });
  });

  it("exports the ontology's keyword language set", async () => {
    withSearchIndices();
    holder.store.getFullSchema.mockResolvedValue({ entityTypes: [], relationTypes: [], lenses: [] });
    const res = await app.inject({ method: "GET", url: "/api/ontologies/onto/model/export" });
    expect(res.statusCode).toBe(200);
    expect(res.json().keywordLanguages).toEqual(["german", "english"]);
    expect(res.json()).not.toHaveProperty("textSearchLanguage");
  });

  it("exports the custom index definitions and the switched-off managed indices", async () => {
    withSearchIndices();
    holder.store.getFullSchema.mockResolvedValue({ entityTypes: [], relationTypes: [], lenses: [] });
    const res = await app.inject({ method: "GET", url: "/api/ontologies/onto/model/export" });
    expect(res.statusCode).toBe(200);
    expect(res.json().searchIndices).toEqual({ custom: [PEOPLE_INDEX], disabled: ["x~default"] });
  });

  it("omits the includes key entirely for an unscoped lens", async () => {
    holder.store.getFullSchema.mockResolvedValue({
      entityTypes: [],
      relationTypes: [],
      lenses: [
        {
          lensId: "lens-1",
          key: "everything",
          name: "Everything",
          description: null,
          entityInclusions: [],
          relationInclusions: [],
        },
      ],
    });
    const res = await app.inject({ method: "GET", url: "/api/ontologies/onto/model/export" });
    expect(res.statusCode).toBe(200);
    const lens = res.json().lenses[0];
    expect("includes" in lens).toBe(false);
    expect(lens.indexInclusions).toEqual([]);
    expect(lens.assistants).toEqual({ agents: [], retrievers: [], navigators: [] });
    expect(lens.savedQueries).toEqual([]);
  });

  it("never writes the tools agents no longer have into an agent's allowlist", async () => {
    holder.store.getFullSchema.mockResolvedValue({
      entityTypes: [],
      relationTypes: [],
      lenses: [{ lensId: "lens-1", key: "hr_view", name: "HR View", description: null, entityInclusions: [], relationInclusions: [] }],
    });
    holder.store.listAgentsForExport.mockResolvedValue([
      { key: "old", name: "Old", description: null, systemPrompt: null, tools: ["get_schema", "get_entity", "list_relations"] },
      { key: "all", name: "All", description: null, systemPrompt: null, tools: null },
    ]);
    const res = await app.inject({ method: "GET", url: "/api/ontologies/onto/model/export" });
    expect(res.statusCode).toBe(200);
    const agents = res.json().lenses[0].assistants.agents as Record<string, unknown>[];
    expect(agents.map((agent) => agent.tools)).toEqual([["get_entity"], null]);
  });

  it("nests agents and saved queries in their lens, steps with explicit nulls", async () => {
    holder.store.getFullSchema.mockResolvedValue({
      entityTypes: [],
      relationTypes: [],
      lenses: [
        {
          lensId: "lens-1",
          key: "hr_view",
          name: "HR View",
          description: "HR lens",
          entityInclusions: [],
          relationInclusions: [],
        },
      ],
    });
    holder.store.listAgentsForExport.mockResolvedValue([
      {
        key: "assistant",
        name: "Assistant",
        description: "Helps",
        systemPrompt: null,
        tools: ["query", "get_entity"],
        skills: ["find-people"],
      },
    ]);
    holder.store.listSavedQueriesForExport.mockResolvedValue([
      {
        key: "find-people",
        name: "Find People",
        description: "Find people by name",
        steps: JSON.stringify([
          { name: "main", type: "oql", oql: "MATCH (p:person) RETURN p", limit: 5 },
        ]),
        parameters: JSON.stringify([
          { name: "q", description: "Query", dataType: "string" },
        ]),
      },
    ]);
    const res = await app.inject({ method: "GET", url: "/api/ontologies/onto/model/export" });
    expect(res.statusCode).toBe(200);
    const lens = res.json().lenses[0];
    expect(lens.assistants.agents).toEqual([
      {
        key: "assistant",
        name: "Assistant",
        description: "Helps",
        systemPrompt: null,
        tools: ["query", "get_entity"],
        skills: ["find-people"],
      },
    ]);
    expect(lens.savedQueries).toEqual([
      {
        key: "find-people",
        name: "Find People",
        description: "Find people by name",
        steps: [
          {
            name: "main",
            type: "oql",
            oql: "MATCH (p:person) RETURN p",
            query: null,
            types: null,
            indices: null,
            keyword: null,
            semantic: null,
            filter: null,
            limit: 5,
            bindings: null,
          },
        ],
        parameters: [{ name: "q", description: "Query", dataType: "string" }],
      },
    ]);
    expect(holder.store.listAgentsForExport).toHaveBeenCalledWith("lens-1");
    expect(holder.store.listSavedQueriesForExport).toHaveBeenCalledWith("lens-1");
  });
});

// ---------------------------------------------------------------------------
// Import — happy path
// ---------------------------------------------------------------------------

const LENS_DATA = {
  lensId: "lens-new",
  key: "imported",
  name: "Imported",
  description: null,
  createdAt: NOW,
  updatedAt: NOW,
};

function importPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    formatVersion: "8.0",
    entityTypes: [
      {
        key: "person",
        displayName: "Person",
        nameProperty: "full_name",
        properties: [
          { key: "full_name", displayName: "Full Name", dataType: "string", required: true },
        ],
      },
    ],
    relationTypes: [
      {
        key: "works_for",
        displayName: "Works For",
        fromEntityTypeKey: "person",
        toEntityTypeKey: "person",
        properties: [],
      },
    ],
    lenses: [
      {
        key: "imported",
        name: "Imported",
        includes: {
          entityTypes: [{ key: "person" }],
          relationTypes: [{ key: "works_for" }],
        },
      },
    ],
    ...overrides,
  };
}

/** An entity type whose name property is a `name` string property. */
function entityType(
  key: string,
  displayName: string,
  properties: Record<string, unknown>[] = [],
): Record<string, unknown> {
  return {
    key,
    displayName,
    nameProperty: "name",
    properties: [
      { key: "name", displayName: "Name", dataType: "string", required: false },
      ...properties,
    ],
  };
}

async function postImport(payload: Record<string, unknown>) {
  return app.inject({ method: "POST", url: "/api/ontologies/onto/model/import", payload: { keywordLanguages: ["german", "english"], ...payload } });
}

describe("import", () => {
  it("imports types, lenses and inclusions; answers 201 with the created lenses", async () => {
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    holder.store.addIncludesType.mockResolvedValue({ key: "person", properties: null });
    const res = await postImport(importPayload());
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.lenses).toHaveLength(1);
    expect(body.lenses[0].key).toBe("imported");
    expect(holder.store.createEntityType).toHaveBeenCalledTimes(1);
    // The name property is created with its type, not separately.
    expect(holder.store.createEntityType.mock.calls[0]![4]).toMatchObject({
      key: "full_name",
      displayName: "Full Name",
      dataType: "string",
      required: true,
    });
    expect(holder.store.createProperty).not.toHaveBeenCalled();
    expect(holder.store.createRelationType).toHaveBeenCalledTimes(1);
    expect(holder.store.createLens).toHaveBeenCalledTimes(1);
    expect(holder.store.addIncludesType).toHaveBeenCalledTimes(2);
    // No provider: no vector-index DDL at all.
    expect(holder.store.ensureSavedQueryVectorIndex).not.toHaveBeenCalled();
  });

  it("regenerates internal identifiers — the payload never carries one", async () => {
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    holder.store.addIncludesType.mockResolvedValue({ key: "person", properties: null });
    await postImport(importPayload());
    const etId = holder.store.createEntityType.mock.calls[0]![0] as string;
    expect(etId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("reads a missing format version as the current one", async () => {
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    holder.store.addIncludesType.mockResolvedValue({ key: "person", properties: null });
    const payload = importPayload();
    delete payload.formatVersion;
    const res = await postImport(payload);
    expect(res.statusCode).toBe(201);
    expect(holder.store.createEntityType.mock.calls[0]![4]).toMatchObject({ key: "full_name" });
  });

  it("rejects a format version other than 8.0, 7.0, 6.0 and 5.0, naming those; writes nothing", async () => {
    for (const version of ["2.0", "4.0", "unknown-version"]) {
      holder.store = createMockModelingStore();
      const res = await postImport(importPayload({ formatVersion: version }));
      expect(res.statusCode, `version ${version}`).toBe(422);
      expect(res.json().error.details.fields.formatVersion).toBe("Expected one of 8.0, 7.0, 6.0, 5.0");
      expect(holder.store.createEntityType).not.toHaveBeenCalled();
    }
  });

  it("rejects a 3.0 document by shape — ontologies[] where lenses[] is required", async () => {
    const payload = importPayload({ formatVersion: "3.0" });
    payload.ontologies = payload.lenses;
    delete payload.lenses;
    const res = await postImport(payload);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
    expect(holder.store.createLens).not.toHaveBeenCalled();
  });

  it("does NOT check property data types against the enum (preserved gap)", async () => {
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const res = await postImport({
      entityTypes: [
        {
          key: "person",
          displayName: "Person",
          nameProperty: "name",
          properties: [
            { key: "name", displayName: "Name", dataType: "string", required: false },
            { key: "age", displayName: "Age", dataType: "invalid_type", required: false },
          ],
        },
      ],
      relationTypes: [],
      lenses: [],
    });
    expect(res.statusCode).toBe(201);
    expect(holder.store.createProperty).toHaveBeenCalledTimes(1);
    expect(holder.store.createProperty.mock.calls[0]![6]).toBe("invalid_type");
  });
});

// ---------------------------------------------------------------------------
// Import — name properties
// ---------------------------------------------------------------------------

describe("import keyword languages", () => {
  const empty = { entityTypes: [], relationTypes: [], lenses: [] };

  it("the payload's set becomes the target's, in canonical order", async () => {
    const indices = withSearchIndices();
    const res = await postImport({ ...empty, keywordLanguages: ["english", "german"] });
    expect(res.statusCode, res.body).toBe(201);
    expect(indices.setSearchSettings).toHaveBeenCalledWith({
      keywordLanguages: ["german", "english"],
      disabledDefaults: { "x~default": true },
    });
  });

  it("5.0: the one text-search language becomes the whole set", async () => {
    const indices = withSearchIndices();
    const res = await postImport({ ...empty, formatVersion: "5.0", textSearchLanguage: "german" });
    expect(res.statusCode, res.body).toBe(201);
    expect(indices.setSearchSettings.mock.calls[0]![0]).toMatchObject({ keywordLanguages: ["german"] });
  });

  it("each version requires its own field; an invalid set is rejected; nothing is written", async () => {
    const indices = withSearchIndices();
    const missing6 = await app.inject({
      method: "POST",
      url: "/api/ontologies/onto/model/import",
      payload: { ...empty, textSearchLanguage: "english", entityTypes: [entityType("paper", "Paper")] },
    });
    expect(missing6.statusCode).toBe(422);
    expect(missing6.json().error.details.fields).toEqual({ keywordLanguages: "Required" });
    const missing5 = await postImport({ ...empty, formatVersion: "5.0" });
    expect(missing5.statusCode).toBe(422);
    expect(missing5.json().error.details.fields).toEqual({ textSearchLanguage: "Required" });
    for (const keywordLanguages of [[], ["french"], ["german", "german"]]) {
      const res = await postImport({ ...empty, keywordLanguages });
      expect(res.statusCode, JSON.stringify(keywordLanguages)).toBe(422);
    }
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
    expect(indices.setSearchSettings).not.toHaveBeenCalled();
  });
});

describe("import search indices", () => {
  const person = entityType("person", "Person", [{ key: "bio", displayName: "Bio", dataType: "document", required: false }]);
  const payload = (searchIndices: unknown, formatVersion = "8.0") => ({
    formatVersion,
    entityTypes: [person],
    relationTypes: [],
    lenses: [],
    searchIndices,
    ...(formatVersion === "5.0" ? { textSearchLanguage: "german" } : {}),
  });

  it("creates the custom definitions and adds the switches to the target's", async () => {
    const indices = withSearchIndices();
    const res = await postImport(payload({ custom: [PEOPLE_INDEX], disabled: ["person~bio"] }));
    expect(res.statusCode, res.body).toBe(201);
    expect(indices.createIndex).toHaveBeenCalledWith(expect.any(String), "custom", PEOPLE_INDEX);
    expect(indices.setSearchSettings).toHaveBeenLastCalledWith({
      keywordLanguages: ["german", "english"],
      disabledDefaults: { "person~bio": true, "x~default": true },
    });
  });

  it("validates each definition against the payload's schema and each switch; writes nothing", async () => {
    const indices = withSearchIndices();
    const res = await postImport(
      payload({ custom: [{ ...PEOPLE_INDEX, fields: ["nope"] }], disabled: ["person~default", "x~gone"] }),
    );
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.errors).toEqual([
      "Import error: search index 'people' is invalid at fields.0: Property 'nope' does not exist on entity type 'person'",
      "Import error: switched-off search index 'x~gone' is not a managed index of the payload",
    ]);
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
    expect(indices.createIndex).not.toHaveBeenCalled();
  });

  it("a custom key the target holds, or held twice by the payload, conflicts", async () => {
    const indices = withSearchIndices();
    indices.getIndex.mockResolvedValueOnce({ key: "people" } as never);
    const res = await postImport(payload({ custom: [PEOPLE_INDEX, { ...PEOPLE_INDEX, key: "staff" }, { ...PEOPLE_INDEX, key: "staff" }] }));
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toBe(
      "Search index with key 'people' already exists; Search index with key 'staff' already exists",
    );
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
  });

  it("5.0 carries no indices", async () => {
    const indices = withSearchIndices();
    const legacy = await postImport(payload({ custom: [{ ...PEOPLE_INDEX, fields: ["nope"] }] }, "5.0"));
    expect(legacy.statusCode, legacy.body).toBe(201);
    expect(indices.createIndex).not.toHaveBeenCalled();
  });
});

describe("lens index inclusions", () => {
  const person = entityType("person", "Person", [{ key: "bio", displayName: "Bio", dataType: "document", required: false }]);
  const company = entityType("company", "Company");
  const lens = (indexInclusions?: string[]) => ({
    key: "people",
    name: "People",
    includes: { entityTypes: [{ key: "company" }], relationTypes: [] },
    ...(indexInclusions === undefined ? {} : { indexInclusions }),
  });
  const payload = (lenses: unknown[], formatVersion = "8.0") => ({
    formatVersion,
    entityTypes: [person, company],
    relationTypes: [],
    lenses,
    searchIndices: { custom: [PEOPLE_INDEX], disabled: [] },
    ...(formatVersion === "5.0" ? { textSearchLanguage: "german" } : {}),
  });

  it("export lists each lens's index inclusions", async () => {
    const indices = withSearchIndices();
    indices.listLensIndexInclusions.mockImplementation(async (lensId: string) =>
      lensId === "lens-1" ? ["people", "person~default"] : [],
    );
    holder.store.getFullSchema.mockResolvedValue({
      entityTypes: [],
      relationTypes: [],
      lenses: [{ lensId: "lens-1", key: "everything", name: "Everything", entityInclusions: [], relationInclusions: [] }],
    });
    const res = await app.inject({ method: "GET", url: "/api/ontologies/onto/model/export" });
    expect(res.json().lenses[0].indexInclusions).toEqual(["people", "person~default"]);
  });

  it("writes each lens's list exactly, once the indices exist — the root rule is not checked", async () => {
    const indices = withSearchIndices();
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    // The schema sync included the managed indices of the exposed types.
    indices.listLensIndexInclusions.mockResolvedValue(["company~default"]);
    // `people` is rooted on person, which the lens does not include: kept.
    const res = await postImport(payload([lens(["people", "person~bio"])]));
    expect(res.statusCode, res.body).toBe(201);
    const lensId = holder.store.createLens.mock.calls[0]![0] as string;
    expect(indices.excludeIndexFromLens).toHaveBeenCalledWith(lensId, "company~default");
    expect(indices.includeIndexInLens.mock.calls).toEqual([
      [lensId, "people"],
      [lensId, "person~bio"],
    ]);
    expect(indices.includeIndexInLens.mock.invocationCallOrder[0]).toBeGreaterThan(
      indices.createIndex.mock.invocationCallOrder[0]!,
    );
  });

  it("a lens without the field, and 5.0, keep what the schema sync included", async () => {
    const indices = withSearchIndices();
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    expect((await postImport(payload([lens()]))).statusCode).toBe(201);
    const legacy = await postImport(payload([lens(["nope"])], "5.0"));
    expect(legacy.statusCode, legacy.body).toBe(201);
    expect(indices.listLensIndexInclusions).not.toHaveBeenCalled();
    expect(indices.includeIndexInLens).not.toHaveBeenCalled();
    expect(indices.excludeIndexFromLens).not.toHaveBeenCalled();
  });

  it("rejects an unknown or repeated index key; writes nothing", async () => {
    const indices = withSearchIndices();
    const res = await postImport(payload([lens(["people", "person~default", "company~bio", "people"])]));
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.errors).toEqual([
      "Import error: lens 'people' includes unknown search index 'company~bio'",
      "Import error: lens 'people' includes search index 'people' twice",
    ]);
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
    expect(indices.includeIndexInLens).not.toHaveBeenCalled();
  });
});

describe("retrievers", () => {
  const person = entityType("person", "Person", [{ key: "bio", displayName: "Bio", dataType: "document", required: false }]);
  const CONFIG = {
    indices: [{ index: "person~default" }],
    filters: [],
    answerFields: { person: ["name"] },
    threshold: 0.35,
    answerFieldCharacters: 800,
  };
  const agent = (configVersion: number, config: unknown, key = "finder") =>
    ({ key, name: "Finder", description: null, configVersion, config });
  const LEGACY = {
    buckets: [
      {
        entityTypeKey: "person",
        searchFields: ["name", "bio"],
        answerFields: ["name"],
        conditions: [{ id: "c", mode: "soft", path: [{ relationTypeKey: "lives_in", direction: "outgoing" }], targetField: "name", textFields: ["name"] }],
      },
    ],
  };
  const payload = (lens: Record<string, unknown>, formatVersion = "8.0") => ({
    formatVersion,
    entityTypes: [person],
    relationTypes: [],
    lenses: [{ key: "all", name: "All", ...lens }],
    ...(formatVersion === "5.0" ? { textSearchLanguage: "german" } : { keywordLanguages: ["german"] }),
  });
  const retrievers = (...agents: unknown[]) => ({ assistants: { retrievers: agents } });

  it("export carries each lens's agents in their portable form", async () => {
    const indices = withSearchIndices();
    const now = new Date("2026-10-06T00:00:00Z");
    indices.listRetrievers.mockResolvedValue([
      { retrieverId: "id", ...agent(2, CONFIG), warnings: ["note"], createdAt: now, updatedAt: now },
    ]);
    holder.store.getFullSchema.mockResolvedValue({
      entityTypes: [],
      relationTypes: [],
      lenses: [{ lensId: "lens-1", key: "all", name: "All", entityInclusions: [], relationInclusions: [] }],
    });
    const res = await app.inject({ method: "GET", url: "/api/ontologies/onto/model/export" });
    expect(res.json().lenses[0].assistants).toEqual({ agents: [], retrievers: [agent(2, CONFIG)], navigators: [] });
  });

  it("stores each agent create-only after the indices; references are not checked", async () => {
    const indices = withSearchIndices();
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const unknownIndex = { ...CONFIG, indices: [{ index: "ghost" }] };
    const res = await postImport(payload(retrievers(agent(2, CONFIG), agent(2, unknownIndex, "ghostly"))));
    expect(res.statusCode, res.body).toBe(201);
    const lensId = holder.store.createLens.mock.calls[0]![0] as string;
    expect(indices.saveRetriever.mock.calls.map((call) => [call[0], (call[1] as { key: string }).key, call[2]])).toEqual([
      [lensId, "finder", true],
      [lensId, "ghostly", true],
    ]);
    const saved = indices.saveRetriever.mock.calls[0]![1] as { configVersion: number; warnings: string[] };
    expect(saved.configVersion).toBe(2);
    expect(saved.warnings).toEqual([]);
  });

  it("6.0: a lens's agents and retrievers import as its assistants", async () => {
    const indices = withSearchIndices();
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const res = await postImport(
      payload({ aiAgents: [{ key: "helper", name: "Helper" }], retrieverAgents: [agent(2, CONFIG)] }, "6.0"),
    );
    expect(res.statusCode, res.body).toBe(201);
    expect(holder.store.upsertAgent.mock.calls.map((call) => call[2])).toEqual(["helper"]);
    expect(indices.saveRetriever.mock.calls.map((call) => (call[1] as { key: string }).key)).toEqual(["finder"]);
  });

  it("5.0: converts each retriever, keeping the conversion's warnings", async () => {
    const indices = withSearchIndices();
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const res = await postImport(payload({ retrievers: [agent(1, LEGACY)] }, "5.0"));
    expect(res.statusCode, res.body).toBe(201);
    const saved = indices.saveRetriever.mock.calls[0]![1] as Record<string, unknown>;
    expect(saved.configVersion).toBe(2);
    expect(saved.config).toMatchObject({ indices: [{ index: "person~default" }, { index: "person~bio" }] });
    expect(saved.warnings).toEqual([
      "Soft condition 'c' of person was dropped: it needs a custom index with relation group lives_in (outgoing).",
    ]);
  });

  it("5.0: renames a key with '-' under the key rules, unique in the lens, with a warning", async () => {
    const indices = withSearchIndices();
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const res = await postImport(
      payload({ retrievers: [agent(1, LEGACY, "fair-search"), agent(1, LEGACY, "fair_search")] }, "5.0"),
    );
    expect(res.statusCode, res.body).toBe(201);
    const saved = indices.saveRetriever.mock.calls.map((call) => call[1] as { key: string; warnings: string[] });
    expect(saved.map((agent) => agent.key)).toEqual(["fair_search_2", "fair_search"]);
    expect(saved[0]!.warnings.at(-1)).toBe("Key renamed from 'fair-search' to 'fair_search_2'.");
    expect(saved[1]!.warnings).toHaveLength(1);
  });

  it("each version reads only its own field", async () => {
    const indices = withSearchIndices();
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const older = { retrievers: [agent(1, LEGACY)], retrieverAgents: [agent(2, CONFIG)] };
    expect((await postImport(payload(older))).statusCode).toBe(201);
    expect((await postImport(payload({ retrievers: [agent(1, LEGACY)], ...retrievers(agent(2, CONFIG)) }, "6.0"))).statusCode).toBe(201);
    expect((await postImport(payload({ retrieverAgents: [agent(2, CONFIG)], ...retrievers(agent(2, CONFIG)) }, "5.0"))).statusCode).toBe(201);
    expect(indices.saveRetriever).not.toHaveBeenCalled();
  });

  it("rejects a wrong version, a bad shape and a bad key; writes nothing", async () => {
    const indices = withSearchIndices();
    const res = await postImport(
      payload(retrievers(agent(1, LEGACY), agent(2, { indices: [] }, "empty"), agent(2, CONFIG, "Bad-Key"))),
    );
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.errors).toEqual([
      "Import error: retriever 'finder' has no valid configuration of version 2",
      "Import error: retriever 'empty' has no valid configuration of version 2",
      "Import error: invalid retriever key 'Bad-Key'. Must match pattern: ^[a-z][a-z0-9_-]*$",
    ]);
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
    expect(indices.saveRetriever).not.toHaveBeenCalled();
  });

  it("5.0: a retriever without a readable version-1 configuration fails at its 5.0 path; writes nothing", async () => {
    const indices = withSearchIndices();
    const res = await postImport(payload({ retrievers: [agent(1, LEGACY), agent(2, CONFIG, "newer")] }, "5.0"));
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.errors).toEqual([
      { path: "/lenses/0/retrievers/1", message: "No valid configuration of version 1" },
    ]);
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
    expect(indices.saveRetriever).not.toHaveBeenCalled();
  });
});

describe("navigators", () => {
  const person = entityType("person", "Person");
  const navigator = (key: string, config: unknown = { hops: 3 }, configVersion = 1, name = "Walker") =>
    ({ key, name, description: null, configVersion, config });
  const payload = (navigators: unknown[]) => ({
    formatVersion: "8.0",
    entityTypes: [person],
    relationTypes: [],
    lenses: [{ key: "all", name: "All", assistants: { navigators } }],
  });

  it("export carries each lens's navigators in their portable form, as stored", async () => {
    withSearchIndices();
    const now = new Date("2026-10-12T00:00:00Z");
    holder.store.navigatorStore.listNavigators.mockResolvedValue([
      { navigatorId: "a", key: "walker", name: "Walker", description: "d", configVersion: 1, config: { hops: 3, ghost: true }, createdAt: now, updatedAt: now },
    ]);
    holder.store.getFullSchema.mockResolvedValue({
      entityTypes: [],
      relationTypes: [],
      lenses: [{ lensId: "lens-1", key: "all", name: "All", entityInclusions: [], relationInclusions: [] }],
    });
    const res = await app.inject({ method: "GET", url: "/api/ontologies/onto/model/export" });
    expect(res.json().lenses[0].assistants.navigators).toEqual([
      { key: "walker", name: "Walker", description: "d", configVersion: 1, config: { hops: 3, ghost: true } },
    ]);
    expect(holder.store.navigatorStore.listNavigators).toHaveBeenCalledWith("lens-1");
  });

  it("stores each navigator create-only, its configuration parsed with defaults; references are not checked", async () => {
    withSearchIndices();
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    holder.store.navigatorStore.saveNavigator.mockResolvedValue([{}, true]);
    const res = await postImport(payload([navigator("walker"), navigator("ghostly", { relationTypes: ["ghost"] })]));
    expect(res.statusCode, res.body).toBe(201);
    const lensId = holder.store.createLens.mock.calls[0]![0] as string;
    const calls = holder.store.navigatorStore.saveNavigator.mock.calls;
    expect(calls.map((call) => [call[0], (call[1] as { key: string }).key, call[2]])).toEqual([
      [lensId, "walker", true],
      [lensId, "ghostly", true],
    ]);
    expect(calls[0]![1]).toMatchObject({
      name: "Walker",
      configVersion: 1,
      config: { hops: 3, relationTypes: null, anchorTypes: null, maxEntities: 40, instructions: null },
    });
  });

  it("a lens without navigators imports and stores none", async () => {
    withSearchIndices();
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const res = await postImport({ ...payload([]), lenses: [{ key: "all", name: "All" }] });
    expect(res.statusCode, res.body).toBe(201);
    expect(holder.store.navigatorStore.saveNavigator).not.toHaveBeenCalled();
  });

  it("collects every bad key, name and configuration; writes nothing", async () => {
    withSearchIndices();
    const res = await postImport(payload([
      navigator("walker"),
      navigator("walker"),
      navigator("Bad-Key"),
      navigator("_default"),
      navigator("nameless", {}, 1, ""),
      navigator("old", {}, 2),
      navigator("far", { hops: 4 }),
      navigator("extra", { ghost: true }),
    ]));
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.errors).toEqual(expect.arrayContaining([
      "Import error: duplicate navigator 'walker' in lens 'all'",
      expect.stringContaining("Import error: invalid navigator key 'Bad-Key'"),
      expect.stringContaining("Import error: invalid navigator key '_default'"),
      "Import error: navigator 'nameless' needs a name of 1 to 200 characters",
      "Import error: navigator 'old' has no valid configuration of version 1",
      "Import error: navigator 'far' has no valid configuration of version 1",
      "Import error: navigator 'extra' has no valid configuration of version 1",
    ]));
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
    expect(holder.store.navigatorStore.saveNavigator).not.toHaveBeenCalled();
  });
});

describe("version-specific fields", () => {
  const person = entityType("person", "Person");
  const malformed = {
    searchIndices: { custom: [{ key: 5 }], disabled: "all" },
    lenses: [
      {
        key: "all",
        name: "All",
        indexInclusions: "people",
        assistants: { retrievers: [{ key: "w" }] },
        aiAgents: "none",
        retrieverAgents: [{ key: "x" }],
        retrievers: [{ key: "y" }],
      },
    ],
  };
  const paths = (res: { json: () => { error: { details: { errors: { path: string }[] } } } }) =>
    res.json().error.details.errors.map((issue) => issue.path);

  it("5.0 ignores the 6.0 and 7.0 fields unchecked, however malformed", async () => {
    const indices = withSearchIndices();
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const res = await postImport({
      ...malformed,
      // `aiAgents` is a 5.0 field too.
      lenses: [{ ...malformed.lenses[0], retrievers: [], aiAgents: [] }],
      formatVersion: "5.0",
      textSearchLanguage: "german",
      keywordLanguages: ["french"],
      entityTypes: [person],
      relationTypes: [],
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(indices.setSearchSettings.mock.calls[0]![0]).toMatchObject({ keywordLanguages: ["german"] });
    expect(indices.createIndex).not.toHaveBeenCalled();
    expect(indices.includeIndexInLens).not.toHaveBeenCalled();
    expect(indices.saveRetriever).not.toHaveBeenCalled();
  });

  it("6.0 ignores the 5.0 and 7.0 fields unchecked", async () => {
    withSearchIndices();
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const res = await postImport({
      formatVersion: "6.0",
      textSearchLanguage: "french",
      entityTypes: [person],
      relationTypes: [],
      lenses: [{ key: "all", name: "All", retrievers: "nope", assistants: "nope" }],
    });
    expect(res.statusCode, res.body).toBe(201);
  });

  it("8.0 ignores the older fields unchecked", async () => {
    withSearchIndices();
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const res = await postImport({
      textSearchLanguage: "french",
      entityTypes: [person],
      relationTypes: [],
      lenses: [{ key: "all", name: "All", retrievers: "nope", retrieverAgents: "nope", aiAgents: "nope" }],
    });
    expect(res.statusCode, res.body).toBe(201);
  });

  it("each version checks its own fields like the request shape, naming every path; writes nothing", async () => {
    const indices = withSearchIndices();
    const current = await postImport({ ...malformed, entityTypes: [person], relationTypes: [] });
    expect(current.statusCode).toBe(422);
    expect(current.json().error.message).toBe("Request validation failed");
    expect(paths(current)).toEqual(
      expect.arrayContaining([
        "/searchIndices/custom/0/key",
        "/searchIndices/disabled",
        "/lenses/0/indexInclusions",
        "/lenses/0/assistants/retrievers/0/name",
      ]),
    );
    expect(paths(current).some((path) => /^\/lenses\/0\/(retrievers|retrieverAgents|aiAgents)/.test(path))).toBe(false);

    const previous = await postImport({ ...malformed, formatVersion: "6.0", entityTypes: [person], relationTypes: [] });
    expect(previous.statusCode).toBe(422);
    expect(paths(previous)).toEqual(expect.arrayContaining(["/lenses/0/aiAgents", "/lenses/0/retrieverAgents/0/name"]));
    expect(paths(previous).some((path) => /^\/lenses\/0\/(retrievers|assistants)/.test(path))).toBe(false);

    const legacy = await postImport({
      formatVersion: "5.0",
      textSearchLanguage: "french",
      entityTypes: [person],
      relationTypes: [],
      lenses: [{ key: "all", name: "All", retrievers: [{ key: "y" }] }],
    });
    expect(legacy.statusCode).toBe(422);
    expect(paths(legacy)).toEqual(expect.arrayContaining(["/textSearchLanguage", "/lenses/0/retrievers/0/name"]));
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
    expect(indices.setSearchSettings).not.toHaveBeenCalled();
  });
});

describe("import name properties", () => {
  it("rejects an entity type without a name property, or one that is not a string property of it", async () => {
    const res = await postImport({
      entityTypes: [
        {
          key: "person",
          displayName: "Person",
          properties: [{ key: "name", displayName: "Name", dataType: "string", required: false }],
        },
        {
          key: "company",
          displayName: "Company",
          nameProperty: "founded",
          properties: [{ key: "founded", displayName: "Founded", dataType: "date", required: false }],
        },
        { key: "place", displayName: "Place", nameProperty: "title", properties: [] },
      ],
      relationTypes: [],
      lenses: [],
    });
    expect(res.statusCode).toBe(422);
    const errors = res.json().error.details.errors as string[];
    expect(errors).toEqual([
      "Import error: entity type 'person' has no nameProperty",
      "Import error: name property 'founded' of entity type 'company' is not a string property of that type",
      "Import error: name property 'title' of entity type 'place' is not a string property of that type",
    ]);
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
  });

  it("5.0: derives the name property by the fallback chain, creating one where a type has no string property", async () => {
    const res = await postImport({
      formatVersion: "5.0",
      textSearchLanguage: "english",
      entityTypes: [
        {
          key: "article",
          displayName: "Article",
          properties: [
            { key: "summary", displayName: "Summary", dataType: "string", required: false },
            { key: "label", displayName: "Label", dataType: "string", required: false },
            { key: "title", displayName: "Title", dataType: "string", required: true },
          ],
        },
        {
          key: "note",
          displayName: "Note",
          properties: [
            { key: "body", displayName: "Body", dataType: "document", required: false },
            { key: "summary", displayName: "Summary", dataType: "string", required: false },
          ],
        },
        {
          key: "reading",
          displayName: "Reading",
          properties: [
            { key: "name", displayName: "Name", dataType: "integer", required: false },
          ],
        },
      ],
      relationTypes: [],
      lenses: [],
    });
    expect(res.statusCode).toBe(201);
    const created = holder.store.createEntityType.mock.calls.map((call) => [call[1], call[4]]);
    expect(created).toEqual([
      ["article", expect.objectContaining({ key: "title", required: true })],
      ["note", expect.objectContaining({ key: "summary" })],
      [
        "reading",
        expect.objectContaining({
          key: "name_2",
          displayName: "name_2",
          dataType: "string",
          required: false,
        }),
      ],
    ]);
    // Every other payload property is created as before.
    const others = holder.store.createProperty.mock.calls.map((call) => call[3]);
    expect(others).toEqual(["summary", "label", "body", "name"]);
  });
});

// ---------------------------------------------------------------------------
// Import — conflicts (all-or-fail, nothing written)
// ---------------------------------------------------------------------------

describe("import conflicts", () => {
  it("an existing entity type key answers 409 and writes nothing", async () => {
    holder.store.getEntityTypeByKey.mockResolvedValue({ entityTypeId: "et-x", key: "person" });
    const res = await postImport(importPayload());
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("RESOURCE_CONFLICT");
    expect(res.json().error.message).toContain("person");
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
    expect(holder.store.createRelationType).not.toHaveBeenCalled();
    expect(holder.store.createLens).not.toHaveBeenCalled();
  });

  it("an existing relation type key answers 409 and writes nothing", async () => {
    holder.store.getRelationTypeByKey.mockResolvedValue({ relationTypeId: "rt-x", key: "works_for" });
    const res = await postImport(importPayload());
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain("Relation type with key 'works_for' already exists");
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
  });

  it("an existing lens key answers 409 and writes nothing", async () => {
    holder.store.getLensByKey.mockResolvedValue({ lensId: "lens-x", key: "imported" });
    const res = await postImport(importPayload());
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain("Lens with key 'imported' already exists");
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
    expect(holder.store.createLens).not.toHaveBeenCalled();
  });

  it("a mid-payload conflict writes nothing — validate-then-write", async () => {
    // First entity type is clean; the second one already exists.
    holder.store.getEntityTypeByKey.mockImplementation(async (key: string) =>
      key === "company" ? { entityTypeId: "et-x", key: "company" } : null,
    );
    const res = await postImport({
      entityTypes: [
        entityType("person", "Person"),
        entityType("company", "Company"),
      ],
      relationTypes: [],
      lenses: [],
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain("company");
    // The clean first object was NOT written — no partial import.
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
  });

  it("names EVERY conflicting key in one response", async () => {
    holder.store.getEntityTypeByKey.mockResolvedValue({ entityTypeId: "et-x" });
    holder.store.getRelationTypeByKey.mockResolvedValue({ relationTypeId: "rt-x" });
    holder.store.getLensByKey.mockResolvedValue({ lensId: "lens-x" });
    const res = await postImport(importPayload());
    expect(res.statusCode).toBe(409);
    const message = res.json().error.message as string;
    expect(message).toContain("Entity type with key 'person' already exists");
    expect(message).toContain("Relation type with key 'works_for' already exists");
    expect(message).toContain("Lens with key 'imported' already exists");
  });

  it("an intra-payload duplicate key conflicts like the sequential write would have", async () => {
    const res = await postImport({
      entityTypes: [
        entityType("person", "Person"),
        entityType("person", "Person Again"),
      ],
      relationTypes: [],
      lenses: [],
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain("Entity type with key 'person' already exists");
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
  });
});

describe("the parent end", () => {
  const flagged = (parent?: string | null): Record<string, unknown> => {
    const [rt] = importPayload().relationTypes as Record<string, unknown>[];
    return importPayload({ relationTypes: [parent === undefined ? rt : { ...rt, parent }] });
  };

  it("export carries each relation type's parent end, null when unset", async () => {
    const [rt] = FULL_SCHEMA.relationTypes;
    holder.store.getFullSchema.mockResolvedValue({
      ...FULL_SCHEMA,
      relationTypes: [{ ...rt, parent: "target" }, { ...rt, key: "knows", parent: null }],
    });
    const res = await app.inject({ method: "GET", url: "/api/ontologies/onto/model/export" });
    expect(res.statusCode).toBe(200);
    expect(res.json().relationTypes.map((r: { parent: unknown }) => r.parent)).toEqual(["target", null]);
  });

  it("import creates the relation type with its parent end after checking the stored relations", async () => {
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const res = await postImport(flagged("target"));
    expect(res.statusCode, res.body).toBe(201);
    expect(holder.store.findRelationRuleViolations).toHaveBeenCalledWith({
      works_for: { parent: "target", onePerPair: true },
    });
    expect(holder.store.createRelationType.mock.calls[0]![6]).toEqual({ parent: "target", onePerPair: true });
  });

  it.each([["absent", undefined], ["null", null]])(
    "import of a payload whose parent is %s creates an ordinary relation type, unchecked",
    async (_case, parent) => {
      holder.store.createLens.mockResolvedValue(LENS_DATA);
      const res = await postImport(flagged(parent));
      expect(res.statusCode, res.body).toBe(201);
      expect(holder.store.findRelationRuleViolations).not.toHaveBeenCalled();
      expect(holder.store.createRelationType.mock.calls[0]![6]).toEqual({ parent: null, onePerPair: false });
    },
  );

  it("violators in the stored relations answer 409 with the violation list; nothing is written", async () => {
    const violations = [{ rule: "two_parents", count: 1, entities: [{ type: "person", id: "p-1" }] }];
    holder.store.findRelationRuleViolations.mockResolvedValue(violations);
    const res = await postImport(flagged("target"));
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("RESOURCE_CONFLICT");
    expect(res.json().error.details).toEqual({ violations });
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
    expect(holder.store.createRelationType).not.toHaveBeenCalled();
    expect(holder.store.createLens).not.toHaveBeenCalled();
  });

  it("rejects a parent end other than source or target with 422; nothing is written", async () => {
    const res = await postImport(flagged("middle"));
    expect(res.statusCode).toBe(422);
    expect(holder.store.findRelationRuleViolations).not.toHaveBeenCalled();
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
  });
});

describe("one per pair", () => {
  const paired = (onePerPair?: boolean): Record<string, unknown> => {
    const [rt] = importPayload().relationTypes as Record<string, unknown>[];
    return importPayload({ relationTypes: [onePerPair === undefined ? rt : { ...rt, onePerPair }] });
  };

  it("export carries it only where it is on", async () => {
    const [rt] = FULL_SCHEMA.relationTypes;
    holder.store.getFullSchema.mockResolvedValue({
      ...FULL_SCHEMA,
      relationTypes: [
        { ...rt, parent: null, onePerPair: true },
        { ...rt, key: "knows", parent: null, onePerPair: false },
      ],
    });
    const res = await app.inject({ method: "GET", url: "/api/ontologies/onto/model/export" });
    expect(res.statusCode).toBe(200);
    expect(res.json().relationTypes.map((r: { onePerPair?: unknown }) => r.onePerPair)).toEqual([true, undefined]);
  });

  it("import creates the relation type with it after checking the stored relations", async () => {
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const res = await postImport(paired(true));
    expect(res.statusCode, res.body).toBe(201);
    expect(holder.store.findRelationRuleViolations).toHaveBeenCalledWith({
      works_for: { parent: null, onePerPair: true },
    });
    expect(holder.store.createRelationType.mock.calls[0]![6]).toEqual({ parent: null, onePerPair: true });
  });

  it("a pair the stored relations link twice answers 409; nothing is written", async () => {
    const violations = [{ rule: "duplicate_pair", count: 1, entities: [{ type: "person", id: "p-1" }] }];
    holder.store.findRelationRuleViolations.mockResolvedValue(violations);
    const res = await postImport(paired(true));
    expect(res.statusCode).toBe(409);
    expect(res.json().error.details).toEqual({ violations });
    expect(holder.store.createRelationType).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Import — validations (collected, nothing written)
// ---------------------------------------------------------------------------

describe("import validations", () => {

  it("rejects a relation type endpoint missing from the payload", async () => {
    const res = await postImport({
      entityTypes: [entityType("person", "Person")],
      relationTypes: [
        {
          key: "works_for",
          displayName: "Works For",
          fromEntityTypeKey: "nonexistent",
          toEntityTypeKey: "person",
        },
      ],
      lenses: [],
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.message).toContain("nonexistent");
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
  });

  it("rejects a document property on a relation type", async () => {
    const res = await postImport({
      entityTypes: [entityType("person", "Person")],
      relationTypes: [
        {
          key: "knows",
          displayName: "Knows",
          fromEntityTypeKey: "person",
          toEntityTypeKey: "person",
          properties: [
            { key: "notes", displayName: "Notes", dataType: "document", required: false },
          ],
        },
      ],
      lenses: [],
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.message).toContain(
      "document properties are only supported on entity types",
    );
  });

  it("rejects an agent allowlist naming an unknown tool", async () => {
    const res = await postImport({
      entityTypes: [],
      relationTypes: [],
      lenses: [
        {
          key: "lens",
          name: "Lens",
          assistants: {
            agents: [{ key: "helper", name: "Helper", tools: ["query", "not_a_tool"] }],
          },
        },
      ],
    });
    expect(res.statusCode).toBe(422);
    const message = res.json().error.message as string;
    expect(message).toContain("not_a_tool");
    expect(message).toContain("Available tools:");
    expect(holder.store.createLens).not.toHaveBeenCalled();
    expect(holder.store.upsertAgent).not.toHaveBeenCalled();
  });

  it("imports an agent allowlist without the tools agents no longer have", async () => {
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    holder.store.addIncludesType.mockResolvedValue({ key: "person", properties: null });
    const payload = importPayload();
    (payload.lenses as Record<string, unknown>[])[0]!.assistants = {
      agents: [{ key: "helper", name: "Helper", tools: ["get_schema", "execute_query", "list_relations", "get_entity"] }],
    };
    const res = await postImport(payload);
    expect(res.statusCode, res.body).toBe(201);
    expect(holder.store.upsertAgent.mock.calls.map((call) => call[6])).toEqual([["execute_query", "get_entity"]]);
  });

  it("imports a 6.0 agent allowlist without the tools agents no longer have", async () => {
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    holder.store.addIncludesType.mockResolvedValue({ key: "person", properties: null });
    const payload = importPayload({ formatVersion: "6.0" });
    (payload.lenses as Record<string, unknown>[])[0]!.aiAgents = [
      { key: "helper", name: "Helper", tools: ["list_relations", "search", "get_schema"] },
    ];
    const res = await postImport(payload);
    expect(res.statusCode, res.body).toBe(201);
    expect(holder.store.upsertAgent.mock.calls.map((call) => call[6])).toEqual([["search"]]);
  });

  it("still rejects another unknown tool beside a former one", async () => {
    const payload = importPayload();
    (payload.lenses as Record<string, unknown>[])[0]!.assistants = {
      agents: [{ key: "helper", name: "Helper", tools: ["get_schema", "execute_query", "not_a_tool"] }],
    };
    const res = await postImport(payload);
    expect(res.statusCode).toBe(422);
    const message = res.json().error.message as string;
    expect(message).toContain("references unknown tool(s): ['not_a_tool']. Available tools:");
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
    expect(holder.store.upsertAgent).not.toHaveBeenCalled();
  });

  it("rejects a document saved-query parameter", async () => {
    const res = await postImport({
      entityTypes: [],
      relationTypes: [],
      lenses: [
        {
          key: "imported",
          name: "Imported",
          savedQueries: [
            {
              key: "find-people",
              name: "Find People",
              description: "Find people by name",
              steps: [{ name: "main", type: "oql", oql: "MATCH (p:person) RETURN p" }],
              parameters: [{ name: "bio", description: "A document", dataType: "document" }],
            },
          ],
        },
      ],
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.message).toContain("scalar");
    expect(holder.store.upsertSavedQuery).not.toHaveBeenCalled();
  });

  it("rejects an unknown saved-query step type", async () => {
    const res = await postImport({
      entityTypes: [],
      relationTypes: [],
      lenses: [
        {
          key: "lens",
          name: "Lens",
          savedQueries: [
            {
              key: "broken",
              name: "Broken",
              description: "Bad step",
              steps: [{ name: "main", type: "sql", oql: "SELECT 1" }],
            },
          ],
        },
      ],
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    expect(res.json().error.details.errors).toEqual([expect.objectContaining({ path: "/lenses/0/savedQueries/0/steps/0/type" })]);
    expect(holder.store.upsertSavedQuery).not.toHaveBeenCalled();
  });

  it("validates pipelines structurally like definition time — but never against a lens", async () => {
    const res = await postImport({
      entityTypes: [],
      relationTypes: [],
      lenses: [
        {
          key: "lens",
          name: "Lens",
          savedQueries: [
            {
              key: "broken",
              name: "Broken",
              description: "Structural problems",
              steps: [
                { name: "main", type: "oql", oql: "MATCH (p:person) RETURN p" },
                { name: "main", type: "oql" },
              ],
              parameters: [{ name: "unused", description: "Never used", dataType: "string" }],
            },
          ],
        },
      ],
    });
    expect(res.statusCode).toBe(422);
    const message = res.json().error.message as string;
    expect(message).toContain("already used by");
    expect(message).toContain("Required for oql steps");
    expect(message).toContain("unused");
  });

  it("refuses a current payload's search step with a field it does not define, at its path", async () => {
    const res = await postImport(
      importPayload({
        lenses: [
          {
            key: "imported",
            name: "Imported",
            savedQueries: [
              { key: "stray", name: "Stray", description: "d", steps: [{ name: "found", type: "search", query: "x", entityTypeKey: "person" }] },
            ],
          },
        ],
      }),
    );
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.errors).toEqual([
      expect.objectContaining({ path: "/lenses/0/savedQueries/0/steps/0/entityTypeKey" }),
    ]);
    expect(holder.store.upsertSavedQuery).not.toHaveBeenCalled();
  });

  it("a 7.0 payload's search steps become entity searches; one binding a non-reference is left out and named", async () => {
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const steps = (field: string) => [
      { name: "found", type: "search", entityTypeKey: "person", query: "$q", limit: 3 },
      { name: "more", type: "oql", oql: "MATCH (p:person) WHERE p._id IN $ids RETURN p", bindings: { ids: `{{found.${field}}}` } },
    ];
    const query = (key: string, field: string) => ({
      key,
      name: key,
      description: "Find, then read",
      steps: steps(field),
      parameters: [{ name: "q", description: "Who", dataType: "string" }],
    });
    const res = await postImport(
      importPayload({
        formatVersion: "7.0",
        lenses: [{ key: "imported", name: "Imported", savedQueries: [query("by-id", "_id"), query("by-email", "email")] }],
      }),
    );
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().leftOutSavedQueries).toEqual([{ lens: "imported", key: "by-email" }]);
    expect(holder.store.upsertSavedQuery).toHaveBeenCalledTimes(1);
    expect(holder.store.upsertSavedQuery.mock.calls[0]![2]).toBe("by-id");
    expect(JSON.parse(holder.store.upsertSavedQuery.mock.calls[0]![5] as string)[0]).toEqual({
      name: "found",
      type: "search",
      query: "$q",
      types: ["person"],
      limit: 3,
    });
  });

  it("imports a structurally sound pipeline whose OQL names types no lens exposes", async () => {
    // No lens check on import: this pipeline fails at first RUN, not here.
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const res = await postImport({
      entityTypes: [],
      relationTypes: [],
      lenses: [
        {
          key: "imported",
          name: "Imported",
          savedQueries: [
            {
              key: "find-ghosts",
              name: "Find Ghosts",
              description: "Names a type that exists nowhere",
              steps: [{ name: "main", type: "oql", oql: "MATCH (g:ghost) RETURN g" }],
            },
          ],
        },
      ],
    });
    expect(res.statusCode).toBe(201);
    expect(holder.store.upsertSavedQuery).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Import — key patterns
// ---------------------------------------------------------------------------

describe("import key patterns", () => {
  it("rejects a property named '_id' — the documented identity-overwrite hole", async () => {
    const res = await postImport({
      entityTypes: [
        {
          key: "person",
          displayName: "Person",
          nameProperty: "_id",
          properties: [{ key: "_id", displayName: "Id", dataType: "string", required: false }],
        },
      ],
      relationTypes: [],
      lenses: [],
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    expect(res.json().error.message).toContain("'_id'");
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
    expect(holder.store.createProperty).not.toHaveBeenCalled();
  });

  it("rejects an underscore-leading lens key", async () => {
    const res = await postImport({
      entityTypes: [],
      relationTypes: [],
      lenses: [{ key: "_hidden", name: "Hidden" }],
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.message).toContain("'_hidden'");
    expect(holder.store.createLens).not.toHaveBeenCalled();
  });

  it("collects every offending key across kinds in one response", async () => {
    const res = await postImport({
      entityTypes: [entityType("BadType", "Bad")],
      relationTypes: [
        {
          key: "BAD_REL",
          displayName: "Bad Rel",
          fromEntityTypeKey: "BadType",
          toEntityTypeKey: "BadType",
          properties: [],
        },
      ],
      lenses: [
        {
          key: "lens",
          name: "Lens",
          assistants: { agents: [{ key: "Bad Agent", name: "Bad" }] },
          savedQueries: [
            {
              key: "9bad",
              name: "Bad",
              description: "Bad key",
              steps: [{ name: "main", type: "oql", oql: "MATCH (p:person) RETURN p" }],
            },
          ],
        },
      ],
    });
    expect(res.statusCode).toBe(422);
    const body = res.json();
    const message = body.error.message as string;
    expect(message).toContain("'BadType'");
    expect(message).toContain("'BAD_REL'");
    expect(message).toContain("'Bad Agent'");
    expect(message).toContain("'9bad'");
    expect(body.error.details.errors).toHaveLength(4);
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
    expect(holder.store.createLens).not.toHaveBeenCalled();
  });

  // The cap is 64 characters, uniformly on every key kind; import collects
  // every over-long key like it collects pattern violations.
  it("collects every over-long key across kinds in one response, cap stated", async () => {
    const long = (prefix: string): string => prefix + "k".repeat(65 - prefix.length);
    const res = await postImport({
      entityTypes: [
        {
          key: long("et"),
          displayName: "Long ET",
          nameProperty: long("etp"),
          properties: [
            { key: long("etp"), displayName: "Long Prop", dataType: "string", required: false },
          ],
        },
        entityType("anchor", "Anchor"),
      ],
      relationTypes: [
        {
          key: long("rt"),
          displayName: "Long RT",
          fromEntityTypeKey: "anchor",
          toEntityTypeKey: "anchor",
          properties: [
            { key: long("rtp"), displayName: "Long Prop", dataType: "string", required: false },
          ],
        },
      ],
      lenses: [
        {
          key: long("lens"),
          name: "Long Lens",
          assistants: { agents: [{ key: long("agent"), name: "Long Agent" }] },
          savedQueries: [
            {
              key: long("sq"),
              name: "Long Query",
              description: "Long key",
              steps: [{ name: "main", type: "oql", oql: "MATCH (p:anchor) RETURN p" }],
            },
          ],
        },
      ],
    });
    expect(res.statusCode).toBe(422);
    const body = res.json();
    const errors = body.error.details.errors as string[];
    expect(errors).toHaveLength(7);
    for (const kind of ["et", "etp", "rt", "rtp", "lens", "agent", "sq"]) {
      expect(errors.some((e) => e.includes(`'${long(kind)}'`))).toBe(true);
    }
    for (const e of errors) {
      expect(e).toContain("64");
    }
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
    expect(holder.store.createLens).not.toHaveBeenCalled();
  });

  it("a 64-character key of every kind passes the length check", async () => {
    const exact = (prefix: string): string => prefix + "k".repeat(64 - prefix.length);
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const res = await postImport({
      entityTypes: [entityType(exact("et"), "ET")],
      relationTypes: [],
      lenses: [{ key: exact("lens"), name: "Lens" }],
    });
    expect(res.statusCode).toBe(201);
  });

  it("reports pattern violations and structural rules together", async () => {
    const res = await postImport({
      entityTypes: [entityType("_bad", "Bad")],
      relationTypes: [
        {
          key: "knows",
          displayName: "Knows",
          fromEntityTypeKey: "_bad",
          toEntityTypeKey: "_bad",
          properties: [
            { key: "notes", displayName: "Notes", dataType: "document", required: false },
          ],
        },
      ],
      lenses: [
        {
          key: "lens",
          name: "Lens",
          assistants: { agents: [{ key: "helper", name: "Helper", tools: ["nope"] }] },
        },
      ],
    });
    expect(res.statusCode).toBe(422);
    const body = res.json();
    const message = body.error.message as string;
    expect(message).toContain("'_bad'");
    expect(message).toContain("document properties are only supported on entity types");
    expect(message).toContain("nope");
    expect(body.error.details.errors.length).toBeGreaterThanOrEqual(3);
  });
});

// ---------------------------------------------------------------------------
// Import — side effects with an embedding provider
// ---------------------------------------------------------------------------

describe("import side effects with a provider", () => {
  it("embeds saved-query descriptions and ensures their index", async () => {
    const embedded: string[] = [];
    setEmbeddingProvider({
      dimensions: 8,
      embed: async (text: string) => {
        embedded.push(text);
        return [0.1, 0.2];
      },
    });
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const res = await postImport({
      entityTypes: [
        {
          key: "person",
          displayName: "Person",
          nameProperty: "name",
          properties: [
            { key: "name", displayName: "Name", dataType: "string", required: true },
            { key: "bio", displayName: "Bio", dataType: "document", required: false },
          ],
        },
      ],
      relationTypes: [],
      lenses: [
        {
          key: "imported",
          name: "Imported",
          savedQueries: [
            {
              key: "find-people",
              name: "Find People",
              description: "Find people by name",
              steps: [{ name: "main", type: "oql", oql: "MATCH (p:person) RETURN p" }],
            },
          ],
        },
      ],
    });
    expect(res.statusCode).toBe(201);
    // The description was embedded as written and handed to the store.
    expect(embedded).toEqual(["Find people by name"]);
    expect(holder.store.upsertSavedQuery.mock.calls[0]![8]).toEqual([0.1, 0.2]);
    // The shared saved-query index is ensured once at the end.
    expect(holder.store.ensureSavedQueryVectorIndex).toHaveBeenCalledTimes(1);
    expect(holder.store.ensureSavedQueryVectorIndex).toHaveBeenCalledWith(8);
  });

  it("a failing provider fails the import before its design change: nothing is written", async () => {
    setEmbeddingProvider({
      dimensions: 8,
      embed: async () => {
        throw new Error("provider down");
      },
    });
    const res = await postImport({
      entityTypes: [
        {
          key: "person",
          displayName: "Person",
          nameProperty: "name",
          properties: [{ key: "name", displayName: "Name", dataType: "string", required: true }],
        },
      ],
      relationTypes: [],
      lenses: [
        {
          key: "imported",
          name: "Imported",
          savedQueries: [
            {
              key: "find-people",
              name: "Find People",
              description: "Find people by name",
              steps: [{ name: "main", type: "oql", oql: "MATCH (p:person) RETURN p" }],
            },
          ],
        },
      ],
    });
    expect(res.statusCode).toBe(500);
    expect(holder.store.changeDesign).not.toHaveBeenCalled();
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
  });
});

describe("search profiles", () => {
  const TREE = {
    kind: "cut",
    limit: 10,
    input: { kind: "group", key: "entity", input: { kind: "keywordSearch", index: "person~default", text: "$query" } },
  };

  it("export nests each lens's search profiles in it, trees as stored", async () => {
    holder.store.getFullSchema.mockResolvedValue({
      entityTypes: [],
      relationTypes: [],
      lenses: [{ lensId: "lens-1", key: "hr_view", name: "HR View", description: null, entityInclusions: [], relationInclusions: [] }],
    });
    holder.store.listSearchProfiles.mockResolvedValue([
      { searchProfileId: "sp-1", key: "people", name: "People", description: "Find people", tree: TREE, createdAt: NOW, updatedAt: NOW },
    ]);
    const res = await app.inject({ method: "GET", url: "/api/ontologies/onto/model/export" });
    expect(res.statusCode).toBe(200);
    expect(res.json().lenses[0].searchProfiles).toEqual([
      { key: "people", name: "People", description: "Find people", tree: TREE },
    ]);
  });

  it("refuses a node field the stored tree does not define at its payload path; writes nothing", async () => {
    const res = await postImport(
      importPayload({
        lenses: [
          {
            key: "imported",
            name: "Imported",
            searchProfiles: [{ key: "people", name: "People", description: "d", tree: { ...TREE, subQuery: 1 } }],
          },
        ],
      }),
    );
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.errors).toEqual([
      { path: "/lenses/0/searchProfiles/0/tree/subQuery", message: "Unknown field of a cut node: 'subQuery'" },
    ]);
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
  });

  it("collects a bad key and the rule that needs no lens with the other violations; writes nothing", async () => {
    const res = await postImport(
      importPayload({
        lenses: [
          {
            key: "imported",
            name: "Imported",
            searchProfiles: [
              { key: "Bad Key", name: "Bad", description: "d", tree: TREE },
              { key: "no-query", name: "No query", description: "d", tree: { kind: "group", key: "entity", input: { kind: "keywordSearch", index: "x", text: "people" } } },
            ],
          },
        ],
      }),
    );
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.errors).toEqual([
      expect.stringMatching(/^Import error: invalid search profile key 'Bad Key'/),
      "Import error: search profile 'no-query' of lens 'imported' tree: At least one search node's text holds $query, where the runtime query goes",
    ]);
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
    expect(holder.store.upsertSearchProfile).not.toHaveBeenCalled();
  });
});

describe("runtime skills", () => {
  const SKILL = { key: "find-people", description: "Find people by name.", requires: ["entities"], content: "# Find people\n" };

  it("export nests each lens's runtime skills in it", async () => {
    holder.store.getFullSchema.mockResolvedValue({
      entityTypes: [],
      relationTypes: [],
      lenses: [{ lensId: "lens-1", key: "hr_view", name: "HR View", description: null, entityInclusions: [], relationInclusions: [] }],
    });
    holder.store.listRuntimeSkills.mockResolvedValue([{ runtimeSkillId: "rs-1", ...SKILL, createdAt: NOW, updatedAt: NOW }]);
    const res = await app.inject({ method: "GET", url: "/api/ontologies/onto/model/export" });
    expect(res.statusCode).toBe(200);
    expect(res.json().lenses[0].skills).toEqual([SKILL]);
    expect(holder.store.listRuntimeSkills).toHaveBeenCalledWith("lens-1");
  });

  it("import writes each lens's runtime skills into the lens it creates", async () => {
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const res = await postImport(importPayload({ lenses: [{ key: "imported", name: "Imported", skills: [SKILL] }] }));
    expect(res.statusCode, res.body).toBe(201);
    const lensId = holder.store.createLens.mock.calls[0]![0];
    const [skillLensId, skillId, key, description, requires, content] = holder.store.upsertRuntimeSkill.mock.calls[0]!;
    expect([skillLensId, key, description, requires, content]).toEqual(
      [lensId, SKILL.key, SKILL.description, SKILL.requires, SKILL.content],
    );
    expect(skillId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("a skill written before affordances imports requiring nothing", async () => {
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const { requires: _requires, ...older } = SKILL;
    const res = await postImport(importPayload({ lenses: [{ key: "imported", name: "Imported", skills: [older] }] }));
    expect(res.statusCode, res.body).toBe(201);
    expect(holder.store.upsertRuntimeSkill.mock.calls[0]![4]).toEqual([]);
  });

  it("an agent's skill allowlist travels; one written before skills imports reading none", async () => {
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const agents = [
      { key: "with_skills", name: "With", skills: ["find-people"] },
      { key: "every_skill", name: "Every", skills: null },
      { key: "older", name: "Older" },
    ];
    const res = await postImport(
      importPayload({ lenses: [{ key: "imported", name: "Imported", assistants: { agents }, skills: [SKILL] }] }),
    );
    expect(res.statusCode, res.body).toBe(201);
    expect(holder.store.upsertAgent.mock.calls.map((call) => [call[2], call[7]])).toEqual([
      ["with_skills", ["find-people"]],
      ["every_skill", null],
      ["older", []],
    ]);
  });

  it("a payload without skills imports, writing none", async () => {
    holder.store.createLens.mockResolvedValue(LENS_DATA);
    const res = await postImport(importPayload());
    expect(res.statusCode).toBe(201);
    expect(holder.store.upsertRuntimeSkill).not.toHaveBeenCalled();
  });

  it("collects a bad key, a duplicate key and bad fields with the other violations; writes nothing", async () => {
    const res = await postImport(
      importPayload({
        lenses: [
          {
            key: "imported",
            name: "Imported",
            assistants: { agents: [{ key: "reader", name: "Reader", skills: ["Bad_Key", "find-people", "find-people"] }] },
            skills: [SKILL, { ...SKILL }, { key: "Bad_Key", description: "", requires: ["read"], content: "" }],
          },
        ],
      }),
    );
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.errors).toEqual([
      "Import error: agent 'reader' of lens 'imported': skills names invalid runtime skill key(s): ['Bad_Key']",
      "Import error: agent 'reader' of lens 'imported': skills names a key more than once: ['find-people']",
      "Import error: duplicate runtime skill 'find-people' in lens 'imported'",
      expect.stringMatching(/^Import error: Invalid runtime skill key 'Bad_Key'/),
      "Import error: runtime skill 'Bad_Key' of lens 'imported': description must be 1 to 1024 characters",
      expect.stringMatching(/^Import error: runtime skill 'Bad_Key' of lens 'imported': requires names unknown affordance\(s\): 'read'/),
      "Import error: runtime skill 'Bad_Key' of lens 'imported': content must not be empty",
    ]);
    expect(holder.store.createEntityType).not.toHaveBeenCalled();
    expect(holder.store.upsertRuntimeSkill).not.toHaveBeenCalled();
  });
});
