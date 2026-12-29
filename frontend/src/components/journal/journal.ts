/**
 * The journal on the client: addresses of the page's selection, paging to
 * older entries, the lookup of entity names an entry does not carry, and
 * what an object is called. No React, no I/O — unit-tested with
 * `node --test`.
 */

import type { JournalObject, JournalPage, JsonValue, RuntimeSchema } from '../../api/types.ts'
import { shortId } from '../changesets/changesets.ts'

/** Entries read at a time. */
export const ENTRIES_PAGE_SIZE = 50
/** Objects of an entry per page. */
export const OBJECTS_PAGE_SIZE = 50

/* --------------------------------- addresses -------------------------------- */

/** What the page shows, as its query string carries it. */
export interface JournalSelection {
  /** The history filter: only what concerns this entity. */
  objectId?: string
  /** That entity's type: entries need not name it. */
  type?: string
  /** The opened entry's journal sequence number. */
  entry?: number
  /** The object opened in that entry. */
  object?: string
}

export function journalSearch({ objectId, type, entry, object }: JournalSelection): string {
  const params = new URLSearchParams()
  if (objectId !== undefined) params.set('objectId', objectId)
  if (objectId !== undefined && type !== undefined) params.set('type', type)
  if (entry !== undefined) params.set('entry', String(entry))
  if (entry !== undefined && object !== undefined) params.set('object', object)
  const text = params.toString()
  return text === '' ? '' : `?${text}`
}

/** The selection of a query string; what is empty or no sequence number selects nothing. */
export function parseJournalSearch(params: URLSearchParams): JournalSelection {
  const entry = params.get('entry') ?? ''
  const objectId = params.get('objectId') || undefined
  return {
    ...(objectId === undefined ? {} : { objectId, type: params.get('type') || undefined }),
    ...(/^\d+$/.test(entry) ? { entry: Number(entry), object: params.get('object') || undefined } : {}),
  }
}

/* ---------------------------------- paging ---------------------------------- */

/** The `before` that reads the entries older than this page; undefined when it is the last one. */
export function olderBefore({ entries }: Pick<JournalPage, 'entries'>, limit = ENTRIES_PAGE_SIZE): number | undefined {
  return entries.length < limit ? undefined : entries.at(-1)?.seq
}

/* ----------------------------------- names ---------------------------------- */

export interface EntityRef {
  type: string
  id: string
}

/** The entities the objects name: entities themselves, and both ends of relations. */
export function namedEntities(
  objects: readonly Omit<JournalObject, 'properties'>[],
  schema: RuntimeSchema | undefined,
): EntityRef[] {
  return objects.flatMap(({ kind, type, id, fromEntityId, toEntityId }) => {
    if (kind === 'entity') return [{ type, id }]
    const relationType = schema?.relationTypes.find((t) => t.key === type)
    if (relationType === undefined || fromEntityId === undefined || toEntityId === undefined) return []
    return [
      { type: relationType.fromEntityTypeKey, id: fromEntityId },
      { type: relationType.toEntityTypeKey, id: toEntityId },
    ]
  })
}

/**
 * One OQL query per entity type for the names of these entities, answering
 * columns `id` and `name`. A type whose name the lens hides has no query.
 */
export function nameLookups(
  entities: readonly EntityRef[],
  schema: RuntimeSchema | undefined,
): { type: string; ids: string[]; query: string }[] {
  return (schema?.entityTypes ?? []).flatMap(({ key, nameProperty }) => {
    const ids = [...new Set(entities.filter(({ type }) => type === key).map(({ id }) => id))].sort()
    if (nameProperty === null || ids.length === 0) return []
    const list = ids.map((id) => JSON.stringify(id)).join(', ')
    const query = `MATCH (e:\`${key}\`) WHERE e._id IN [${list}] RETURN e._id AS id, e.\`${nameProperty}\` AS name`
    return [{ type: key, ids, query }]
  })
}

/** Entity id → name, from the lookups' rows; an entity without a name is left out. */
export function namesOf(rows: readonly Record<string, JsonValue>[]): Map<string, string> {
  const names = new Map<string, string>()
  for (const { id, name } of rows) {
    if (typeof id === 'string' && typeof name === 'string' && name.trim() !== '') names.set(id, name)
  }
  return names
}

/** An entity's name, else its short id: it was deleted, or the lookup failed. */
export const entityText = (id: string, names: ReadonlyMap<string, string>): string => names.get(id) ?? shortId(id)

/** What an object is called: an entity by its name, a relation by its two ends. */
export function objectText(
  { kind, id, fromEntityId, toEntityId }: Omit<JournalObject, 'properties'>,
  names: ReadonlyMap<string, string>,
): string {
  if (kind === 'entity' || fromEntityId === undefined || toEntityId === undefined) return entityText(id, names)
  return `${entityText(fromEntityId, names)} → ${entityText(toEntityId, names)}`
}

/* ----------------------------------- texts ---------------------------------- */

/** "1 object", "1,200 objects". */
export function objectCountText(count: number): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? 'object' : 'objects'}`
}
