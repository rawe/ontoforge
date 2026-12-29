/**
 * App data through REST on the database: single records and batches,
 * whole collections in one call and page by page, refused requests that
 * change nothing, one store behind every lens, and its absence from every
 * other surface — search, OQL, schema, export, import and MCP.
 */

import type { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { settings } from "../../src/config.js";
import { closeStores, getRuntimeStore, initStores } from "../../src/core/ports.js";
import { invalidateLoadedSchemaCache } from "../../src/runtime/schemaCache.js";
import { mcpClient } from "../mcpClient.js";
import { buildFixture, createOntology, FIXTURE_ONTOLOGY_KEY, modelPrefix, runtimePrefix, type FixtureIds } from "./fixture.js";
import { wipeDatabase } from "./reset.js";

let app: FastifyInstance;
let ids: FixtureIds;

beforeAll(async () => {
  await initStores();
  await wipeDatabase();
  app = await createApp();
  await app.listen({ port: 0, host: "127.0.0.1" });
});

afterAll(async () => {
  await wipeDatabase();
  await app.close();
  await closeStores();
});

beforeEach(async () => {
  await wipeDatabase();
  invalidateLoadedSchemaCache();
  ids = await buildFixture(app);
});

const base = (lens = "test_lens", ontology = FIXTURE_ONTOLOGY_KEY) => `${runtimePrefix(ontology, lens)}/app-data`;
const at = (collection: string, key: string, root = base()) =>
  `${root}/${encodeURIComponent(collection)}/${encodeURIComponent(key)}`;

async function call(method: "GET" | "PUT" | "POST" | "DELETE", url: string, payload?: unknown) {
  const response = await app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { status: response.statusCode, body: response.body === "" ? null : response.json() };
}

const put = (collection: string, key: string, value: unknown) => ({ operation: "put", collection, key, value });
const remove = (collection: string, key: string) => ({ operation: "delete", collection, key });

describe("records", () => {
  it("are created, replaced, read and deleted under keys that need encoding", async () => {
    for (const key of ["7f3a", "a/b", "a%b", "a%2Fb", "a+b", "a b", "Müller", "?x=1&y#z", "😀"]) {
      const record = at("my-app.mapping", key);
      expect((await call("PUT", record, { value: 1 })).status).toBe(201);
      expect(await call("PUT", record, { value: { n: null } })).toEqual({
        status: 200,
        body: { collection: "my-app.mapping", key, value: { n: null } },
      });
      expect((await call("GET", record)).body).toEqual({ collection: "my-app.mapping", key, value: { n: null } });
      expect((await call("GET", `${base()}/my-app.mapping`)).body.items).toEqual([{ key, value: { n: null } }]);
      expect(await call("DELETE", record)).toEqual({ status: 204, body: null });
      for (const method of ["GET", "DELETE"] as const) {
        const gone = await call(method, record);
        expect([gone.status, gone.body.error.details]).toEqual([404, { code: "APP_DATA_NOT_FOUND" }]);
      }
    }
    expect((await call("GET", base())).body.total).toBe(0);
  });
});

describe("a batch", () => {
  it("stores 30,000 records in one call, listed whole in one call and exactly once page by page", async () => {
    const count = 30_000;
    const key = (i: number) => `k${String(i).padStart(5, "0")}`;
    const operations = Array.from({ length: count }, (_, i) => put("my-app.mapping", key(count - 1 - i), { i }));
    expect((await call("POST", base(), operations)).status).toBe(204);
    const keys = Array.from({ length: count }, (_, i) => key(i));
    const whole = (await call("GET", `${base()}/my-app.mapping?limit=${count}`)).body;
    expect([whole.total, whole.limit]).toEqual([count, count]);
    expect(whole.items.map((item: { key: string }) => item.key)).toEqual(keys);
    const paged: string[] = [];
    for (let offset = 0; offset < count; offset += 7000) {
      const page = (await call("GET", `${base()}/my-app.mapping?limit=7000&offset=${offset}`)).body;
      expect(page.total).toBe(count);
      paged.push(...page.items.map((item: { key: string }) => item.key));
    }
    expect(paged).toEqual(keys);
  });

  it("changes nothing when it is refused", async () => {
    await call("PUT", at("c", "k"), { value: "before" });
    const state = (await call("GET", `${base()}/c`)).body;
    const refused = [
      [put("c", "k", "after"), remove("c", "."), put("c", "new", 1)],
      [remove("c", "k"), { operation: "put", collection: "c", key: "new" }],
      [remove("c", "k"), put("c", "k", 1)],
    ];
    for (const operations of refused) expect((await call("POST", base(), operations)).status).toBe(422);
    const send = (method: "PUT" | "POST", url: string, payload: string) =>
      app.inject({ method, url, payload, headers: { "content-type": "application/json" } });
    for (const response of [await send("POST", base(), '[{"operation": '), await send("PUT", at("c", "k"), '{"value": }')]) {
      expect([response.statusCode, response.json().error.code]).toEqual([400, "INVALID_JSON"]);
    }
    const big = "x".repeat(settings.REQUEST_BODY_LIMIT);
    for (const response of [
      await send("PUT", at("c", "k"), JSON.stringify({ value: big })),
      await send("POST", base(), JSON.stringify([put("c", "k", big)])),
    ]) {
      expect([response.statusCode, response.json().error.code]).toEqual([413, "PAYLOAD_TOO_LARGE"]);
    }
    expect((await call("GET", `${base()}/c`)).body).toEqual(state);
  });
});

describe("one store per ontology", () => {
  it("shows the same through every lens and outlives them", async () => {
    await call("PUT", at("c", "k"), { value: 1 });
    expect((await call("GET", at("c", "k", base("hr_view")))).body.value).toBe(1);
    expect((await call("DELETE", `${modelPrefix(FIXTURE_ONTOLOGY_KEY)}/lenses/${ids.testLensId}`)).status).toBe(200);
    const gone = await call("GET", at("c", "k"));
    expect([gone.status, gone.body.error.details]).toEqual([404, undefined]);
    expect((await call("GET", at("c", "k", base("hr_view")))).body.value).toBe(1);
  });

  it("is apart from another ontology's and gone with its own", async () => {
    await call("PUT", at("c", "k"), { value: 1 });
    await createOntology(app, "other");
    await call("POST", `${modelPrefix("other")}/lenses`, { key: "all", name: "All" });
    const other = at("c", "k", base("all", "other"));
    expect((await call("GET", other)).status).toBe(404);
    expect((await call("PUT", other, { value: 2 })).status).toBe(201);
    expect((await call("GET", at("c", "k"))).body.value).toBe(1);
    expect((await call("DELETE", "/api/ontologies/other")).status).toBe(204);
    await createOntology(app, "other");
    await call("POST", `${modelPrefix("other")}/lenses`, { key: "all", name: "All" });
    expect((await call("GET", base("all", "other"))).body).toMatchObject({ items: [], total: 0 });
  });

  it("keeps its data when an entity goes and leaves the design revision alone", async () => {
    const runtime = await getRuntimeStore(FIXTURE_ONTOLOGY_KEY);
    const design = await runtime.designRevision();
    const people = `${runtimePrefix(FIXTURE_ONTOLOGY_KEY, "test_lens")}/entities/person`;
    const person = (await call("POST", people, { name: "Ada" })).body;
    await call("PUT", at("my-app.mapping", person._id), { value: { remoteId: "x" } });
    expect((await call("DELETE", `${people}/${person._id}`)).status).toBe(204);
    expect((await call("GET", at("my-app.mapping", person._id))).status).toBe(200);
    expect(await runtime.designRevision()).toEqual(design);
  });
});

describe("no other surface", () => {
  const MARK = "zanzibarquokka";

  it("knows app data: search, OQL, schema, export, MCP", async () => {
    const lens = runtimePrefix(FIXTURE_ONTOLOGY_KEY, "test_lens");
    await call("POST", `${lens}/entities/person`, { name: "Ada" });
    expect((await call("POST", base(), [put(MARK, MARK, { [MARK]: MARK }), put("person", "name", MARK)])).status).toBe(204);

    const answers = [
      await call("GET", `${lens}/entities/person?q=${MARK}`),
      await call("POST", `${lens}/query`, { query: "MATCH (p:person) RETURN p" }),
      await call("GET", `${lens}/schema`),
      await call("GET", `${lens}/search-indices`),
      await call("GET", `${modelPrefix(FIXTURE_ONTOLOGY_KEY)}/export`),
    ];
    for (const { status, body } of answers) {
      expect(status, JSON.stringify(body)).toBe(200);
      expect(JSON.stringify(body)).not.toContain(MARK);
    }
    expect((await call("POST", `${lens}/query`, { query: "MATCH (a:app_data) RETURN a" })).status).toBe(422);
    const address = app.server.address() as { port: number };
    const root = `http://127.0.0.1:${address.port}/mcp/ontologies/${FIXTURE_ONTOLOGY_KEY}`;
    for (const mount of [`${root}/runtime/lenses/test_lens`, `${root}/model`]) {
      const client: Client = mcpClient("app-data-tests");
      await client.connect(new StreamableHTTPClientTransport(new URL(mount)));
      try {
        const { tools } = await client.listTools();
        expect(tools.length).toBeGreaterThan(0);
        expect(JSON.stringify(tools)).not.toMatch(/app[_ -]?data/i);
      } finally {
        await client.close();
      }
    }
  });

  it("changes it: an import leaves it as it is", async () => {
    const design = (await call("GET", `${modelPrefix(FIXTURE_ONTOLOGY_KEY)}/export`)).body;
    await createOntology(app, "target");
    await call("POST", `${modelPrefix("target")}/lenses`, { key: "all", name: "All" });
    const record = at("c", "k", base("all", "target"));
    expect((await call("PUT", record, { value: 1 })).status).toBe(201);
    const imported = await call("POST", `${modelPrefix("target")}/import`, design);
    expect(imported.status, JSON.stringify(imported.body)).toBe(201);
    expect((await call("GET", record)).body.value).toBe(1);
  });
});
