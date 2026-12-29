/**
 * App data over REST with a mocked store: what a request may look like,
 * the status and body of each answer, and that a refused request never
 * reaches the store.
 */

import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ConflictError, NotFoundError } from "../../src/core/exceptions.js";
import { invalidateLoadedSchemaCache } from "../../src/runtime/schemaCache.js";
import { createMockRuntimeStore, makeFullSchema } from "./helpers.js";

const holder = { store: createMockRuntimeStore() };
vi.mock("../../src/core/ports.js", () => ({
  getModelingStore: async () => ({}),
  getRuntimeStore: async (key: string) => {
    if (key === "missing") throw new NotFoundError("Ontology 'missing' not found");
    return holder.store;
  },
  supportsKeywordRanking: async () => false,
}));

const url = "/api/ontologies/test_ont/runtime/lenses/test_lens/app-data";
let app: FastifyInstance;

beforeAll(async () => {
  app = await (await import("../../src/app.js")).createApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(() => {
  holder.store = createMockRuntimeStore();
  holder.store.getFullSchemaWithLensInclusions.mockResolvedValue(makeFullSchema({ lensKey: "test_lens" }));
  invalidateLoadedSchemaCache();
});

type Method = "GET" | "PUT" | "POST" | "DELETE";
const call = (method: Method, path = "", payload?: unknown) =>
  app.inject({ method, url: `${url}${path}`, ...(payload === undefined ? {} : { payload: payload as object }) });

const errorsOf = (response: { json(): any }) => response.json().error.details.errors as { path: string; message: string }[];

function expectNothingWritten(): void {
  const { put, delete: remove, batch } = holder.store.appDataStore;
  for (const write of [put, remove, batch]) expect(write).not.toHaveBeenCalled();
}

const put = (over: object = {}) => ({ operation: "put", collection: "my-app.mapping", key: "k", value: 1, ...over });
const del = (over: object = {}) => ({ operation: "delete", collection: "my-app.mapping", key: "k", ...over });

describe("one record", () => {
  it("answers 201 when created and 200 when replaced, with the record", async () => {
    const value = { remoteId: "c91e" };
    const created = await call("PUT", "/my-app.mapping/7f3a", { value });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toEqual({ collection: "my-app.mapping", key: "7f3a", value });
    holder.store.appDataStore.put.mockResolvedValue(false);
    const replaced = await call("PUT", "/my-app.mapping/7f3a", { value: null });
    expect(replaced.statusCode).toBe(200);
    expect(replaced.json()).toEqual({ collection: "my-app.mapping", key: "7f3a", value: null });
    expect(holder.store.appDataStore.put.mock.calls).toEqual([
      ["my-app.mapping", "7f3a", value],
      ["my-app.mapping", "7f3a", null],
    ]);
  });

  it("answers APP_DATA_NOT_FOUND for a missing record", async () => {
    for (const method of ["GET", "DELETE"] as const) {
      const response = await call(method, "/my-app.mapping/nope");
      expect(response.statusCode).toBe(404);
      expect(response.json().error).toMatchObject({
        code: "RESOURCE_NOT_FOUND",
        details: { code: "APP_DATA_NOT_FOUND" },
      });
    }
  });

  it("reads a stored null as a record, and deletes with an empty 204", async () => {
    holder.store.appDataStore.get.mockResolvedValue({ collection: "c", key: "k", value: null });
    expect((await call("GET", "/c/k")).json()).toEqual({ collection: "c", key: "k", value: null });
    holder.store.appDataStore.delete.mockResolvedValue(true);
    const deleted = await call("DELETE", "/c/k");
    expect([deleted.statusCode, deleted.body]).toEqual([204, ""]);
  });

  it("refuses a body without a value, or with more than one", async () => {
    const missing = await call("PUT", "/c/k", {});
    expect(missing.statusCode).toBe(422);
    expect(errorsOf(missing)).toEqual([{ path: "/value", message: "Required" }]);
    for (const body of [{ value: 1, version: 3 }, []]) {
      expect((await call("PUT", "/c/k", body)).statusCode).toBe(422);
    }
    expectNothingWritten();
  });
});

describe("names", () => {
  it.each(["a/b", "a%b", "a+b", "a b", "Ünit", "😀", " lead", "...", "\u0080", "k".repeat(512), "😀".repeat(512)])(
    "takes %j as a key, exactly",
    async (key) => {
      expect((await call("PUT", `/c/${encodeURIComponent(key)}`, { value: 1 })).statusCode).toBe(201);
      expect(holder.store.appDataStore.put).toHaveBeenCalledWith("c", key, 1);
    },
  );

  it.each([
    ["key", put({ key: "" })],
    ["key", put({ key: "." })],
    ["key", del({ key: ".." })],
    ["key", put({ key: "a\u0000" })],
    ["key", put({ key: "a\n" })],
    ["key", put({ key: "\u007f" })],
    ["key", put({ key: "k".repeat(513) })],
    ["key", put({ key: 7 })],
    ["collection", put({ collection: "" })],
    ["collection", put({ collection: ".." })],
    ["collection", del({ collection: "c".repeat(65) })],
    ["collection", put({ collection: "\u001f" })],
  ])("refuses the %s of %j", async (field, operation) => {
    const response = await call("POST", "", [operation]);
    expect(response.statusCode).toBe(422);
    expect(errorsOf(response)).toEqual([{ path: `/0/${field}`, message: expect.any(String) }]);
    expectNothingWritten();
  });

  it("refuses a lone surrogate in a batch and a bad name in the path", async () => {
    const response = await app.inject({
      method: "POST",
      url,
      headers: { "content-type": "application/json" },
      payload: '[{"operation":"put","collection":"c","key":"\\ud800","value":1}]',
    });
    expect(errorsOf(response).map((error) => error.path)).toEqual(["/0/key"]);
    for (const method of ["GET", "PUT", "DELETE"] as const) {
      const bad = await call(method, "/c/a%00", method === "PUT" ? { value: 1 } : undefined);
      expect(bad.statusCode).toBe(422);
      expect(errorsOf(bad).map((error) => error.path)).toEqual(["/key"]);
    }
    expect((await call("GET", `/${"c".repeat(65)}`)).statusCode).toBe(422);
    expectNothingWritten();
  });
});

describe("a batch", () => {
  it("hands the store every operation and answers an empty 204", async () => {
    const operations = [put({ key: "a", value: null }), del({ key: "b" })];
    const response = await call("POST", "", operations);
    expect([response.statusCode, response.body]).toEqual([204, ""]);
    expect(holder.store.appDataStore.batch).toHaveBeenCalledWith(operations);
  });

  it("names the place of a missing value", async () => {
    const response = await call("POST", "", [put({ key: "a" }), del({ key: "b" }), { ...put(), value: undefined }]);
    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({
      error: {
        code: "VALIDATION_ERROR",
        message: "Request validation failed",
        details: { errors: [{ path: "/2/value", message: "Required" }] },
      },
    });
    expectNothingWritten();
  });

  it.each([
    ["an empty list", [], "/"],
    ["an object", { writes: [] }, "/"],
    ["an unknown operation", [put(), { ...del({ key: "x" }), operation: "patch" }], "/1/operation"],
    ["the same record twice", [put(), put({ collection: "other" }), del()], "/2"],
  ])("refuses %s", async (_what, body, path) => {
    const response = await call("POST", "", body);
    expect(response.statusCode).toBe(422);
    expect(errorsOf(response).map((error) => error.path)).toEqual([path]);
    expectNothingWritten();
  });

  it("answers invalid JSON with 400 and a held lock with 409", async () => {
    const broken = await app.inject({ method: "POST", url, headers: { "content-type": "application/json" }, payload: "[{" });
    expect([broken.statusCode, broken.json().error.code]).toEqual([400, "INVALID_JSON"]);
    expectNothingWritten();
    holder.store.appDataStore.batch.mockRejectedValue(new ConflictError("busy"));
    const busy = await call("POST", "", [put()]);
    expect([busy.statusCode, busy.json().error]).toEqual([409, { code: "RESOURCE_CONFLICT", message: "busy" }]);
  });
});

describe("the lists", () => {
  it("pages collections and records: 50 from the start, no upper limit", async () => {
    holder.store.appDataStore.collections.mockResolvedValue([["a", "b"], 2]);
    holder.store.appDataStore.list.mockResolvedValue([[{ collection: "a", key: "k", value: [1] }], 9]);
    expect((await call("GET")).json()).toEqual({
      items: [{ collection: "a" }, { collection: "b" }],
      total: 2,
      limit: 50,
      offset: 0,
    });
    expect((await call("GET", "/a?limit=100000&offset=8")).json()).toEqual({
      items: [{ key: "k", value: [1] }],
      total: 9,
      limit: 100000,
      offset: 8,
    });
    expect(holder.store.appDataStore.list).toHaveBeenCalledWith("a", 100000, 8);
  });

  it.each(["limit=0", "limit=-1", "limit=1.5", "limit=x", "limit=1e30", "offset=-1", "offset=0.5"])(
    "refuses %s",
    async (query) => {
      for (const path of ["", "/a"]) {
        const response = await call("GET", `${path}?${query}`);
        expect(response.statusCode).toBe(422);
        expect(errorsOf(response).map((error) => error.path)).toEqual([`/${query.split("=")[0]}`]);
      }
    },
  );
});

describe("the lens", () => {
  const every: [Method, string, unknown?][] = [
    ["GET", ""],
    ["GET", "/c"],
    ["GET", "/c/k"],
    ["PUT", "/c/k", { value: 1 }],
    ["DELETE", "/c/k"],
    ["POST", "", [put()]],
  ];

  it("is not found when unknown, on every route, and so is an unknown ontology", async () => {
    holder.store.getFullSchemaWithLensInclusions.mockResolvedValue(null);
    for (const [method, path, payload] of every) {
      const lens = await call(method, path, payload);
      expect(lens.json().error, `${method} ${path}`).toEqual({
        code: "RESOURCE_NOT_FOUND",
        message: expect.stringContaining("Lens 'test_lens' not found"),
      });
      const ontology = await app.inject({
        method,
        url: `${url.replace("test_ont", "missing")}${path}`,
        ...(payload === undefined ? {} : { payload: payload as object }),
      });
      expect(ontology.json().error).toEqual({ code: "RESOURCE_NOT_FOUND", message: "Ontology 'missing' not found" });
    }
    expectNothingWritten();
  });

  it("has no app data below a ruleset", async () => {
    holder.store.rulesetStore.get.mockResolvedValue({ key: "r", anchor: null, anchorFound: false, writeAccess: "full" });
    const response = await app.inject({ url: url.replace("/app-data", "/rulesets/r/app-data") });
    expect(response.json().error).toEqual({ code: "RESOURCE_NOT_FOUND", message: "Not Found" });
  });
});

describe("the OpenAPI document", () => {
  const base = "/api/ontologies/{ontologyKey}/runtime/lenses/{lensKey}/app-data";
  let paths: Record<string, Record<string, any>>;
  beforeAll(async () => {
    paths = (await app.inject({ url: "/openapi.json" })).json().paths;
  });

  it.each([
    [base, "get", [200, 401, 403, 404, 422]],
    [base, "post", [204, 400, 401, 403, 404, 409, 413, 422]],
    [`${base}/{collection}`, "get", [200, 401, 403, 404, 422]],
    [`${base}/{collection}/{key}`, "get", [200, 401, 403, 404, 422]],
    [`${base}/{collection}/{key}`, "put", [200, 201, 400, 401, 403, 404, 409, 413, 422]],
    [`${base}/{collection}/{key}`, "delete", [204, 401, 403, 404, 409, 422]],
  ] as const)("names what %s %s answers", (path, method, statuses) => {
    const operation = paths[path]![method];
    expect(operation.summary).toEqual(expect.any(String));
    expect(Object.keys(operation.responses).map(Number)).toEqual(statuses);
    for (const response of Object.values<any>(operation.responses)) expect(response.description).not.toBe("Default Response");
    if (operation.responses[204]) expect(operation.responses[204].content).toBeUndefined();
  });

  it("states the length of a collection and a key", () => {
    const { parameters } = paths[`${base}/{collection}/{key}`]!.get;
    const schemaOf = (name: string) => parameters.find((parameter: any) => parameter.name === name).schema;
    expect(schemaOf("collection")).toMatchObject({ minLength: 1, maxLength: 64 });
    expect(schemaOf("key")).toMatchObject({ minLength: 1, maxLength: 512 });
  });
});
