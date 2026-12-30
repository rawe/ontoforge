/**
 * The journal: a numbered list of what each transaction changed in an
 * ontology's instance data, read through a lens
 * (`docs/capabilities/journal.md`). Three levels: the entries, one entry
 * with its objects, one object with its values.
 *
 * What the lens shows is decided here and applied by the store, before any
 * limit or count: the lens's types and properties go with every read. A
 * read's snapshot must be of the design the lens was loaded with; a design
 * changed in between reads again.
 */

import { z } from "zod";

import { sameDesign } from "../core/designRevision.js";
import { ConflictError, DesignChangedError, NotFoundError, ValidationError } from "../core/exceptions.js";
import type {
  DesignRevision,
  JournalEntryObjects,
  JournalEntryRecord,
  JournalObjectRecord,
  JournalScope,
  JournalSettings,
  JournalStore,
  ModelingStore,
  RuntimeStore,
} from "../core/ports.js";
import { retryOnDesignChange } from "./designWrite.js";
import { loadSchema, type SchemaCacheValue } from "./schemaCache.js";

/** An entry with more objects than this is listed without them. */
export const MAX_LISTED_OBJECTS = 100;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 1000;

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/** A number of a query or path, written in digits. Coercion alone would read
 * a blank value as 0 and take other notations. */
const whole = (minimum: number, maximum = Number.MAX_SAFE_INTEGER) =>
  z
    .any()
    .refine((value) => typeof value === "string" && /^\d+$/.test(value), { error: "Must be a whole number", abort: true })
    .pipe(z.coerce.number().int().min(minimum).max(maximum));
const sequenceNumber = (description: string) => whole(0).meta({ type: "integer", minimum: 0, description });

const limit = (what: string) =>
  whole(1, MAX_LIMIT)
    .default(DEFAULT_LIMIT)
    .meta({ type: "integer", minimum: 1, maximum: MAX_LIMIT, description: `${what} per page` });
const ObjectId = z
  .string()
  .optional()
  .describe("Only objects that are this entity or relation, or a relation with this entity at either end. Once at most");

export const JournalQuery = z
  .object({
    after: sequenceNumber(
      "Entries with a greater journal sequence number, ascending. Not with before; at most head").optional(),
    before: sequenceNumber("Entries with a smaller journal sequence number, descending. Not with after").optional(),
    limit: limit("Entries"),
    objectId: ObjectId,
  })
  .refine(({ after, before }) => after === undefined || before === undefined, {
    message: "Give after or before, not both",
  });
type JournalQuery = z.infer<typeof JournalQuery>;

export const JournalEntryQuery = z.object({
  limit: limit("Objects"),
  offset: whole(0).default(0).meta({ type: "integer", minimum: 0, description: "Objects to skip" }),
  objectId: ObjectId,
});
type JournalEntryQuery = z.infer<typeof JournalEntryQuery>;

export const JournalSeq = sequenceNumber("The journal sequence number of the entry");

/** PostgreSQL's `integer`: more days than any clock counts. */
const MAX_RETENTION_DAYS = 2_147_483_647;
const Enabled = z.boolean().describe("Whether the journal is on. Off for a new ontology");
const RetentionDays = z
  .number()
  .int()
  .min(1)
  .max(MAX_RETENTION_DAYS)
  .nullable()
  .describe("How many days an entry is kept at least, from its at on; null deletes nothing automatically");

export const JournalSettingsResponse = z.object({ enabled: Enabled, retentionDays: RetentionDays });
export const JournalSettingsUpdate = z.strictObject({
  enabled: Enabled.optional(),
  retentionDays: RetentionDays.optional(),
});
type JournalSettingsUpdate = z.infer<typeof JournalSettingsUpdate>;

// ---------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------

const entryFields = {
  seq: z.int().describe("The journal sequence number; it alone gives the order"),
  at: z.iso.datetime().describe("When the entry was written, by the database's clock; for display"),
  note: z.string().nullable().describe("The committed changeset's note, unchanged; null for a direct write or no note"),
};
const objectFields = {
  kind: z.enum(["entity", "relation"]),
  id: z.string(),
  type: z.string().describe("The type's key"),
  action: z.enum(["create", "update", "delete"]),
};
const endFields = {
  fromEntityId: z.string().optional().describe("Relations only"),
  toEntityId: z.string().optional().describe("Relations only"),
};

const JournalObject = z.object({
  ...objectFields,
  properties: z.array(z.string()).optional().describe("Updates only: the properties changed, set or removed, sorted"),
  ...endFields,
});
type JournalObject = z.infer<typeof JournalObject>;

const ObjectCount = z.int().describe("How many objects of the entry the lens shows and objectId leaves");

export const JournalResponse = z.object({
  head: z.int().describe("The highest journal sequence number given, whatever the lens or objectId; 0 before the first"),
  oldest: z.int().describe("The lowest one still kept, whatever the lens or objectId; head + 1 when there is none"),
  design: z
    .object({ ontologyId: z.string(), revision: z.int() })
    .describe("The design revision; when it changed, what the lens shows may have changed without an entry"),
  entries: z.array(
    z.object({
      ...entryFields,
      objectCount: ObjectCount,
      objects: z
        .array(JournalObject)
        .nullable()
        .describe(`Every one of them, or null when there are more than ${MAX_LISTED_OBJECTS}; never cut short`),
    }),
  ),
});
export type JournalResponse = z.infer<typeof JournalResponse>;

export const JournalEntryResponse = z.object({
  ...entryFields,
  objectCount: ObjectCount,
  limit: z.int(),
  offset: z.int(),
  objects: z.array(JournalObject).describe("Entities first, then relations, each by id"),
});
export type JournalEntryResponse = z.infer<typeof JournalEntryResponse>;

export const JournalObjectResponse = z.object({
  ...entryFields,
  object: z.object({
    ...objectFields,
    ...endFields,
    values: z
      .array(
        z.object({
          property: z.string(),
          before: z.unknown().describe("null: it had no value"),
          after: z.unknown().describe("null: it has no value"),
        }),
      )
      .describe("By property. An update: what changed; a create or delete: every property with a value"),
  }),
});
export type JournalObjectResponse = z.infer<typeof JournalObjectResponse>;

const entryAnswer = ({ seq, at, note }: JournalEntryRecord) => ({ seq, at: at.toISOString(), note });

const objectAnswer = ({ kind, id, typeKey, action, fromId, toId }: JournalObjectRecord) => ({
  kind,
  id,
  type: typeKey,
  action,
  ...(fromId === null || toId === null ? {} : { fromEntityId: fromId, toEntityId: toId }),
});

const listedObject = (object: JournalObjectRecord): JournalObject => ({
  ...objectAnswer(object),
  ...(object.properties === null ? {} : { properties: object.properties }),
});

const listedEntry = (entry: JournalEntryObjects) => ({
  ...entryAnswer(entry),
  objectCount: entry.objectCount,
  objects: entry.objects?.map(listedObject) ?? null,
});

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** The types and properties a lens shows. */
function scopeOf(schema: SchemaCacheValue): JournalScope {
  const properties = (types: Record<string, { properties: object }>): Record<string, string[]> =>
    Object.fromEntries(Object.entries(types).map(([key, type]) => [key, Object.keys(type.properties)]));
  return { entity: properties(schema.entityTypes), relation: properties(schema.relationTypes) };
}

/** One read through the lens, of the design the lens was loaded with. */
function read<T extends { design: DesignRevision }>(
  lensKey: string,
  store: RuntimeStore,
  work: (journal: JournalStore, scope: JournalScope) => Promise<T | null>,
): Promise<T> {
  return retryOnDesignChange(store, async (current) => {
    const loaded = await loadSchema(lensKey, store, current);
    const answer = await work(store.journal(), scopeOf(loaded.scoped));
    if (answer === null) throw new ConflictError("The journal of this ontology is off", { code: "JOURNAL_OFF" });
    if (!sameDesign(answer.design, loaded.design)) throw new DesignChangedError();
    return answer;
  });
}

export async function listEntries(
  lensKey: string,
  { after, before, limit, objectId }: JournalQuery,
  store: RuntimeStore,
): Promise<JournalResponse> {
  const query = {
    ...(after === undefined ? {} : { after }),
    ...(before === undefined ? {} : { before }),
    limit,
    objectId: objectId ?? null,
    maxObjects: MAX_LISTED_OBJECTS,
  };
  const { head, oldest, design, entries } = await read(lensKey, store, (journal, scope) => journal.entries(query, scope));
  if (after !== undefined && after > head) {
    // An empty list would read as "nothing new".
    const message = `The highest journal sequence number is ${head}`;
    throw new ValidationError(`after: ${message}`, { fields: { after: message } });
  }
  return { head, oldest, design, entries: entries.map(listedEntry) };
}

/** Hidden, no longer kept and never written are one answer: it must not
 * tell what the lens hides. */
export async function readEntry(
  lensKey: string,
  seq: number,
  { limit, offset, objectId }: JournalEntryQuery,
  store: RuntimeStore,
): Promise<JournalEntryResponse> {
  const { entry } = await read(lensKey, store, (journal, scope) =>
    journal.entry(seq, { limit, offset, objectId: objectId ?? null }, scope));
  if (entry === null) throw new NotFoundError(`Journal entry ${seq} not found`);
  return { ...listedEntry(entry), limit, offset, objects: entry.objects!.map(listedObject) };
}

/** Own values only: a property may be called what every object inherits. */
const valueOf = (values: Record<string, unknown> | null, property: string): unknown =>
  values !== null && Object.hasOwn(values, property) ? values[property] : null;

export async function readObject(
  lensKey: string,
  seq: number,
  objectId: string,
  store: RuntimeStore,
): Promise<JournalObjectResponse> {
  const { object } = await read(lensKey, store, (journal, scope) => journal.object(seq, objectId, scope));
  if (object === null) throw new NotFoundError(`Object '${objectId}' not found in journal entry ${seq}`);
  const { before, after } = object;
  const properties = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])].sort();
  return {
    ...entryAnswer(object),
    object: {
      ...objectAnswer(object),
      values: properties.map((property) => ({
        property,
        before: valueOf(before, property),
        after: valueOf(after, property),
      })),
    },
  };
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export function readSettings(store: ModelingStore): Promise<JournalSettings> {
  return store.journal().settings();
}

/** An absent field stays as it is; a value already in force changes nothing. */
export function updateSettings(change: JournalSettingsUpdate, store: ModelingStore): Promise<JournalSettings> {
  return store.journal().changeSettings({
    ...(change.enabled === undefined ? {} : { enabled: change.enabled }),
    ...(change.retentionDays === undefined ? {} : { retentionDays: change.retentionDays }),
  });
}
