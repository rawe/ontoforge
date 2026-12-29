/**
 * The journal under parallel writers: direct calls and commits at random,
 * from many connections, while a reader follows the list. The reader sees
 * every number once and in order, none late, and its copy, kept from the
 * journal alone, ends equal to the stock.
 */

import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { closeStores, initStores } from "../../src/core/ports.js";
import { invalidateLoadedSchemaCache } from "../../src/runtime/schemaCache.js";
import { modelPrefix, runtimePrefix } from "./fixture.js";
import { buildProjectHierarchy, PROJECT_HIERARCHY_ONTOLOGY_KEY as O } from "./hierarchy.js";
import { JournalCopy, stock } from "./journalCopy.js";
import { wipeDatabase } from "./reset.js";

type Row = Record<string, any>;

const ALL = runtimePrefix(O, "all");
const WRITERS = 12;
const WRITES = 40;

let app: FastifyInstance;

beforeAll(async () => {
  await initStores();
  await wipeDatabase();
  invalidateLoadedSchemaCache();
  app = await createApp();
  await app.ready();
  await buildProjectHierarchy(app);
});

afterAll(async () => {
  await wipeDatabase();
  await app.close();
  await closeStores();
});

/** Repeatable random numbers (mulberry32). */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

it("a copy kept from the journal equals the stock after random writes from many connections", async () => {
  expect((await app.inject({ method: "PUT", url: `${modelPrefix(O)}/journal-settings`, payload: { enabled: true } })).statusCode).toBe(200);
  const copy = await JournalCopy.start(app, O, "all");
  const people: string[] = [];
  const tasks: string[] = [];
  const mentors: string[] = [];
  const done: Record<string, number> = {};

  const writer = async (seed: number): Promise<void> => {
    const next = random(seed);
    const pick = (list: string[]): string => list[Math.floor(next() * list.length)] ?? "00000000-0000-4000-8000-000000000000";
    /** Others delete what this one writes to, so a refusal is no failure; an error of the server is. */
    const send = async (method: string, path: string, payload?: Row): Promise<Row | null> => {
      const response = await app.inject({ method: method as "GET", url: `${ALL}${path}`, ...(payload === undefined ? {} : { payload }) });
      expect(response.statusCode, `${method} ${path}: ${response.body}`).toBeLessThan(500);
      done[response.statusCode] = (done[response.statusCode] ?? 0) + 1;
      return response.statusCode >= 300 ? null : response.body === "" ? {} : (response.json() as Row);
    };
    const entity = async (type: "person" | "task", props: Row): Promise<void> => {
      const created = await send("POST", `/entities/${type}`, props);
      if (created) (type === "person" ? people : tasks).push(created._id);
    };
    for (let i = 0; i < WRITES; i++) {
      const name = `${seed}-${i}`;
      const dice = next();
      if (dice < 0.2) await entity("person", { name });
      else if (dice < 0.35) await entity("task", { name, notes: `Notes ${name} `.repeat(20) });
      else if (dice < 0.5) await send("PATCH", `/entities/person/${pick(people)}`, { name: next() < 0.3 ? "same" : name });
      else if (dice < 0.6) await send("PATCH", `/entities/task/${pick(tasks)}`, { notes: next() < 0.5 ? null : name });
      else if (dice < 0.75) {
        const created = await send("POST", "/relations/mentors", { fromEntityId: pick(people), toEntityId: pick(people) });
        if (created) mentors.push(created._id);
      } else if (dice < 0.8) await send("DELETE", `/relations/mentors/${pick(mentors)}`);
      else if (dice < 0.88) await send("DELETE", `/entities/person/${pick(people)}`);
      else {
        const { id } = (await send("POST", "/changesets", { note: name }))!;
        const write = (body: Row) => send("POST", `/changesets/${id}/writes`, body);
        const person = await write({ operation: "create_entity", type: "person", properties: { name } });
        // Some commits are too large for the list to name their objects.
        for (let n = next() < 0.25 ? 110 : 2; n > 0; n--) {
          await write({ operation: "create_entity", type: "task", properties: { name: `${name}-${n}` } });
        }
        await write({ operation: "create_relation", type: "mentors", fromEntityId: person!.id, toEntityId: pick(people) });
        await write({ operation: "update_entity", type: "task", id: pick(tasks), properties: { name } });
        await write({ operation: "delete_entity", type: "person", id: pick(people) });
        if ((await send("POST", `/changesets/${id}/commit`)) !== null) people.push(person!.id);
      }
    }
  };

  let writing = true;
  const reader = (async (): Promise<void> => {
    while (writing) await copy.follow(7);
  })();
  await Promise.all(Array.from({ length: WRITERS }, (_, i) => writer(i + 1)));
  writing = false;
  await reader;
  await copy.follow();

  const stored = await stock(O);
  expect(copy.objects.size).toBe(stored.size);
  expect(copy.objects).toEqual(stored);
  // It was no quiet run: enough was written, by both ways, and some of it refused.
  expect(copy.entries.length).toBeGreaterThan(200);
  expect(copy.entries.map((entry) => entry.seq)).toEqual(copy.entries.map((_, i) => i + 1));
  expect(copy.entries.filter((entry) => entry.note !== null).length).toBeGreaterThan(5);
  expect(copy.entries.some((entry) => entry.objectCount > 100)).toBe(true);
  expect(done[404]).toBeGreaterThan(0);
}, 120_000);
