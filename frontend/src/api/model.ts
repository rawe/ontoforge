/**
 * Modeling API client — `/api/ontologies/{ontologyKey}/model/...`. The
 * ontology is addressed by KEY; within it, lenses, types and properties
 * by UUID (`lensId`, `entityTypeId`, `relationTypeId`, `propertyId`).
 */

import {
  assistantPath,
  postChat,
  toolCallReader,
  type ChatRequest,
  type SharedEvent,
  type ToolEvent,
} from '../assistants/stream/chatStream'
import type { DraftTarget } from '../assistants/draft/draftFillModel'
import type { DesignRevision, Proposal, ProposalCheck, Receipt } from '../assistants/proposal/proposalModel'
import type { Focus } from '../assistants/types'
import { buildQuery, request } from './http'
import type {
  Agent,
  AgentInput,
  EntityType,
  EntityTypeInput,
  EntityTypeUpdate,
  JournalSettings,
  JsonValue,
  Lens,
  LensInput,
  SearchProfile,
  SearchProfileInput,
  PropertyDefinition,
  PropertyInput,
  PropertyUpdate,
  RelationType,
  RelationTypeInput,
  RelationTypeUpdate,
  RuntimeSkill,
  RuntimeSkillInput,
  SavedQuery,
  SavedQueryInput,
  ScopeInclude,
  SearchIndexDefinition,
  SearchIndexDraftInput,
  SearchIndexInclude,
  SearchIndexPreview,
  SearchIndexRecord,
  SearchSettings,
  IndexStatus,
  ValidationResult,
} from './types'

const base = (ontologyKey: string) => `/api/ontologies/${ontologyKey}/model`

/* --------------------------------- lenses -------------------------------- */

export const listLenses = (ontologyKey: string) =>
  request<Lens[]>(`${base(ontologyKey)}/lenses`)

export const createLens = (ontologyKey: string, body: LensInput) =>
  request<Lens>(`${base(ontologyKey)}/lenses`, { method: 'POST', body })

export const getLens = (ontologyKey: string, lensId: string) =>
  request<Lens>(`${base(ontologyKey)}/lenses/${lensId}`)

export const updateLens = (ontologyKey: string, lensId: string, body: LensInput) =>
  request<Lens>(`${base(ontologyKey)}/lenses/${lensId}`, { method: 'PUT', body })

export const deleteLens = (ontologyKey: string, lensId: string) =>
  request<{ changesetsDeleted: number }>(`${base(ontologyKey)}/lenses/${lensId}`, { method: 'DELETE' })

/* -------------------------------- entity types ------------------------------- */

export const listEntityTypes = (ontologyKey: string) =>
  request<EntityType[]>(`${base(ontologyKey)}/entity-types`)

export const createEntityType = (ontologyKey: string, body: EntityTypeInput) =>
  request<EntityType>(`${base(ontologyKey)}/entity-types`, { method: 'POST', body })

export const getEntityType = (ontologyKey: string, entityTypeId: string) =>
  request<EntityType>(`${base(ontologyKey)}/entity-types/${entityTypeId}`)

/** Setting an identity without `cascade`, when it needs one → 409 CASCADE_REQUIRED. */
export const updateEntityType = (
  ontologyKey: string,
  entityTypeId: string,
  body: EntityTypeUpdate,
  cascade = false,
) =>
  request<EntityType>(
    `${base(ontologyKey)}/entity-types/${entityTypeId}${buildQuery(cascade ? { cascade } : undefined)}`,
    { method: 'PUT', body },
  )

/** Without `cascade`, a needed cascade → 409 CASCADE_REQUIRED. */
export const deleteEntityType = (
  ontologyKey: string,
  entityTypeId: string,
  cascade = false,
) =>
  request<undefined>(
    `${base(ontologyKey)}/entity-types/${entityTypeId}${buildQuery(cascade ? { cascade } : undefined)}`,
    { method: 'DELETE' },
  )

/* ------------------------------- relation types ------------------------------ */

export const listRelationTypes = (ontologyKey: string) =>
  request<RelationType[]>(`${base(ontologyKey)}/relation-types`)

export const createRelationType = (ontologyKey: string, body: RelationTypeInput) =>
  request<RelationType>(`${base(ontologyKey)}/relation-types`, {
    method: 'POST',
    body,
  })

export const getRelationType = (ontologyKey: string, relationTypeId: string) =>
  request<RelationType>(`${base(ontologyKey)}/relation-types/${relationTypeId}`)

export const updateRelationType = (
  ontologyKey: string,
  relationTypeId: string,
  body: RelationTypeUpdate,
) =>
  request<RelationType>(`${base(ontologyKey)}/relation-types/${relationTypeId}`, {
    method: 'PUT',
    body,
  })

export const deleteRelationType = (
  ontologyKey: string,
  relationTypeId: string,
  cascade = false,
) =>
  request<undefined>(
    `${base(ontologyKey)}/relation-types/${relationTypeId}${buildQuery(cascade ? { cascade } : undefined)}`,
    { method: 'DELETE' },
  )

/* --------------------------------- properties -------------------------------- */
/* Nested under both entity types and relation types. */

type TypeKind = 'entity-types' | 'relation-types'

export const listProperties = (ontologyKey: string, kind: TypeKind, typeId: string) =>
  request<PropertyDefinition[]>(`${base(ontologyKey)}/${kind}/${typeId}/properties`)

export const createProperty = (
  ontologyKey: string,
  kind: TypeKind,
  typeId: string,
  body: PropertyInput,
  cascade = false,
) =>
  request<PropertyDefinition>(
    `${base(ontologyKey)}/${kind}/${typeId}/properties${buildQuery(cascade ? { cascade } : undefined)}`,
    { method: 'POST', body },
  )

export const updateProperty = (
  ontologyKey: string,
  kind: TypeKind,
  typeId: string,
  propertyId: string,
  body: PropertyUpdate,
) =>
  request<PropertyDefinition>(
    `${base(ontologyKey)}/${kind}/${typeId}/properties/${propertyId}`,
    { method: 'PUT', body },
  )

export const deleteProperty = (
  ontologyKey: string,
  kind: TypeKind,
  typeId: string,
  propertyId: string,
  cascade = false,
) =>
  request<undefined>(
    `${base(ontologyKey)}/${kind}/${typeId}/properties/${propertyId}${buildQuery(cascade ? { cascade } : undefined)}`,
    { method: 'DELETE' },
  )

/* ------------------------------ scope (includes) ----------------------------- */

export const listScopeEntityTypes = (ontologyKey: string, lensId: string) =>
  request<ScopeInclude[]>(`${base(ontologyKey)}/lenses/${lensId}/includes/entity-types`)

export const addScopeEntityType = (
  ontologyKey: string,
  lensId: string,
  body: ScopeInclude,
) =>
  request<ScopeInclude>(`${base(ontologyKey)}/lenses/${lensId}/includes/entity-types`, {
    method: 'POST',
    body,
  })

export const updateScopeEntityType = (
  ontologyKey: string,
  lensId: string,
  entityTypeId: string,
  body: ScopeInclude,
) =>
  request<ScopeInclude>(
    `${base(ontologyKey)}/lenses/${lensId}/includes/entity-types/${entityTypeId}`,
    { method: 'PUT', body },
  )

export const removeScopeEntityType = (
  ontologyKey: string,
  lensId: string,
  entityTypeId: string,
) =>
  request<undefined>(
    `${base(ontologyKey)}/lenses/${lensId}/includes/entity-types/${entityTypeId}`,
    { method: 'DELETE' },
  )

export const listScopeRelationTypes = (ontologyKey: string, lensId: string) =>
  request<ScopeInclude[]>(
    `${base(ontologyKey)}/lenses/${lensId}/includes/relation-types`,
  )

export const addScopeRelationType = (
  ontologyKey: string,
  lensId: string,
  body: ScopeInclude,
) =>
  request<ScopeInclude>(`${base(ontologyKey)}/lenses/${lensId}/includes/relation-types`, {
    method: 'POST',
    body,
  })

export const updateScopeRelationType = (
  ontologyKey: string,
  lensId: string,
  relationTypeId: string,
  body: ScopeInclude,
) =>
  request<ScopeInclude>(
    `${base(ontologyKey)}/lenses/${lensId}/includes/relation-types/${relationTypeId}`,
    { method: 'PUT', body },
  )

export const removeScopeRelationType = (
  ontologyKey: string,
  lensId: string,
  relationTypeId: string,
) =>
  request<undefined>(
    `${base(ontologyKey)}/lenses/${lensId}/includes/relation-types/${relationTypeId}`,
    { method: 'DELETE' },
  )

/* Search-index inclusions are addressed by index key. They never make a lens
 * scoped; a scoped lens may include an index only with its root type (422). */

export const listScopeSearchIndices = (ontologyKey: string, lensId: string) =>
  request<SearchIndexInclude[]>(
    `${base(ontologyKey)}/lenses/${lensId}/includes/search-indices`,
  )

export const addScopeSearchIndex = (
  ontologyKey: string,
  lensId: string,
  body: SearchIndexInclude,
) =>
  request<SearchIndexInclude>(`${base(ontologyKey)}/lenses/${lensId}/includes/search-indices`, {
    method: 'POST',
    body,
  })

export const removeScopeSearchIndex = (ontologyKey: string, lensId: string, key: string) =>
  request<undefined>(
    `${base(ontologyKey)}/lenses/${lensId}/includes/search-indices/${encodeURIComponent(key)}`,
    { method: 'DELETE' },
  )

/* --------------------------------- validation -------------------------------- */

export const validateLens = (ontologyKey: string, lensId: string) =>
  request<ValidationResult>(`${base(ontologyKey)}/lenses/${lensId}/validate`, {
    method: 'POST',
  })

export const validateSchema = (ontologyKey: string) =>
  request<ValidationResult>(`${base(ontologyKey)}/schema/validate`, { method: 'POST' })

/* ---------------------------------- transfer --------------------------------- */

export const exportSchema = (ontologyKey: string) =>
  request<Record<string, JsonValue>>(`${base(ontologyKey)}/export`)

/** 201 on success; RESOURCE_CONFLICT on clash. `leftOutSavedQueries`: the
 * saved queries of an older payload the upgrade could not convert. */
export const importSchema = (ontologyKey: string, data: Record<string, JsonValue>) =>
  request<{ lenses: Lens[]; leftOutSavedQueries: { lens: string; key: string }[] }>(`${base(ontologyKey)}/import`, {
    method: 'POST',
    body: data,
  })

/* ---------------------------------- Agents ---------------------------------- */
/* Unlike the routes above, assistant, saved-query and search-profile routes address the lens
   by its KEY, not its UUID. The built-in default agent is no modeling resource. */

export const listAgents = (ontologyKey: string, lensKey: string) =>
  request<Agent[]>(`${base(ontologyKey)}/lenses/${lensKey}/assistants/agents`)

/** Upsert — 201 created / 200 updated. */
export const upsertAgent = (
  ontologyKey: string,
  lensKey: string,
  agentKey: string,
  body: AgentInput,
) =>
  request<Agent>(`${base(ontologyKey)}/lenses/${lensKey}/assistants/agents/${agentKey}`, {
    method: 'PUT',
    body,
  })

export const deleteAgent = (ontologyKey: string, lensKey: string, agentKey: string) =>
  request<undefined>(`${base(ontologyKey)}/lenses/${lensKey}/assistants/agents/${agentKey}`, {
    method: 'DELETE',
  })

/* -------------------------------- saved queries ------------------------------ */

export const listSavedQueries = (ontologyKey: string, lensKey: string) =>
  request<SavedQuery[]>(`${base(ontologyKey)}/lenses/${lensKey}/saved-queries`)

/** Upsert — 201 created / 200 updated. */
export const upsertSavedQuery = (
  ontologyKey: string,
  lensKey: string,
  queryKey: string,
  body: SavedQueryInput,
) =>
  request<SavedQuery>(
    `${base(ontologyKey)}/lenses/${lensKey}/saved-queries/${queryKey}`,
    { method: 'PUT', body },
  )

export const deleteSavedQuery = (
  ontologyKey: string,
  lensKey: string,
  queryKey: string,
) =>
  request<undefined>(
    `${base(ontologyKey)}/lenses/${lensKey}/saved-queries/${queryKey}`,
    { method: 'DELETE' },
  )

/* ------------------------------ search profiles ------------------------------ */

export const listSearchProfiles = (ontologyKey: string, lensKey: string) =>
  request<SearchProfile[]>(`${base(ontologyKey)}/lenses/${lensKey}/search-profiles`)

/** Upsert — 201 created / 200 updated. */
export const upsertSearchProfile = (
  ontologyKey: string,
  lensKey: string,
  profileKey: string,
  body: SearchProfileInput,
) =>
  request<SearchProfile>(
    `${base(ontologyKey)}/lenses/${lensKey}/search-profiles/${profileKey}`,
    { method: 'PUT', body },
  )

export const deleteSearchProfile = (ontologyKey: string, lensKey: string, profileKey: string) =>
  request<undefined>(
    `${base(ontologyKey)}/lenses/${lensKey}/search-profiles/${profileKey}`,
    { method: 'DELETE' },
  )

/* ------------------------------ runtime skills ------------------------------ */

export const listRuntimeSkills = (ontologyKey: string, lensKey: string) =>
  request<RuntimeSkill[]>(`${base(ontologyKey)}/lenses/${lensKey}/skills`)

/** Upsert — 201 created / 200 replaced. */
export const upsertRuntimeSkill = (
  ontologyKey: string,
  lensKey: string,
  skillKey: string,
  body: RuntimeSkillInput,
) =>
  request<RuntimeSkill>(
    `${base(ontologyKey)}/lenses/${lensKey}/skills/${skillKey}`,
    { method: 'PUT', body },
  )

export const deleteRuntimeSkill = (ontologyKey: string, lensKey: string, skillKey: string) =>
  request<undefined>(
    `${base(ontologyKey)}/lenses/${lensKey}/skills/${skillKey}`,
    { method: 'DELETE' },
  )

/* ------------------------------- search indices ------------------------------ */
/* Ontology-level: addressed by index KEY. Managed keys contain `~`. */

const indexPath = (ontologyKey: string, key: string) =>
  `${base(ontologyKey)}/search-indices/${encodeURIComponent(key)}`

export const getSearchSettings = (ontologyKey: string) =>
  request<SearchSettings>(`${base(ontologyKey)}/search-settings`)

/** A language change rebuilds keyword entries; a switch turns a managed index on/off. */
export const updateSearchSettings = (ontologyKey: string, body: Partial<SearchSettings>) =>
  request<SearchSettings>(`${base(ontologyKey)}/search-settings`, { method: 'PUT', body })

export const getJournalSettings = (ontologyKey: string) =>
  request<JournalSettings>(`${base(ontologyKey)}/journal-settings`)

/** An absent field stays as it is. Switching the journal off deletes every entry for good. */
export const updateJournalSettings = (ontologyKey: string, body: Partial<JournalSettings>) =>
  request<JournalSettings>(`${base(ontologyKey)}/journal-settings`, { method: 'PUT', body })

/** Managed + custom indices, in key order; disabled managed ones included. */
export const listSearchIndices = (ontologyKey: string) =>
  request<SearchIndexRecord[]>(`${base(ontologyKey)}/search-indices`)

export const getSearchIndex = (ontologyKey: string, key: string) =>
  request<SearchIndexRecord>(indexPath(ontologyKey, key))

/** Validation issues + cost estimate of a draft; never 422 for an invalid draft. */
export const previewSearchIndex = (ontologyKey: string, body: SearchIndexDraftInput) =>
  request<SearchIndexPreview>(`${base(ontologyKey)}/search-indices/preview`, {
    method: 'POST',
    body,
  })

export const createSearchIndex = (ontologyKey: string, body: SearchIndexDefinition) =>
  request<SearchIndexRecord>(`${base(ontologyKey)}/search-indices`, { method: 'POST', body })

export const updateSearchIndex = (ontologyKey: string, body: SearchIndexDefinition) =>
  request<SearchIndexRecord>(indexPath(ontologyKey, body.key), { method: 'PUT', body })

/** Without `cascade`, an index a lens includes → 409 CASCADE_REQUIRED. */
export const deleteSearchIndex = (ontologyKey: string, key: string, cascade = false) =>
  request<undefined>(
    `${indexPath(ontologyKey, key)}${buildQuery(cascade ? { cascade } : undefined)}`,
    { method: 'DELETE' },
  )

export const getSearchIndexStatus = (ontologyKey: string, key: string) =>
  request<IndexStatus>(`${indexPath(ontologyKey, key)}/status`)

/** Starts new generations for the enabled representations (202). */
export const rebuildSearchIndex = (ontologyKey: string, key: string) =>
  request<IndexStatus>(`${indexPath(ontologyKey, key)}/rebuild`, { method: 'POST' })

/* ------------------------------- Studio helper ------------------------------ */

/** A Studio helper message: the shared body, plus what the page has in view. */
export interface StudioChatRequest extends ChatRequest {
  focus?: Focus
  /** The open agent editor's unsaved values, with its draft version. */
  draft?: { target: DraftTarget; version: number; fields: Record<string, unknown> }
}

/** One message to the Studio helper; without `threadId` it starts a new thread. */
export const studioChat = (
  ontologyKey: string,
  body: StudioChatRequest,
  onEvent: (event: SharedEvent | ToolEvent<'studio'>) => void,
  signal: AbortSignal,
) => postChat(assistantPath({ ontologyKey, lensKey: null }, 'studio'), body, toolCallReader('studio'), onEvent, signal)

/** Check a schema proposal against the current design; writes nothing. */
export const checkProposal = (ontologyKey: string, proposal: Proposal) =>
  request<ProposalCheck>(`${base(ontologyKey)}/proposals/check`, { method: 'POST', body: { proposal } })

/**
 * Apply a checked proposal to the design revision its check ran on: every
 * step or none. 409 RESOURCE_CONFLICT with `details.code` DESIGN_CHANGED
 * (`details.current`) or PROPOSAL_REFUSED (`details.check`).
 */
export const applyProposal = (ontologyKey: string, proposal: Proposal, expected: DesignRevision) =>
  request<Receipt>(`${base(ontologyKey)}/proposals/apply`, { method: 'POST', body: { proposal, expected } })
