/**
 * TanStack Query key scheme (see master spec):
 *
 *   ['auth', 'me']                                   mode + signed-in user (auth gate)
 *   ['users', 'list', search, limit]                 user search (Users page, Access page)
 *   ['users', 'detail', userId]                      one user with its assignments
 *   ['access', ontologyKey]                          every assignment within an ontology
 *   ['features']                                     staleTime Infinity
 *   ['serverInfo']                                   staleTime Infinity
 *   ['ontologies']                                   registry ontology list
 *   ['lenses', ontologyKey]                          modeling lens list
 *   ['schema', ontologyKey, lensKey]                 runtime schema
 *   ['schema', ontologyKey, lensKey, 'search-indices']  runtime search catalog
 *   ['schema', ontologyKey, lensKey, 'search-profiles']  runtime search profiles
 *   ['schema', ontologyKey, lensKey, 'agent-schema']    the schema text an agent of the lens gets
 *   ['entities', ontologyKey, lensKey, typeKey, params]
 *   ['entities', ontologyKey, lensKey, typeKey, {names: ids}]  the names of these entities
 *   ['entity', ontologyKey, lensKey, typeKey, id]
 *   ['path', ontologyKey, lensKey, typeKey, id]      root → … → entity
 *   ['document', ontologyKey, lensKey, typeKey, id, propertyKey]
 *   ['neighbors', ontologyKey, lensKey, typeKey, id, params]
 *   ['relations', ontologyKey, lensKey, typeKey, params]
 *   ['savedQueries', ontologyKey, lensKey]
 *   ['rulesets', ontologyKey]                        the ontology's rulesets (lensless)
 *   ['rulesets', ontologyKey, lensKey, rulesetKey]   one ruleset through a lens (mount root)
 *   ['changesets', ontologyKey, lensKey]             the lens's changesets
 *   ['changesets', ontologyKey, lensKey, id, params] one changeset's review read (a page of objects)
 *   ['changesets', ontologyKey, lensKey, id, ['document', typeKey, entityId, propertyKey]]
 *                                                    the staged text of one document property
 *   ['changesets', ontologyKey, lensKey, id, ['entity', typeKey, entityId]]
 *                                                    one entity as the changeset leaves it
 *   ['appData', ontologyKey, lensKey, 'collections', page]          a page of app data collections
 *   ['appData', ontologyKey, lensKey, 'records', collection, page]  a page of a collection's records
 *   ['appData', ontologyKey, lensKey, 'record', collection, key]    one app data record
 *   ['journal', ontologyKey, lensKey, 'entries', objectId]          the journal's entries, newest first
 *   ['journal', ontologyKey, lensKey, 'entry', seq, page]           one entry with a page of its objects
 *   ['journal', ontologyKey, lensKey, 'object', seq, objectId]      one object of an entry with its values
 *   ['assistants', ontologyKey, lensKey, kind]       runtime assistant list of a kind
 *   ['model', ontologyKey, ...]                      modeling sub-keys
 *   ['model', ontologyKey, 'retrievers', lensKey]  retrievers of a lens
 *   ['model', ontologyKey, 'navigators', lensKey]  navigators of a lens
 *
 * Every ontology-scoped key carries the ontology key, so the same lens
 * key in two ontologies never shares a cache entry. Mutations invalidate
 * precisely; scope/schema mutations invalidate `['schema']` broadly.
 */

import type { AssistantKind } from './types'

export const qk = {
  auth: { me: ['auth', 'me'] as const },
  /** Without arguments: every user query (list and detail). */
  users: ['users'] as const,
  userList: (search: string, limit: number) => ['users', 'list', search, limit] as const,
  user: (userId: string) => ['users', 'detail', userId] as const,
  access: (ontologyKey: string) => ['access', ontologyKey] as const,

  features: ['features'] as const,
  serverInfo: ['serverInfo'] as const,
  ontologies: ['ontologies'] as const,
  lenses: (ontologyKey: string) => ['lenses', ontologyKey] as const,

  schemaAll: ['schema'] as const,
  schema: (ontologyKey: string, lensKey: string) =>
    ['schema', ontologyKey, lensKey] as const,
  /** Below the schema, like the search catalog: modeling saves and lens changes refresh it. */
  searchProfiles: (ontologyKey: string, lensKey: string) =>
    ['schema', ontologyKey, lensKey, 'search-profiles'] as const,
  /** Below the schema: the text every agent of the lens gets after its prompt. */
  agentSchema: (ontologyKey: string, lensKey: string) =>
    ['schema', ontologyKey, lensKey, 'agent-schema'] as const,

  entities: (ontologyKey: string, lensKey: string, typeKey: string, params?: unknown) =>
    params === undefined
      ? (['entities', ontologyKey, lensKey, typeKey] as const)
      : (['entities', ontologyKey, lensKey, typeKey, params] as const),
  entity: (ontologyKey: string, lensKey: string, typeKey: string, id: string) =>
    ['entity', ontologyKey, lensKey, typeKey, id] as const,
  /** Without type and id: every path of the lens (a relation change can move a subtree). */
  path: (ontologyKey: string, lensKey: string, typeKey?: string, id?: string) =>
    typeKey === undefined || id === undefined
      ? (['path', ontologyKey, lensKey] as const)
      : (['path', ontologyKey, lensKey, typeKey, id] as const),
  document: (
    ontologyKey: string,
    lensKey: string,
    typeKey: string,
    id: string,
    propertyKey: string,
  ) => ['document', ontologyKey, lensKey, typeKey, id, propertyKey] as const,
  neighbors: (
    ontologyKey: string,
    lensKey: string,
    typeKey: string,
    id: string,
    params?: unknown,
  ) =>
    params === undefined
      ? (['neighbors', ontologyKey, lensKey, typeKey, id] as const)
      : (['neighbors', ontologyKey, lensKey, typeKey, id, params] as const),
  relations: (ontologyKey: string, lensKey: string, typeKey: string, params?: unknown) =>
    params === undefined
      ? (['relations', ontologyKey, lensKey, typeKey] as const)
      : (['relations', ontologyKey, lensKey, typeKey, params] as const),

  /** With lens and key: one ruleset's view through the lens, under the list's key. */
  rulesets: (ontologyKey: string, lensKey?: string, rulesetKey?: string) =>
    lensKey === undefined || rulesetKey === undefined
      ? (['rulesets', ontologyKey] as const)
      : (['rulesets', ontologyKey, lensKey, rulesetKey] as const),

  /** With an id: one changeset's review read, under the list's key. */
  changesets: (ontologyKey: string, lensKey: string, changesetId?: string, params?: unknown) =>
    changesetId === undefined
      ? (['changesets', ontologyKey, lensKey] as const)
      : params === undefined
        ? (['changesets', ontologyKey, lensKey, changesetId] as const)
        : (['changesets', ontologyKey, lensKey, changesetId, params] as const),

  /** With the ontology key alone: all app data, which every lens shows alike; a write refreshes it. */
  appData: (ontologyKey: string, ...parts: readonly unknown[]) =>
    ['appData', ontologyKey, ...parts] as const,

  /** With the ontology key alone: the whole journal, through every lens; changed settings drop it. */
  journal: (ontologyKey: string, ...parts: readonly unknown[]) =>
    ['journal', ontologyKey, ...parts] as const,

  savedQueries: (ontologyKey: string, lensKey: string) =>
    ['savedQueries', ontologyKey, lensKey] as const,
  assistants: (ontologyKey: string, lensKey: string, kind: AssistantKind) =>
    ['assistants', ontologyKey, lensKey, kind] as const,

  model: (ontologyKey: string, ...parts: readonly unknown[]) =>
    ['model', ontologyKey, ...parts] as const,
  /** Under `model`: every modeling mutation (scope, schema) refreshes their validation. */
  retrievers: (ontologyKey: string, lensKey: string) =>
    ['model', ontologyKey, 'retrievers', lensKey] as const,
  /** Under `model`, like retrievers: their validation follows the lens. */
  navigators: (ontologyKey: string, lensKey: string) =>
    ['model', ontologyKey, 'navigators', lensKey] as const,
} as const
