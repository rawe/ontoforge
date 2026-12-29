/**
 * The journal over REST: one entry for each way to write, told by a copy
 * of the data kept from the journal alone; what leaves no entry; reading by
 * pages, by object and through a scoped lens; the settings; and what the
 * journal does not know.
 */

import { randomUUID } from "node:crypto";

import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { runQuery } from "../../src/adapters/postgres/errors.js";
import { createApp } from "../../src/app.js";
import { closeStores, getRuntimeStore, initStores } from "../../src/core/ports.js";
import { invalidateLoadedSchemaCache } from "../../src/runtime/schemaCache.js";
import { buildFixture, createOntology, FIXTURE_ONTOLOGY_KEY, modelPrefix, runtimePrefix, type FixtureIds } from "./fixture.js";
import { buildProjectHierarchy, PROJECT_HIERARCHY_ONTOLOGY_KEY, type ProjectHierarchyIds } from "./hierarchy.js";
import { JournalCopy, stock } from "./journalCopy.js";
import { wipeDatabase } from "./reset.js";

type Row = Record<string, any>;

let app: FastifyInstance;

beforeAll(async () => {
  await initStores();
  await wipeDatabase();
  app = await createApp();
  await app.ready();
});

afterAll(async () => {
  await wipeDatabase();
  await app.close();
  await closeStores();
});

async function call(method: string, url: string, payload?: unknown): Promise<{ status: number; body: Row }> {
  const response = await app.inject({
    method: method as "GET",
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  return { status: response.statusCode, body: response.body === "" ? {} : (response.json() as Row) };
}

/** A call that must succeed, and its body. */
async function ok(method: string, url: string, payload?: unknown): Promise<Row> {
  const { status, body } = await call(method, url, payload);
  expect(status, `${method} ${url}: ${JSON.stringify(body)}`).toBeLessThan(300);
  return body;
}

const settingsOf = (ontology: string) => `${modelPrefix(ontology)}/journal-settings`;
const setJournal = (ontology: string, change: Row) => ok("PUT", settingsOf(ontology), change);

/** Start a changeset, stage `writes` and answer its id. */
async function stagedChangeset(lens: string, writes: Row[], note?: string): Promise<string> {
  const { id } = await ok("POST", `${lens}/changesets`, note === undefined ? undefined : { note });
  for (const write of writes) await ok("POST", `${lens}/changesets/${id}/writes`, write);
  return id as string;
}

/** How many statements of this database wait for a lock. */
async function waitingForLocks(): Promise<number> {
  const { rows } = await runQuery(
    `SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()`,
  );
  return rows[0]!["n"] as number;
}

describe("every way to write", () => {
  const O = PROJECT_HIERARCHY_ONTOLOGY_KEY;
  const ALL = runtimePrefix(O, "all");
  let h: ProjectHierarchyIds;
  let copy: JournalCopy;

  beforeEach(async () => {
    await wipeDatabase();
    invalidateLoadedSchemaCache();
    h = await buildProjectHierarchy(app);
    await setJournal(O, { enabled: true });
    copy = await JournalCopy.start(app, O, "all");
  });

  /** The one entry since the last look, after which the copy is the stock. */
  async function oneEntry(note: string | null = null): Promise<string[]> {
    const entries = await copy.follow();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ seq: copy.after, note });
    expect(copy.objects).toEqual(await stock(O));
    return (entries[0]!.objects as Row[]).map(({ action, type, id }) => `${action} ${type} ${id}`).sort();
  }

  it("the seven direct calls: one entry each, with everything they change", async () => {
    const { P1, T1, T1a, Ben, Kim, Ana } = h.entities;
    const task = await ok("POST", `${ALL}/entities/task`, {
      name: "New",
      notes: "ä€𝄞 ".repeat(1000),
      parentRelation: { type: "has_task", parentId: P1, properties: { phase: "plan" } },
    });
    const parent = (await ok("GET", `${ALL}/relations/has_task?toEntityId=${task._id}`)).items[0]._id;
    expect(await oneEntry()).toEqual([`create has_task ${parent}`, `create task ${task._id}`]);

    await ok("PATCH", `${ALL}/entities/task/${task._id}`, { name: "Newer", notes: null });
    expect(await oneEntry()).toEqual([`update task ${task._id}`]);
    expect(copy.entries.at(-1)!.objects[0].properties).toEqual(["name", "notes"]);

    await ok("PATCH", `${ALL}/entities/task/${T1}/documents/notes`, {
      op: "str_replace", oldString: "Notes", newString: "Remarks",
    });
    expect(await oneEntry()).toEqual([`update task ${T1}`]);
    const values = await ok("GET", `${ALL}/journal/${copy.after}/objects/${T1}`);
    expect(values.object.values).toEqual([{ property: "notes", before: "Notes of T1", after: "Remarks of T1" }]);

    const mentors = await ok("POST", `${ALL}/relations/mentors`, { fromEntityId: Ben, toEntityId: Ana });
    expect(await oneEntry()).toEqual([`create mentors ${mentors._id}`]);

    await ok("PATCH", `${ALL}/relations/has_task/${parent}`, { phase: "test" });
    expect(await oneEntry()).toEqual([`update has_task ${parent}`]);

    await ok("DELETE", `${ALL}/relations/mentors/${mentors._id}`);
    expect(await oneEntry()).toEqual([`delete mentors ${mentors._id}`]);

    // A deleted entity takes its relations along, at either end.
    await ok("DELETE", `${ALL}/entities/person/${Ben}`);
    expect(await oneEntry()).toEqual([
      `delete assigned_to ${h.relations["T1 assigned_to Ben"]}`,
      `delete manages ${h.relations["Lea manages Ben"]}`,
      `delete mentors ${h.relations["Ben mentors Kim"]}`,
      `delete person ${Ben}`,
    ]);
    expect([T1a, Kim].every((id) => copy.objects.has(id))).toBe(true);
    expect(copy.after).toBe(7);
  });

  it("the six phases of a commit, alone and together, each commit one entry with its note", async () => {
    const { P1, P2, T1a1, T2, T4, T5, T6, Kim, Ana, Ben } = h.entities;
    const phases: Record<string, Row[]> = {
      deleteRelations: [{ operation: "delete_relation", type: "mentors", id: h.relations["Ben mentors Kim"] }],
      deleteEntities: [{ operation: "delete_entity", type: "task", id: T1a1 }],
      createEntities: [{ operation: "create_entity", type: "person", properties: { name: "Zoe" } }],
      updateEntities: [{ operation: "update_entity", type: "task", id: T5, properties: { name: "T5b", notes: "Other" } }],
      createRelations: [{ operation: "create_relation", type: "assigned_to", fromEntityId: T2, toEntityId: Kim }],
      updateRelations: [
        { operation: "update_relation", type: "has_task", id: h.relations["P1 has_task T2"], properties: { phase: "test" } },
      ],
    };
    const count: Record<string, number> = { deleteEntities: 2 };
    for (const [phase, writes] of Object.entries(phases)) {
      const id = await stagedChangeset(ALL, writes, phase);
      await ok("POST", `${ALL}/changesets/${id}/commit`);
      expect(await oneEntry(phase), phase).toHaveLength(count[phase] ?? 1);
    }

    const id = await stagedChangeset(
      ALL,
      [
        {
          operation: "create_entity", type: "task", properties: { name: "T9" },
          parentRelation: { type: "has_task", parentId: P1, properties: { phase: "plan" } },
        },
        { operation: "update_entity", type: "project", id: P2, properties: { name: "P2 b" } },
        // Both ends of T6's assignment go: the relation is named once.
        { operation: "delete_entity", type: "task", id: T6 },
        { operation: "delete_entity", type: "person", id: Ana },
        { operation: "delete_entity", type: "task", id: T4 },
        { operation: "create_relation", type: "mentors", fromEntityId: Kim, toEntityId: Ben },
        {
          operation: "update_relation", type: "has_task", id: h.relations["P1 has_task T2"], properties: { phase: "done" },
        },
      ],
      "All of it",
    );
    await ok("POST", `${ALL}/changesets/${id}/commit`);
    const objects = await oneEntry("All of it");
    expect(objects.filter((object) => object.endsWith(h.relations["T6 assigned_to Ana"]!))).toEqual([
      `delete assigned_to ${h.relations["T6 assigned_to Ana"]}`,
    ]);
    // Created and updated 5; deleted 3 entities with 5 relations.
    expect(objects).toHaveLength(13);
  });

  it("the note arrives unchanged at all three levels: the one at the commit, or null", async () => {
    const note = "  Frist – „kürzer“ \n\t👩‍👩‍👧 \\ ' \" % $1  ";
    const update = (name: string) => [{ operation: "update_entity", type: "project", id: h.entities.P1, properties: { name } }];
    const id = await stagedChangeset(ALL, update("a"), "Something else");
    await ok("POST", `${ALL}/changesets/${id}/submit`, { note });
    await ok("POST", `${ALL}/changesets/${id}/commit`);
    await ok("POST", `${ALL}/changesets/${await stagedChangeset(ALL, update("b"))}/commit`);
    for (const [seq, expected] of [[1, note], [2, null]] as const) {
      const listed = (await ok("GET", `${ALL}/journal?after=${seq - 1}&limit=1`)).entries[0];
      const entry = await ok("GET", `${ALL}/journal/${seq}`);
      const object = await ok("GET", `${ALL}/journal/${seq}/objects/${h.entities.P1}`);
      expect([listed.note, entry.note, object.note]).toEqual([expected, expected, expected]);
      expect([listed.at, entry.at, object.at]).toEqual([listed.at, listed.at, listed.at]);
    }
  });

  it("what changes nothing or does not happen leaves no entry and takes no number", async () => {
    const { P1, T1, T2, Kim, Ben, Ana } = h.entities;
    const head = async (): Promise<number> => (await ok("GET", `${ALL}/journal`)).head;

    // The same values again.
    await ok("PATCH", `${ALL}/entities/task/${T1}`, { name: "T1", notes: "Notes of T1" });
    await ok("PATCH", `${ALL}/relations/has_task/${h.relations["P1 has_task T1"]}`, { phase: "build" });
    const same = await stagedChangeset(ALL, [
      { operation: "update_entity", type: "task", id: T1, properties: { name: "T1" } },
      { operation: "create_entity", type: "person", properties: { name: "Never" } },
    ]);
    // A check, a discarded and a rejected commit, refused direct calls.
    await ok("POST", `${ALL}/changesets/${same}/check`);
    await ok("DELETE", `${ALL}/changesets/${same}`);
    const rejected = await stagedChangeset(ALL, [
      { operation: "update_entity", type: "person", id: Ana, properties: { name: "Staged" } },
      { operation: "create_relation", type: "assigned_to", fromEntityId: T2, toEntityId: Kim },
    ]);
    await setJournal(O, { enabled: false });
    await ok("PATCH", `${ALL}/entities/person/${Ana}`, { name: "Meanwhile" });
    await setJournal(O, { enabled: true });
    copy = await JournalCopy.start(app, O, "all");
    expect((await call("POST", `${ALL}/changesets/${rejected}/commit`)).status).toBeGreaterThanOrEqual(400);
    expect((await call("DELETE", `${ALL}/entities/project/${P1}`)).status).toBeGreaterThanOrEqual(400);
    expect((await call("POST", `${ALL}/relations/has_task`, { fromEntityId: P1, toEntityId: T2 })).status).toBe(422);
    const empty = await stagedChangeset(ALL, []);
    await ok("POST", `${ALL}/changesets/${empty}/commit`);
    expect(await head()).toBe(0);
    expect(copy.objects).toEqual(await stock(O));

    // One object changed beside one that is not: only the first is named.
    const mixed = await stagedChangeset(ALL, [
      { operation: "update_entity", type: "person", id: Kim, properties: { name: "Kim" } },
      { operation: "update_entity", type: "person", id: Ben, properties: { name: "Ben b" } },
    ]);
    await ok("POST", `${ALL}/changesets/${mixed}/commit`);
    expect(await oneEntry()).toEqual([`update person ${Ben}`]);
    expect(await head()).toBe(1);
  });

  it("a taken identity: the commit is refused after its writes; and it holds nothing a direct write of that identity waits for", async () => {
    const types = (await ok("GET", `${modelPrefix(O)}/entity-types`)) as unknown as Row[];
    const person = types.find((type) => type.key === "person")!;
    await ok("PUT", `${modelPrefix(O)}/entity-types/${person.entityTypeId}?cascade=true`, { identityProperties: ["name"] });
    copy = await JournalCopy.start(app, O, "all");
    const commit = async (name: string) => {
      const id = await stagedChangeset(ALL, [
        { operation: "update_entity", type: "task", id: h.entities.T1, properties: { notes: name } },
        { operation: "create_entity", type: "person", properties: { name } },
      ]);
      return () => call("POST", `${ALL}/changesets/${id}/commit`);
    };

    expect((await (await commit("Ben"))()).status).toBe(422);
    expect(await copy.follow()).toEqual([]);

    // A direct write, held between its row and its entry until the commit waits for it.
    const committed = await commit("Same");
    const store = await getRuntimeStore(O);
    const inserted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const direct = store.transaction(await store.designRevision(), async (tx) => {
      await tx.createEntities([
        { entityTypeKey: "person", entityId: randomUUID(), properties: { name: "Same" }, identity: "Same", search: null, propertyDefs: {} },
      ]);
      inserted.resolve();
      await release.promise;
      await tx.journal().finish(null);
    });
    await inserted.promise;
    const running = committed();
    await vi.waitFor(async () => expect(await waitingForLocks()).toBe(1), { timeout: 4000, interval: 20 });
    release.resolve();
    await direct;
    const { status, body } = await running;
    expect([409, 422], JSON.stringify(body)).toContain(status);
    expect(await copy.follow()).toHaveLength(1);
    expect(copy.objects).toEqual(await stock(O));
  });

  it("reads the same below a ruleset, which limits writes only", async () => {
    await ok("PUT", `/api/ontologies/${O}/runtime/rulesets/agent`, {
      anchor: { type: "project", id: h.entities.P1 }, writeAccess: "propose",
    });
    await ok("PATCH", `${ALL}/entities/person/${h.entities.Kim}`, { name: "Kim b" });
    for (const path of ["", "?after=0", "/1", `/1/objects/${h.entities.Kim}`]) {
      const plain = await ok("GET", `${ALL}/journal${path}`);
      expect(await ok("GET", `${ALL}/rulesets/agent/journal${path}`)).toEqual(plain);
    }
    expect((await call("GET", `${ALL}/rulesets/none/journal`)).status).toBe(404);
  });
});

describe("reading", () => {
  const O = FIXTURE_ONTOLOGY_KEY;
  const ALL = runtimePrefix(O, "test_lens");
  const HR = runtimePrefix(O, "hr_view");
  let ids: FixtureIds;

  beforeEach(async () => {
    await wipeDatabase();
    invalidateLoadedSchemaCache();
    ids = await buildFixture(app);
    await setJournal(O, { enabled: true });
  });

  const person = async (props: Row): Promise<string> => (await ok("POST", `${ALL}/entities/person`, props))._id;
  const company = async (props: Row): Promise<string> => (await ok("POST", `${ALL}/entities/company`, props))._id;
  const seqs = (body: Row): number[] => body.entries.map((entry: Row) => entry.seq);
  /** `count` people in one commit, and their ids. */
  async function importPeople(count: number, more: Row[] = []): Promise<string[]> {
    const { id } = await ok("POST", `${ALL}/changesets`);
    const people: string[] = [];
    for (let i = 0; i < count; i++) {
      const write = { operation: "create_entity", type: "person", properties: { name: `Person ${i}` } };
      people.push((await ok("POST", `${ALL}/changesets/${id}/writes`, write)).id);
    }
    for (const write of more) await ok("POST", `${ALL}/changesets/${id}/writes`, write);
    await ok("POST", `${ALL}/changesets/${id}/commit`);
    return people;
  }

  it("an empty journal: head 0, oldest 1", async () => {
    const design = await (await getRuntimeStore(O)).designRevision();
    expect(await ok("GET", `${ALL}/journal`)).toEqual({ head: 0, oldest: 1, design, entries: [] });
    expect((await ok("GET", `${ALL}/journal?after=0`)).entries).toEqual([]);
    expect((await ok("GET", `${ALL}/journal?before=5`)).entries).toEqual([]);
  });

  it("values are those the entity itself answers, of every data type", async () => {
    const values = { name: "Ada", age: 36, email: "ada@example.org", active: false, hired_at: "2024-05-01T08:30:00+02:00" };
    const id = await person(values);
    const stored = await ok("GET", `${ALL}/entities/person/${id}`);
    const { object } = await ok("GET", `${ALL}/journal/1/objects/${id}`);
    expect(object).toMatchObject({ kind: "entity", id, type: "person", action: "create" });
    expect(object.values).toEqual(
      ["active", "age", "email", "hired_at", "name"].map((property) => ({ property, before: null, after: stored[property] })),
    );
    // A property set for the first time, one removed.
    await ok("PATCH", `${ALL}/entities/person/${id}`, { email: null, age: 37 });
    expect((await ok("GET", `${ALL}/journal/2/objects/${id}`)).object.values).toEqual([
      { property: "age", before: 36, after: 37 },
      { property: "email", before: "ada@example.org", after: null },
    ]);
  });

  it("pages forward from after and backward from before, over every entry once", async () => {
    for (let i = 0; i < 7; i++) await person({ name: `P${i}` });
    expect(seqs(await ok("GET", `${ALL}/journal`))).toEqual([7, 6, 5, 4, 3, 2, 1]);
    expect(seqs(await ok("GET", `${ALL}/journal?limit=3`))).toEqual([7, 6, 5]);
    expect(seqs(await ok("GET", `${ALL}/journal?limit=3&before=5`))).toEqual([4, 3, 2]);
    expect(seqs(await ok("GET", `${ALL}/journal?limit=3&before=2`))).toEqual([1]);
    expect(seqs(await ok("GET", `${ALL}/journal?limit=3&after=0`))).toEqual([1, 2, 3]);
    expect(seqs(await ok("GET", `${ALL}/journal?limit=3&after=5`))).toEqual([6, 7]);
    expect(seqs(await ok("GET", `${ALL}/journal?after=7`))).toEqual([]);
    const never = await call("GET", `${ALL}/journal?after=8`);
    expect([never.status, never.body.error.code]).toEqual([422, "VALIDATION_ERROR"]);
    expect(never.body.error.details.fields.after).toContain("7");
  });

  it("lists up to 100 objects whole and none of 101; the entry pages over each once", async () => {
    await importPeople(100);
    const people = await importPeople(101);
    const [second, first] = (await ok("GET", `${ALL}/journal`)).entries;
    expect([first.objectCount, first.objects.length]).toEqual([100, 100]);
    expect([second.objectCount, second.objects]).toEqual([101, null]);
    const paged: string[] = [];
    for (const [offset, length] of [[0, 40], [40, 40], [80, 21], [120, 0]] as const) {
      const page = await ok("GET", `${ALL}/journal/2?limit=40&offset=${offset}`);
      expect(page).toMatchObject({ seq: 2, objectCount: 101, limit: 40, offset });
      expect(page.objects).toHaveLength(length);
      paged.push(...page.objects.map((object: Row) => object.id));
    }
    expect(paged).toEqual([...people].sort());
    expect((await ok("GET", `${ALL}/journal/2`)).objects).toHaveLength(100);
    // One of them, out of the entry that is too large to be listed.
    const one = await ok("GET", `${ALL}/journal?objectId=${people[50]}`);
    expect(one.entries).toMatchObject([{ seq: 2, objectCount: 1, objects: [{ id: people[50] }] }]);
  });

  it("the history of a deleted entity: itself and its 500 relations, and nothing else", async () => {
    const hub = await company({ name: "Hub" });
    const other = await company({ name: "Other" });
    const id = (await ok("POST", `${ALL}/changesets`)).id;
    for (let i = 0; i < 500; i++) {
      const { id: from } = await ok("POST", `${ALL}/changesets/${id}/writes`, {
        operation: "create_entity", type: "person", properties: { name: `Person ${i}` },
      });
      for (const to of i === 0 ? [hub, other] : [hub]) {
        await ok("POST", `${ALL}/changesets/${id}/writes`, {
          operation: "create_relation", type: "works_for", fromEntityId: from, toEntityId: to,
        });
      }
    }
    await ok("POST", `${ALL}/changesets/${id}/commit`);
    await ok("DELETE", `${ALL}/entities/company/${hub}`);
    const history = await ok("GET", `${ALL}/journal?objectId=${hub}`);
    expect(history.entries.map((entry: Row) => [entry.seq, entry.objectCount])).toEqual([[4, 501], [3, 500], [1, 1]]);
    const objects: Row[] = [];
    for (const offset of [0, 200, 400]) {
      objects.push(...(await ok("GET", `${ALL}/journal/4?objectId=${hub}&limit=200&offset=${offset}`)).objects);
    }
    expect(new Set(objects.map((object) => object.id)).size).toBe(501);
    expect(objects[0]).toEqual({ kind: "entity", id: hub, type: "company", action: "delete" });
    expect(objects.slice(1).every((object) => object.toEntityId === hub && object.action === "delete")).toBe(true);
    expect((await ok("GET", `${ALL}/journal/3?objectId=${hub}`)).objectCount).toBe(500);
    expect(await ok("GET", `${ALL}/journal/2?objectId=${hub}`)).toMatchObject({ seq: 2, objectCount: 0, objects: [] });
    for (const unknown of [ids.personId, "no-id", ""]) {
      expect((await ok("GET", `${ALL}/journal?objectId=${unknown}`)).entries).toEqual([]);
    }
  }, 30_000);

  it("a scoped lens shows its types and properties, counts nothing else and does not tell what it hides", async () => {
    const ada = await person({ name: "Ada", age: 1 }); // 1
    const bob = await person({ name: "Bob" }); // 2
    await ok("PATCH", `${ALL}/entities/person/${ada}`, { age: 2 }); // 3: hidden property only
    await ok("PATCH", `${ALL}/entities/person/${ada}`, { age: 3, email: "a@example.org" }); // 4
    const manages = (await ok("POST", `${ALL}/relations/manages`, { fromEntityId: ada, toEntityId: bob }))._id; // 5: hidden type
    await ok("DELETE", `${ALL}/entities/person/${ada}`); // 6: with the hidden relation

    const list = await ok("GET", `${HR}/journal?after=0`);
    expect([list.head, list.oldest, seqs(list)]).toEqual([6, 1, [1, 2, 4, 6]]);
    expect(list.entries.map((entry: Row) => entry.objectCount)).toEqual([1, 1, 1, 1]);
    expect(list.entries[2].objects).toEqual([
      { kind: "entity", id: ada, type: "person", action: "update", properties: ["email"] },
    ]);
    expect(seqs(await ok("GET", `${HR}/journal?after=2&limit=1`))).toEqual([4]);
    expect(seqs(await ok("GET", `${HR}/journal?before=4&limit=1`))).toEqual([2]);
    expect(await ok("GET", `${HR}/journal/6`)).toMatchObject({ objectCount: 1, objects: [{ id: ada, action: "delete" }] });
    const values = [
      await ok("GET", `${HR}/journal/1/objects/${ada}`),
      await ok("GET", `${HR}/journal/4/objects/${ada}`),
      await ok("GET", `${HR}/journal/6/objects/${ada}`),
    ];
    expect(values.map(({ object }) => object.values.map((value: Row) => value.property))).toEqual([
      ["name"], ["email"], ["email", "name"],
    ]);
    const told = JSON.stringify([list, values, await ok("GET", `${HR}/journal?objectId=${ada}`)]);
    for (const hidden of ["age", "active", "manages", manages]) expect(told).not.toContain(hidden);

    // Hidden, or never there: the same answer but for what was asked.
    const answer = async (path: string, ...asked: string[]) => {
      const { status, body } = await call("GET", `${HR}/journal/${path}`);
      return [status, asked.reduce((text, word) => text.replace(word, "…"), JSON.stringify(body))];
    };
    expect(await answer("3", "3")).toEqual(await answer("99", "99"));
    expect(await answer("5", "5")).toEqual(await answer("99", "99"));
    expect((await answer("5", "5"))[0]).toBe(404);
    const never = await answer(`6/objects/${bob}`, bob, "6");
    expect(never[0]).toBe(404);
    expect(await answer(`6/objects/${manages}`, manages, "6")).toEqual(never);
    expect(await answer(`3/objects/${ada}`, ada, "3")).toEqual(never);
    expect(await answer(`99/objects/${ada}`, ada, "99")).toEqual(never);
    expect((await ok("GET", `${HR}/journal/6?objectId=${manages}`)).objectCount).toBe(0);
    expect((await ok("GET", `${HR}/journal?objectId=${manages}`)).entries).toEqual([]);
  });

  it("follows the lens and the schema as they are: a deleted type is gone, and the design says that something changed", async () => {
    const ada = await person({ name: "Ada", email: "a@example.org" });
    const hub = await company({ name: "Hub" });
    await ok("POST", `${ALL}/relations/works_for`, { fromEntityId: ada, toEntityId: hub });
    const before = await ok("GET", `${ALL}/journal`);
    expect(seqs(before)).toEqual([3, 2, 1]);
    await ok("DELETE", `${modelPrefix(O)}/relation-types/${ids.worksForId}?cascade=true`);
    const after = await ok("GET", `${ALL}/journal`);
    expect(seqs(after)).toEqual([2, 1]);
    expect(after.head).toBe(3);
    expect(after.design.ontologyId).toBe(before.design.ontologyId);
    expect(after.design.revision).toBeGreaterThan(before.design.revision);
    expect((await call("GET", `${ALL}/journal/3`)).status).toBe(404);
    const patched = await ok("PATCH", `${ALL}/entities/person/${ada}`, { name: "Ada b" });
    expect(patched.name).toBe("Ada b");
    expect((await ok("GET", `${ALL}/journal`)).head).toBe(4);
  });

  it("knows no schema change, no app data and no import, and is in no export", async () => {
    await person({ name: "Ada" });
    await ok("POST", `${modelPrefix(O)}/entity-types/${ids.companyId}/properties`, {
      key: "city", displayName: "City", dataType: "string",
    });
    await ok("PUT", `${modelPrefix(O)}/entity-types/${ids.personId}`, { identityProperties: ["name"] });
    await ok("PUT", `${ALL}/app-data/c/k`, { value: 1 });
    expect((await ok("GET", `${ALL}/journal`)).head).toBe(1);

    await setJournal(O, { retentionDays: 30 });
    const design = await ok("GET", `${modelPrefix(O)}/export`);
    expect(JSON.stringify(design)).not.toMatch(/journal|retention/i);
    await createOntology(app, "target");
    await setJournal("target", { enabled: true, retentionDays: 5 });
    await ok("POST", `${modelPrefix("target")}/import`, design);
    expect(await ok("GET", settingsOf("target"))).toEqual({ enabled: true, retentionDays: 5 });
    const target = runtimePrefix("target", "test_lens");
    expect((await ok("GET", `${target}/journal`)).head).toBe(0);
    // Each ontology counts for itself.
    await ok("POST", `${target}/entities/person`, { name: "Bob" });
    expect((await ok("GET", `${target}/journal`)).head).toBe(1);
    expect((await ok("GET", `${ALL}/journal`)).head).toBe(1);
  });
});

describe("the settings", () => {
  const O = FIXTURE_ONTOLOGY_KEY;
  const ALL = runtimePrefix(O, "test_lens");

  beforeEach(async () => {
    await wipeDatabase();
    invalidateLoadedSchemaCache();
    await buildFixture(app);
  });

  it("start off without retention; an absent field stays; the design revision stays", async () => {
    const runtime = await getRuntimeStore(O);
    const design = await runtime.designRevision();
    expect(await ok("GET", settingsOf(O))).toEqual({ enabled: false, retentionDays: null });
    expect(await setJournal(O, { retentionDays: 90 })).toEqual({ enabled: false, retentionDays: 90 });
    expect(await setJournal(O, { enabled: true })).toEqual({ enabled: true, retentionDays: 90 });
    expect(await setJournal(O, {})).toEqual({ enabled: true, retentionDays: 90 });
    expect(await setJournal(O, { retentionDays: null })).toEqual({ enabled: true, retentionDays: null });
    expect(await ok("GET", settingsOf(O))).toEqual({ enabled: true, retentionDays: null });
    for (const wrong of [{ retentionDays: 0 }, { retentionDays: 1.5 }, { retentionDays: "7" }, { enabled: null }, { on: true }]) {
      expect((await call("PUT", settingsOf(O), wrong)).status, JSON.stringify(wrong)).toBe(422);
    }
    expect((await call("GET", settingsOf("missing"))).status).toBe(404);
    expect(await runtime.designRevision()).toEqual(design);
  });

  it("off: every read says so; switching off deletes all entries, on again starts at 1", async () => {
    const off = async (): Promise<void> => {
      for (const path of ["", "?after=99", "/1", `/1/objects/x`]) {
        const { status, body } = await call("GET", `${ALL}/journal${path}`);
        expect([status, body.error.code, body.error.details]).toEqual([409, "RESOURCE_CONFLICT", { code: "JOURNAL_OFF" }]);
      }
    };
    await off();
    await setJournal(O, { enabled: true, retentionDays: 90 });
    const create = (name: string) => ok("POST", `${ALL}/entities/person`, { name });
    await create("one");
    await create("two");
    // On again while it is on: nothing happens.
    await setJournal(O, { enabled: true });
    expect((await ok("GET", `${ALL}/journal`)).head).toBe(2);

    expect(await setJournal(O, { enabled: false })).toEqual({ enabled: false, retentionDays: 90 });
    await off();
    await create("unseen");
    await setJournal(O, { enabled: true });
    expect(await ok("GET", `${ALL}/journal`)).toMatchObject({ head: 0, oldest: 1, entries: [] });
    const { _id: id } = await create("three");
    expect(await ok("GET", `${ALL}/journal`)).toMatchObject({
      head: 1, oldest: 1, entries: [{ seq: 1, objects: [{ id, action: "create" }] }],
    });
  });
});
