/**
 * A reader of the journal as an application would write it: it follows the
 * list with `after`, reads an entry's objects page by page where the list
 * has none, takes the values of each object, and keeps a copy of the
 * instance data from nothing else. Every value it is told must fit the
 * copy it has.
 */

import type { FastifyInstance } from "fastify";
import { expect } from "vitest";

import { runQuery } from "../../src/adapters/postgres/errors.js";
import { runtimePrefix } from "./fixture.js";

type Row = Record<string, any>;

/** An entity or relation: its type, its ends and its properties with a value. */
export type Copied = { kind: string; type: string; ends: (string | null)[]; props: Row };

/** The stored entities and relations of an ontology, by id. */
export async function stock(ontologyKey: string): Promise<Map<string, Copied>> {
  const { rows } = await runQuery(
    `SELECT 'entity' AS kind, id, type_key, NULL::uuid AS from_id, NULL::uuid AS to_id, props FROM entity
     UNION ALL SELECT 'relation', id, type_key, from_id, to_id, props FROM relation`,
    [],
    `ont_${ontologyKey}`,
  );
  return new Map(
    rows.map((row) => [
      row.id as string,
      {
        kind: row.kind as string,
        type: row.type_key as string,
        ends: [row.from_id as string | null, row.to_id as string | null],
        // What starts with `_` is the server's own and no property.
        props: Object.fromEntries(Object.entries(row.props as Row).filter(([key]) => !key.startsWith("_"))),
      },
    ]),
  );
}

export class JournalCopy {
  /** The entries read, with every object they name. */
  readonly entries: Row[] = [];

  private constructor(
    private readonly app: FastifyInstance,
    private readonly journal: string,
    public after: number,
    readonly objects: Map<string, Copied>,
  ) {}

  /** Starts with the number to go on from and then the stock, in that order. */
  static async start(app: FastifyInstance, ontologyKey: string, lensKey: string): Promise<JournalCopy> {
    const journal = `${runtimePrefix(ontologyKey, lensKey)}/journal`;
    const first = await app.inject({ method: "GET", url: `${journal}?limit=1` });
    expect(first.statusCode, first.body).toBe(200);
    return new JournalCopy(app, journal, (first.json() as Row).head as number, await stock(ontologyKey));
  }

  private async get(path: string): Promise<Row> {
    const response = await this.app.inject({ method: "GET", url: `${this.journal}${path}` });
    expect(response.statusCode, `${path}: ${response.body}`).toBe(200);
    return response.json() as Row;
  }

  /** Every object of an entry, page by page. */
  async objectsOf(seq: number, limit = 1000): Promise<Row[]> {
    const objects: Row[] = [];
    for (;;) {
      const page = await this.get(`/${seq}?limit=${limit}&offset=${objects.length}`);
      objects.push(...(page.objects as Row[]));
      if (objects.length >= page.objectCount || page.objects.length === 0) return objects;
    }
  }

  /** Read on until a page is not full, and answer the entries new since. */
  async follow(limit = 100): Promise<Row[]> {
    const from = this.entries.length;
    for (;;) {
      const page = await this.get(`?after=${this.after}&limit=${limit}`);
      for (const entry of page.entries as Row[]) {
        // Read through a lens that shows everything, no number is missing.
        expect(entry.seq).toBe(this.after + 1);
        this.after = entry.seq;
        const objects = (entry.objects as Row[] | null) ?? (await this.objectsOf(entry.seq));
        expect(objects.length).toBe(entry.objectCount);
        expect(new Set(objects.map((object) => object.id)).size).toBe(objects.length);
        for (const object of objects) await this.apply(entry.seq, object);
        this.entries.push({ ...entry, objects });
      }
      if (page.entries.length < limit) {
        expect(page.head).toBeGreaterThanOrEqual(this.after);
        this.after = page.head;
        return this.entries.slice(from);
      }
    }
  }

  private async apply(seq: number, listed: Row): Promise<void> {
    const { object } = await this.get(`/${seq}/objects/${listed.id}`);
    const { values, ...rest } = object as Row;
    const { properties, ...same } = listed;
    expect(rest).toEqual(same);
    const have = this.objects.get(listed.id);
    const before: Row = {};
    const after: Row = {};
    for (const value of values as Row[]) {
      expect(value.before).not.toEqual(value.after);
      if (value.before !== null) before[value.property] = value.before;
      if (value.after !== null) after[value.property] = value.after;
    }
    if (listed.action === "create") {
      expect(have, `${listed.id} is new in ${seq}`).toBeUndefined();
      expect(before).toEqual({});
      this.objects.set(listed.id, {
        kind: listed.kind,
        type: listed.type,
        ends: [listed.fromEntityId ?? null, listed.toEntityId ?? null],
        props: after,
      });
      return;
    }
    expect(have, `${listed.id} is known in ${seq}`).toMatchObject({ kind: listed.kind, type: listed.type });
    if (listed.kind === "relation") expect(have!.ends).toEqual([listed.fromEntityId, listed.toEntityId]);
    if (listed.action === "delete") {
      expect(after).toEqual({});
      expect(have!.props).toEqual(before);
      this.objects.delete(listed.id);
      return;
    }
    const changed = (values as Row[]).map((value) => value.property as string);
    expect(changed).toEqual(properties);
    expect(changed).toEqual([...changed].sort());
    const props = { ...have!.props };
    for (const key of changed) {
      expect(props[key] ?? null, `${key} of ${listed.id} before ${seq}`).toEqual(before[key] ?? null);
      delete props[key];
      if (key in after) props[key] = after[key];
    }
    this.objects.set(listed.id, { ...have!, props });
  }
}
