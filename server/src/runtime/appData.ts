/**
 * App data: JSON values client applications keep beside an ontology, each
 * under a collection and a key the application chooses
 * (`docs/capabilities/app-data.md`). A value is never interpreted.
 *
 * App data is no instance data: the lens of the URL decides only who may
 * read and write, no lens filters it, and no write of it goes into a
 * changeset or meets the design revision.
 */

import { z } from "zod";

import { NotFoundError } from "../core/exceptions.js";
import type { AppDataStore, RuntimeStore } from "../core/ports.js";
import { cpLength } from "./codePoints.js";
import { loadSchema } from "./schemaCache.js";

export const MAX_COLLECTION_LENGTH = 64;
export const MAX_APP_DATA_KEY_LENGTH = 512;

/** Control characters and lone surrogates; `.` and `..` are path steps to
 * URL libraries, so a record of that name could not be addressed. */
const FORBIDDEN = /[\u0000-\u001f\u007f\p{Cs}]/u;

function name(what: string, max: number) {
  return z.string().superRefine((value, ctx) => {
    const length = cpLength(value);
    if (length < 1 || length > max) {
      ctx.addIssue({ code: "custom", message: `${what} must have 1 to ${max} characters` });
    } else if (value === "." || value === "..") {
      ctx.addIssue({ code: "custom", message: `${what} must not be '.' or '..'` });
    } else if (FORBIDDEN.test(value)) {
      ctx.addIssue({ code: "custom", message: `${what} must not contain control characters or lone surrogates` });
    }
  });
}

/** The rule as the OpenAPI document states it; `name` is what enforces it. */
const documented = (max: number, description: string) => ({
  minLength: 1,
  maxLength: max,
  description: `${description}. No control characters or lone surrogates, and not '.' or '..'. Compared exactly.`,
});

export const CollectionName = name("Collection", MAX_COLLECTION_LENGTH).meta(
  documented(MAX_COLLECTION_LENGTH, "By convention '{app-slug}.{name}', such as 'my-app.mapping'"),
);
export const RecordKey = name("Key", MAX_APP_DATA_KEY_LENGTH).meta(
  documented(MAX_APP_DATA_KEY_LENGTH, "Chosen by the application, unique in the collection"),
);

/** Any JSON value, `null` included; only a missing one is refused. */
const Value = z.unknown().refine((value) => value !== undefined, "Required").describe("Any JSON value");

export const AppDataWriteBody = z.strictObject({ value: Value });

export const AppDataBatchBody = z
  .array(
    z.discriminatedUnion("operation", [
      z.strictObject({ operation: z.literal("put"), collection: CollectionName, key: RecordKey, value: Value }),
      z.strictObject({ operation: z.literal("delete"), collection: CollectionName, key: RecordKey }),
    ]),
  )
  .min(1)
  .superRefine((operations, ctx) => {
    const seen = new Set<string>();
    operations.forEach(({ collection, key }, index) => {
      const record = JSON.stringify([collection, key]);
      if (seen.has(record)) {
        ctx.addIssue({ code: "custom", path: [index], message: "The batch already names this record" });
      }
      seen.add(record);
    });
  });
export type AppDataBatchBody = z.infer<typeof AppDataBatchBody>;

/** No upper bound: an application may load a whole collection at once. */
export const AppDataPageQuery = z.object({
  limit: z.coerce.number().int().min(1).default(50).describe("Items per page, without an upper bound"),
  offset: z.coerce.number().int().min(0).default(0).describe("Items to skip"),
});
type AppDataPageQuery = z.infer<typeof AppDataPageQuery>;

export const AppDataRecordResponse = z.object({ collection: z.string(), key: z.string(), value: z.unknown() });
export type AppDataRecordResponse = z.infer<typeof AppDataRecordResponse>;

const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), total: z.number().int(), limit: z.number().int(), offset: z.number().int() });

export const AppDataCollectionsResponse = page(z.object({ collection: z.string() }));
export type AppDataCollectionsResponse = z.infer<typeof AppDataCollectionsResponse>;

export const AppDataRecordsResponse = page(z.object({ key: z.string(), value: z.unknown() }));
export type AppDataRecordsResponse = z.infer<typeof AppDataRecordsResponse>;

/** The ontology's app data, through a lens that must exist. */
async function through(lensKey: string, store: RuntimeStore): Promise<AppDataStore> {
  await loadSchema(lensKey, store);
  return store.appData();
}

function recordNotFound(collection: string, key: string): NotFoundError {
  return new NotFoundError(`App data record '${key}' not found in collection '${collection}'`, {
    code: "APP_DATA_NOT_FOUND",
  });
}

export async function listCollections(
  lensKey: string,
  { limit, offset }: AppDataPageQuery,
  store: RuntimeStore,
): Promise<AppDataCollectionsResponse> {
  const [names, total] = await (await through(lensKey, store)).collections(limit, offset);
  return { items: names.map((collection) => ({ collection })), total, limit, offset };
}

/** A collection without records is an empty page, never not found. */
export async function listRecords(
  lensKey: string,
  collection: string,
  { limit, offset }: AppDataPageQuery,
  store: RuntimeStore,
): Promise<AppDataRecordsResponse> {
  const [records, total] = await (await through(lensKey, store)).list(collection, limit, offset);
  return { items: records.map(({ key, value }) => ({ key, value })), total, limit, offset };
}

export async function readRecord(
  lensKey: string,
  collection: string,
  key: string,
  store: RuntimeStore,
): Promise<AppDataRecordResponse> {
  const record = await (await through(lensKey, store)).get(collection, key);
  if (record === null) throw recordNotFound(collection, key);
  return record;
}

/** Create the record or replace its whole value; the last writer wins. */
export async function putRecord(
  lensKey: string,
  collection: string,
  key: string,
  value: unknown,
  store: RuntimeStore,
): Promise<{ created: boolean; record: AppDataRecordResponse }> {
  const created = await (await through(lensKey, store)).put(collection, key, value);
  return { created, record: { collection, key, value } };
}

export async function deleteRecord(lensKey: string, collection: string, key: string, store: RuntimeStore): Promise<void> {
  if (!(await (await through(lensKey, store)).delete(collection, key))) throw recordNotFound(collection, key);
}

/** Every operation or none. A `delete` of a missing record is no error, so
 * an application may send the same batch again. */
export async function writeBatch(lensKey: string, operations: AppDataBatchBody, store: RuntimeStore): Promise<void> {
  await (await through(lensKey, store)).batch(operations);
}
