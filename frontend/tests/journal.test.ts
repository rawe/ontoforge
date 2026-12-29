import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { JournalListEntry, JournalObject, RuntimeSchema } from '../src/api/types.ts'
import { ApiError } from '../src/api/http.ts'
import { qk } from '../src/api/queryKeys.ts'
import { isCommittedDataKey } from '../src/components/changesets/changesets.ts'
import {
  ENTRIES_PAGE_SIZE,
  entityText,
  journalSearch,
  namedEntities,
  nameLookups,
  namesOf,
  objectCountText,
  objectText,
  olderBefore,
  parseJournalSearch,
} from '../src/components/journal/journal.ts'

const KIM = 'b446a408-210d-4927-b7b8-943c4996b384'
const TEAM = '7d851313-0cfb-4173-b61d-2127db403ad5'
const MEMBERSHIP = 'b73e0177-f37e-496c-9ba5-9216aa66b4bc'

const entityType = (key: string, nameProperty: string | null) => ({
  key, displayName: key, description: null, nameProperty, identityProperties: null, properties: [],
})
const SCHEMA: RuntimeSchema = {
  lens: { key: 'all', name: 'All', description: null },
  entityTypes: [entityType('person', 'name'), entityType('team', 'title'), entityType('secret', null)],
  relationTypes: [
    {
      key: 'member_of', displayName: 'Member of', description: null, parent: null, properties: [],
      fromEntityTypeKey: 'person', toEntityTypeKey: 'team',
    },
  ],
}
const kim: JournalObject = { kind: 'entity', id: KIM, type: 'person', action: 'update', properties: ['salary'] }
const membership: JournalObject = {
  kind: 'relation', id: MEMBERSHIP, type: 'member_of', action: 'create', fromEntityId: KIM, toEntityId: TEAM,
}

/* --------------------------------- addresses -------------------------------- */

test('the query string carries the selection and the history filter', () => {
  assert.equal(journalSearch({}), '')
  assert.equal(journalSearch({ objectId: KIM, type: 'person' }), `?objectId=${KIM}&type=person`)
  assert.equal(journalSearch({ type: 'person' }), '')
  for (const selection of [
    { entry: 0, object: undefined },
    { entry: 5, object: MEMBERSHIP },
    { objectId: KIM, type: undefined, entry: 5, object: undefined },
    { objectId: KIM, type: 'person', entry: 5, object: 'a&b=c' },
  ]) {
    assert.deepEqual(parseJournalSearch(new URLSearchParams(journalSearch(selection))), selection)
  }
})

test('an object needs its entry; what is empty or no sequence number selects nothing', () => {
  assert.equal(journalSearch({ object: KIM }), '')
  for (const search of ['', '?objectId=', '?entry=', '?entry=-1', '?entry=1.5', '?entry=x&object=y']) {
    assert.deepEqual(parseJournalSearch(new URLSearchParams(search)), {}, search)
  }
})

test('clearing the history filter keeps the opened entry', () => {
  const selection = parseJournalSearch(new URLSearchParams(`?objectId=${KIM}&entry=5&object=${KIM}`))
  assert.equal(journalSearch({ ...selection, objectId: undefined }), `?entry=5&object=${KIM}`)
})

/* ---------------------------------- paging ---------------------------------- */

const entries = (...seqs: number[]): { entries: JournalListEntry[] } => ({
  entries: seqs.map((seq) => ({ seq, at: '', note: null, objectCount: 1, objects: null })),
})

test('older entries: before the smallest number shown, whatever numbers are missing', () => {
  assert.equal(olderBefore(entries(9, 7, 3), 3), 3)
  const full = entries(...Array.from({ length: ENTRIES_PAGE_SIZE }, (_, i) => 200 - 2 * i))
  assert.equal(olderBefore(full), 200 - 2 * (ENTRIES_PAGE_SIZE - 1))
})

test('fewer entries than asked for, or none: there are no older ones', () => {
  assert.equal(olderBefore(entries(9, 7), 3), undefined)
  assert.equal(olderBefore(entries()), undefined)
})

/* ------------------------------------ off ----------------------------------- */

test('only the JOURNAL_OFF conflict says that the journal is off', () => {
  assert.equal(new ApiError(409, 'RESOURCE_CONFLICT', 'off', { code: 'JOURNAL_OFF' }).journalOff, true)
  assert.equal(new ApiError(409, 'RESOURCE_CONFLICT', 'other').journalOff, false)
  assert.equal(new ApiError(404, 'RESOURCE_NOT_FOUND', 'gone').journalOff, false)
})

/* ----------------------------------- names ---------------------------------- */

test('objects name themselves, relations both ends, with the types of the schema', () => {
  assert.deepEqual(namedEntities([kim, membership], SCHEMA), [
    { type: 'person', id: KIM },
    { type: 'person', id: KIM },
    { type: 'team', id: TEAM },
  ])
  assert.deepEqual(namedEntities([{ ...membership, type: 'unknown' }], SCHEMA), [])
  assert.deepEqual(namedEntities([membership], undefined), [])
})

test('one query per entity type, each entity once', () => {
  const lookups = nameLookups(namedEntities([kim, membership], SCHEMA), SCHEMA)
  assert.deepEqual(lookups, [
    {
      type: 'person',
      ids: [KIM],
      query: `MATCH (e:\`person\`) WHERE e._id IN ["${KIM}"] RETURN e._id AS id, e.\`name\` AS name`,
    },
    {
      type: 'team',
      ids: [TEAM],
      query: `MATCH (e:\`team\`) WHERE e._id IN ["${TEAM}"] RETURN e._id AS id, e.\`title\` AS name`,
    },
  ])
})

test('no query for nothing shown, a hidden name or a type outside the lens', () => {
  assert.deepEqual(nameLookups([], SCHEMA), [])
  assert.deepEqual(nameLookups([{ type: 'secret', id: '1' }, { type: 'gone', id: '2' }], SCHEMA), [])
  assert.deepEqual(nameLookups([{ type: 'person', id: '1' }], undefined), [])
})

test('an object is called by its name, else by its short id', () => {
  const names = namesOf([{ id: KIM, name: 'Kim' }, { id: TEAM, name: ' ' }, { id: 'x', name: null }])
  assert.equal(objectText(kim, names), 'Kim')
  assert.equal(objectText(membership, names), 'Kim → 7d851313…')
  // A failed lookup leaves no names at all.
  assert.equal(objectText(membership, new Map()), 'b446a408… → 7d851313…')
  assert.equal(entityText(TEAM, names), '7d851313…')
})

test('names are read again after a write or a commit', () => {
  const key = qk.entities('org', 'all', 'person', { names: [KIM] })
  assert.deepEqual(key.slice(0, 4), qk.entities('org', 'all', 'person'))
  assert.equal(isCommittedDataKey(key, 'org'), true)
})

test('object counts', () => {
  assert.deepEqual([0, 1, 1200].map(objectCountText), ['0 objects', '1 object', '1,200 objects'])
})
