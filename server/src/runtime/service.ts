/**
 * Runtime service: schema introspection through a lens, and the entity
 * instance lifecycle with the validating write pipeline. REST and the
 * runtime MCP server are two entrances to these same functions, so no rule
 * may live in a router.
 *
 * The two contractual properties of the write pipeline
 * (`docs/architecture.md#request-lifecycle`):
 *
 * - ALL errors are collected — one rejected write names every offending
 *   field at once in `details.fields`.
 * - Writes validate against the LENS; defaults come from the FULL schema
 *   (`docs/capabilities/instance-data.md#validation`). A hidden property with a default is
 *   applied; a hidden property in the payload is an unknown property.
 *
 * The seven write functions take the ruleset key of a ruleset mount as
 * their last argument; null on the plain lens mount. On a ruleset call
 * they consult the write guard (`anchorGuard.ts`) before the write.
 *
 * Six of them (entity and relation create, update, delete) compose their
 * write through a pure `prepare…` (`prepare.ts`), then run what reads
 * storage here: load schema → guard → `prepare…` → reads and checks →
 * search plan → store call. Everything after the schema load runs in one
 * transaction checked against the design revision the schema was loaded
 * with (`designWrite.ts`): a design change in between makes the write
 * reload and run again, never commit against the old design.
 */

import { randomUUID } from "node:crypto";

import { CoercionError, assertNoNulCharacter, coerceValue, valueToText } from "../core/dataTypes.js";
import { SEARCH_STEP_FIELDS, type StepConfig } from "../core/ai.js";
import { getEmbeddingProvider } from "../core/embedding.js";
import { ConflictError, IdentityTakenError, NotFoundError, PairTakenError, ValidationError } from "../core/exceptions.js";
import { SYSTEM_PROPERTIES, getReturnVariables, parseAndValidate } from "../core/oql/index.js";
import type { RuntimeStore } from "../core/ports.js";
import type { ParentEnd, PropertyDef } from "../core/schemas.js";
import { planSearchWrite } from "../core/searchDependencies.js";
import { AnchorGuard } from "./anchorGuard.js";
import { cpIndexOf, cpLength, cpSlice, countOccurrences } from "./codePoints.js";
import { writeWithDesign } from "./designWrite.js";
import { IDENTITY_FIELD } from "./identity.js";
import {
  identityPropertiesOfType,
  prepareCreateEntity,
  prepareCreateRelation,
  prepareDeleteEntity,
  prepareDeleteRelation,
  prepareUpdateEntity,
  prepareUpdateRelation,
  scopedEntityType,
  scopedRelationType,
  touchesIdentity,
  updatedIdentity,
  type FieldErrors,
  type ParentRelationInput,
} from "./prepare.js";
import { isQueryPath } from "./queryPaths.js";
import {
  loadSchema,
  type EntityTypeDef,
  type LoadedSchema,
  type RelationTypeDef,
  type SchemaCacheValue,
} from "./schemaCache.js";

import {
  docLengthKey,
  stubDocumentProperties,
  filterEntityProperties,
  filterRelationProperties,
  applyFieldProjection,
  parseFilterConditions,
  ENTITY_ALWAYS_FIELDS,
  ENTITY_NEIGHBOR_ALWAYS_FIELDS,
  RELATION_ALWAYS_FIELDS,
} from "./readHelpers.js";
import { searchEntities, type EntitySearchRequest } from "./search/entitySearch.js";

export { parseFilters, parseFilterConditions, docLengthKey } from "./readHelpers.js";
export { searchIndexCatalog } from "./search/indexSearch.js";
export { searchEntities } from "./search/entitySearch.js";
export { searchPassages } from "./search/passageSearch.js";
export { listSearchProfiles, runSearchProfile } from "./search/searchProfile.js";

type Row = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Parent relations
// ---------------------------------------------------------------------------

/** The refusal of an entity delete while the entity still has children.
 * It names no type, id or count, so a lens hiding the children reveals
 * only that one exists. */
export const HAS_CHILDREN_MESSAGE = "This entity has children; delete them first";

/** The refusal of an entity delete while a relation of a type the lens
 * hides is attached to it: the delete would remove that relation unseen.
 * It names no type, id or count. */
export const HIDDEN_RELATIONS_MESSAGE =
  "This entity has relations this lens does not show; it can only be deleted through a lens that shows them";

/** The relation types the lens hides that an entity of `entityTypeKey`
 * can take part in, as the readings of `RuntimeStore.hasChildren`: one
 * for the source end, one for the target end; empty ones left out. */
function hiddenRelationEnds(loaded: LoadedSchema, entityTypeKey: string): Record<string, ParentEnd>[] {
  const asSource: Record<string, ParentEnd> = {};
  const asTarget: Record<string, ParentEnd> = {};
  for (const rt of Object.values(loaded.full.relationTypes)) {
    if (rt.key in loaded.scoped.relationTypes) continue;
    if (rt.fromEntityTypeKey === entityTypeKey) asSource[rt.key] = "source";
    if (rt.toEntityTypeKey === entityTypeKey) asTarget[rt.key] = "target";
  }
  return [asSource, asTarget].filter((ends) => Object.keys(ends).length > 0);
}

/** Whether a relation of a type the lens hides is attached to the entity,
 * at either end. No read when the lens hides none its type takes part in. */
export async function hasHiddenRelations(
  loaded: LoadedSchema,
  entityTypeKey: string,
  entityId: string,
  store: RuntimeStore,
): Promise<boolean> {
  for (const ends of hiddenRelationEnds(loaded, entityTypeKey)) {
    if (await store.hasChildren(entityId, ends)) return true;
  }
  return false;
}

/** Every parent relation of the FULL schema, as relation type key →
 * parent end: the parent rules hold across all of them, whatever the
 * lens shows. Empty when the ontology flags none. */
export function parentReadings(schema: SchemaCacheValue): Record<string, ParentEnd> {
  const readings: Record<string, ParentEnd> = {};
  for (const rt of Object.values(schema.relationTypes)) {
    if (rt.parent !== null) {
      readings[rt.key] = rt.parent;
    }
  }
  return readings;
}

// ---------------------------------------------------------------------------
// Document properties (stub read model)
// ---------------------------------------------------------------------------

/** How `_identity` filters: as a `string` property. */
const IDENTITY_FILTER_DEF: PropertyDef = {
  key: IDENTITY_FIELD,
  displayName: IDENTITY_FIELD,
  description: null,
  dataType: "string",
  required: false,
  defaultValue: null,
};

const SYSTEM_SORT_FIELDS: Record<string, string> = {
  createdAt: "_createdAt",
  updatedAt: "_updatedAt",
  _createdAt: "_createdAt",
  _updatedAt: "_updatedAt",
};

/** Accept any scoped property key plus the timestamps — by their system
 * names or their underscore-less aliases (which exist only for sorting) —
 * and, with `identity`, `_identity`. */
export function validateSortField(
  sort: string,
  propertyDefs: Record<string, PropertyDef>,
  identity = false,
): string {
  const system = SYSTEM_SORT_FIELDS[sort];
  if (system !== undefined) {
    return system;
  }
  if (identity && sort === IDENTITY_FIELD) {
    return IDENTITY_FIELD;
  }
  if (sort in propertyDefs) {
    return sort;
  }
  if (isQueryPath(sort)) {
    throw new ValidationError("Sorting by query paths is not supported", {
      fields: { sort: `'${sort}' is a query path; sorting by query paths is not supported` },
    });
  }
  throw new ValidationError(`Invalid sort field: '${sort}'`, {
    fields: { sort: `'${sort}' is not a valid sort field` },
  });
}

// ---------------------------------------------------------------------------
// Schema introspection (from the cache)
// ---------------------------------------------------------------------------

function propertyToExport(p: PropertyDef): Row {
  return {
    key: p.key,
    displayName: p.displayName,
    description: p.description,
    dataType: p.dataType,
    required: p.required,
    defaultValue: p.defaultValue,
  };
}

function entityTypeDefToExport(etDef: EntityTypeDef): Row {
  return {
    key: etDef.key,
    displayName: etDef.displayName,
    description: etDef.description,
    nameProperty: etDef.nameProperty,
    identityProperties: etDef.identityProperties,
    properties: Object.values(etDef.properties).map(propertyToExport),
  };
}

function relationTypeDefToExport(rtDef: RelationTypeDef): Row {
  return {
    key: rtDef.key,
    displayName: rtDef.displayName,
    description: rtDef.description,
    fromEntityTypeKey: rtDef.fromEntityTypeKey,
    toEntityTypeKey: rtDef.toEntityTypeKey,
    parent: rtDef.parent,
    onePerPair: rtDef.onePerPair,
    properties: Object.values(rtDef.properties).map(propertyToExport),
  };
}

/** The whole scoped schema in one response. */
export async function getLensSchema(lensKey: string, store: RuntimeStore): Promise<Row> {
  const loaded = await loadSchema(lensKey, store);
  const cache = loaded.scoped;
  return {
    lens: {
      key: cache.lensKey,
      name: cache.lensName,
      description: cache.lensDescription,
    },
    entityTypes: Object.values(cache.entityTypes).map(entityTypeDefToExport),
    relationTypes: Object.values(cache.relationTypes).map(relationTypeDefToExport),
  };
}

export async function listEntityTypes(lensKey: string, store: RuntimeStore): Promise<Row[]> {
  const loaded = await loadSchema(lensKey, store);
  return Object.values(loaded.scoped.entityTypes).map(entityTypeDefToExport);
}

/** Out-of-scope reads answer not-found, indistinguishably from nonexistent. */
export async function getEntityType(
  lensKey: string,
  key: string,
  store: RuntimeStore,
): Promise<Row> {
  const loaded = await loadSchema(lensKey, store);
  const etDef = loaded.scoped.entityTypes[key];
  if (etDef === undefined) {
    throw new NotFoundError(`Entity type '${key}' not found`);
  }
  return entityTypeDefToExport(etDef);
}

export async function listRelationTypes(
  lensKey: string,
  store: RuntimeStore,
): Promise<Row[]> {
  const loaded = await loadSchema(lensKey, store);
  return Object.values(loaded.scoped.relationTypes).map(relationTypeDefToExport);
}

export async function getRelationType(
  lensKey: string,
  key: string,
  store: RuntimeStore,
): Promise<Row> {
  const loaded = await loadSchema(lensKey, store);
  const rtDef = loaded.scoped.relationTypes[key];
  if (rtDef === undefined) {
    throw new NotFoundError(`Relation type '${key}' not found`);
  }
  return relationTypeDefToExport(rtDef);
}

// ---------------------------------------------------------------------------
// Entity instance CRUD
// ---------------------------------------------------------------------------

/** An end filter no entity can match: an identity that names none. */
const NO_ENTITY = "no-entity";

export interface PaginatedResult {
  items: Row[];
  total: number;
  limit: number;
  offset: number;
}

/** A relation end, or a create's parent, by its role. */
export type EndRole = "The source end" | "The target end" | "The parent";

/**
 * The fault of an end of the wrong type, for the immediate write and the
 * commit's `endpoint_type` alike. It names no actual type: a lens may hide
 * it.
 */
export function endpointTypeMessage(role: EndRole, relationType: string): string {
  return `${role} does not have the type relation type '${relationType}' requires`;
}

const END_ROLES = { Source: "The source end", Target: "The target end", Parent: "The parent" } as const;

/**
 * The endpoint check of a relation write: the entity exists and has the
 * declared type, against the FULL schema, not the lens, so a narrow lens
 * cannot create an edge that is invalid under a wider one. The defs
 * passed along describe the declared type — the row decoder's best guide
 * for the entity the id is expected to name. Null when the end is fine.
 */
async function endpointError(
  store: RuntimeStore,
  fullSchema: SchemaCacheValue,
  entityId: string,
  expectedType: string,
  relationType: string,
  label: "Source" | "Target" | "Parent",
): Promise<string | null> {
  const entity = await store.getEntityById(entityId, fullSchema.entityTypes[expectedType]?.properties ?? {});
  if (entity === null) {
    return `${label} entity '${entityId}' not found`;
  }
  if (entity._entityTypeKey !== expectedType) {
    return endpointTypeMessage(END_ROLES[label], relationType);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Entity identity
// ---------------------------------------------------------------------------

/**
 * The id of the entity of a type that has `identity`, through the lens:
 * null when the lens does not show the type or its whole identity, or no
 * entity has it. Exact match: no trimming, no case folding.
 */
export async function entityIdOfIdentity(
  loaded: LoadedSchema,
  entityTypeKey: string,
  identity: string,
  store: RuntimeStore,
): Promise<string | null> {
  if ((loaded.scoped.entityTypes[entityTypeKey]?.identityProperties ?? null) === null) return null;
  const entity = await store.getEntityByIdentity(entityTypeKey, identity);
  return entity === null ? null : (entity._id as string);
}

/** The not-found of an identity address. */
function identityNotFound(identity: string): NotFoundError {
  return new NotFoundError(`Entity '${identity}' not found`);
}

/**
 * The id an identity route addresses (`/entities/{type}/identity/{identity}`):
 * a type the lens does not show is not found, as on the id route, and so
 * is an identity no entity has, or one the lens does not show whole.
 */
export async function resolveEntityIdentity(
  lensKey: string,
  entityTypeKey: string,
  identity: string,
  store: RuntimeStore,
): Promise<string> {
  const loaded = await loadSchema(lensKey, store);
  scopedEntityType(loaded, entityTypeKey);
  const id = await entityIdOfIdentity(loaded, entityTypeKey, identity, store);
  if (id === null) throw identityNotFound(identity);
  return id;
}

/** The fault of a reference given both by id and by identity, or by
 * neither, under both fields of the pair. */
export function exactlyOneFault(errors: FieldErrors, idField: string, identityField: string): void {
  const message = `Give exactly one of ${idField.split(".").pop()} and ${identityField.split(".").pop()}`;
  errors[idField] = message;
  errors[identityField] = message;
}

/** Whether exactly one of an id and an identity is given. */
export function exactlyOne(id: string | null | undefined, identity: string | null | undefined): boolean {
  return (id === null || id === undefined) !== (identity === null || identity === undefined);
}

/**
 * The refusal of an identity another entity of the type holds, checked
 * before a write that gives `entityId` the identity: `IDENTITY_TAKEN`,
 * naming the identity and the type's identity properties, never the
 * other entity. The unique constraint catches a concurrent write
 * (`claimed`).
 */
export async function claimIdentity(
  loaded: LoadedSchema,
  store: RuntimeStore,
  entityTypeKey: string,
  entityId: string,
  identity: string | null | undefined,
): Promise<void> {
  if (identity === null || identity === undefined) return;
  const holder = await store.getEntityByIdentity(entityTypeKey, identity);
  if (holder !== null && holder._id !== entityId) {
    throw new IdentityTakenError(entityTypeKey, identity, identityKeys(loaded, entityTypeKey));
  }
}

/** The identity property keys of a type, from the full schema. */
function identityKeys(loaded: LoadedSchema, entityTypeKey: string): string[] {
  return (identityPropertiesOfType(loaded, entityTypeKey) ?? []).map((property) => property.key);
}

/** A store write that gives an entity an identity: a concurrent write
 * that took it first answers as the pre-check would have
 * (`claimIdentity`). */
export async function claimed<T>(loaded: LoadedSchema, entityTypeKey: string, write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    if (error instanceof IdentityTakenError) {
      throw error.withIdentityProperties(identityKeys(loaded, entityTypeKey));
    }
    throw error;
  }
}

/** The parent relation of a create as a caller names it: the parent by
 * id or by identity, exactly one. */
export interface ParentRelationRequest {
  type: string;
  parentId?: string | null | undefined;
  parentIdentity?: string | null | undefined;
  properties?: Row | undefined;
}

/**
 * The parent relation of a create with its parent as an id
 * (`ParentRelationInput`), its faults added to `errors`: both or neither
 * of `parentId` and `parentIdentity` under both; an identity no entity of
 * the parent end's type has, through the lens, under `parentIdentity`, as
 * a parent id that is not found. `resolved` is false when the parent end
 * is not to be checked further.
 */
export async function resolveParentRelation(
  loaded: LoadedSchema,
  request: ParentRelationRequest | null,
  store: RuntimeStore,
  errors: FieldErrors,
): Promise<{ input: ParentRelationInput | null; resolved: boolean }> {
  if (request === null) return { input: null, resolved: true };
  const { parentId, parentIdentity, ...rest } = request;
  if (!exactlyOne(parentId, parentIdentity)) {
    exactlyOneFault(errors, "parentRelation.parentId", "parentRelation.parentIdentity");
    return { input: { ...rest, parentId: "" }, resolved: false };
  }
  if (parentId !== null && parentId !== undefined) {
    return { input: { ...rest, parentId }, resolved: true };
  }
  const rt = loaded.full.relationTypes[request.type];
  const parentType =
    rt === undefined || rt.parent === null ? null : rt.parent === "source" ? rt.fromEntityTypeKey : rt.toEntityTypeKey;
  const id = parentType === null ? null : await entityIdOfIdentity(loaded, parentType, parentIdentity!, store);
  if (id === null) {
    // A relation type that is no parent relation is reported on `type`.
    if (parentType !== null) errors["parentRelation.parentIdentity"] = `Parent entity '${parentIdentity}' not found`;
    return { input: { ...rest, parentId: "" }, resolved: false };
  }
  return { input: { ...rest, parentId: id }, resolved: true };
}

/**
 * Create an entity (`prepareCreateEntity`): validate against the SCOPED
 * properties, apply defaults from the FULL schema, maintain document
 * length bookkeeping, filter the response to the lens.
 *
 * With `parentRelation`, the entity is created together with the relation
 * that names its parent: one 422 carries the faults of both, and both rows
 * are written in one transaction. Its parent end is checked here as a
 * relation create checks its ends (`endpointError`), under
 * `parentRelation.parentId`, or under `parentRelation.parentIdentity` when
 * the parent is named by identity (`resolveParentRelation`). The response
 * is the entity alone, as without it. Through a ruleset with an anchor, an
 * entity of the anchor's hierarchy must name a covered parent this way
 * (`AnchorGuard.checkCreate`); its faults join the others.
 *
 * The entity's identity, when its type has one, is built from the values
 * as stored; once every other fault is clear, an identity another entity
 * holds refuses the create (`claimIdentity`). A create never updates.
 */
export async function createEntity(
  lensKey: string,
  entityTypeKey: string,
  body: Row,
  store: RuntimeStore,
  parentRelation: ParentRelationRequest | null = null,
  rulesetKey: string | null = null,
): Promise<Row> {
  const ids = { entityId: randomUUID(), relationId: randomUUID() };
  return writeWithDesign(lensKey, store, async (tx, loaded, search) => {
    const scopedEt = scopedEntityType(loaded, entityTypeKey);
    const guard = await AnchorGuard.open(rulesetKey, loaded, tx);

    const parentFaults: FieldErrors = {};
    const parent = await resolveParentRelation(loaded, parentRelation, tx, parentFaults);
    const { errors, write } = prepareCreateEntity(loaded, entityTypeKey, body, parent.input, ids);
    Object.assign(errors, parentFaults);
    if (write.parent !== null && parent.resolved) {
      const { parentId, parentType } = write.parent;
      const parentError = await endpointError(tx, loaded.full, parentId, parentType, write.parent.relation.relationTypeKey, "Parent");
      if (parentError !== null) {
        errors["parentRelation.parentId"] = parentError;
      }
    }
    if (parent.resolved) {
      await guard?.checkCreate(entityTypeKey, parent.input, errors);
    }
    if (Object.keys(errors).length > 0) {
      throw new ValidationError("Instance validation failed", { fields: errors });
    }

    const e = write.entity;
    await claimIdentity(loaded, tx, e.entityTypeKey, e.entityId, e.identity);
    const entitySearch = planSearchWrite(search.dependencies, e.change);
    if (write.parent === null) {
      const entity = await claimed(
        loaded,
        e.entityTypeKey,
        tx.createEntity(e.entityTypeKey, e.entityId, e.properties, e.propertyDefs, entitySearch, e.identity),
      );
      return filterEntityProperties(entity, scopedEt);
    }

    const r = write.parent.relation;
    const { entity } = await claimed(
      loaded,
      e.entityTypeKey,
      tx.createEntityWithParent(
        {
          entityTypeKey: e.entityTypeKey,
          entityId: e.entityId,
          properties: e.properties,
          propertyDefs: e.propertyDefs,
          search: entitySearch,
          identity: e.identity,
        },
        {
          relationTypeKey: r.relationTypeKey,
          relationId: r.relationId,
          fromEntityId: r.fromEntityId,
          toEntityId: r.toEntityId,
          properties: r.properties,
          propertyDefs: r.propertyDefs,
          search: planSearchWrite(search.dependencies, r.change),
        },
      ),
    );
    return filterEntityProperties(entity, scopedEt);
  });
}

export async function listEntities(
  lensKey: string,
  entityTypeKey: string,
  limit: number,
  offset: number,
  sort: string,
  order: string,
  q: string | null,
  filters: Record<string, string>,
  store: RuntimeStore,
  fields?: string[] | null,
): Promise<PaginatedResult> {
  const loaded = await loadSchema(lensKey, store);
  const scopedEt = loaded.scoped.entityTypes[entityTypeKey];
  if (scopedEt === undefined) {
    throw new NotFoundError(`Entity type '${entityTypeKey}' not found`);
  }

  // The free-text term crosses the port as-is, so it carries the same
  // NUL rejection stored strings do.
  if (q !== null) {
    try {
      assertNoNulCharacter(q, "q");
    } catch (error) {
      if (!(error instanceof CoercionError)) throw error;
      throw new ValidationError(error.message);
    }
  }

  // The free-text term matches over in-scope string properties; when there
  // are none it is silently ignored (the adapter adds no clause).
  const stringProps = Object.values(scopedEt.properties)
    .filter((p) => p.dataType === "string")
    .map((p) => p.key);

  // `_identity` sorts and filters as a string property where the lens
  // shows the type's identity.
  const identity = scopedEt.identityProperties !== null;
  const sortField = validateSortField(sort, scopedEt.properties, identity);
  const filterDefs = identity ? { ...scopedEt.properties, [IDENTITY_FIELD]: IDENTITY_FILTER_DEF } : scopedEt.properties;
  const conditions = parseFilterConditions(filters, filterDefs, entityTypeKey, {
    pathSchema: loaded.scoped,
  });

  const [rawItems, total] = await store.listEntities(
    entityTypeKey,
    scopedEt.properties,
    conditions,
    q,
    stringProps,
    sortField,
    order,
    limit,
    offset,
  );

  let items = rawItems.map((e) => filterEntityProperties(e, scopedEt, fields));
  if (fields !== null && fields !== undefined) {
    items = items.map((e) => applyFieldProjection(e, fields, ENTITY_ALWAYS_FIELDS));
  }

  return { items, total, limit, offset };
}

export async function getEntity(
  lensKey: string,
  entityTypeKey: string,
  entityId: string,
  store: RuntimeStore,
  fields?: string[] | null,
): Promise<Row> {
  const loaded = await loadSchema(lensKey, store);
  const scopedEt = loaded.scoped.entityTypes[entityTypeKey];
  if (scopedEt === undefined) {
    throw new NotFoundError(`Entity type '${entityTypeKey}' not found`);
  }

  const entity = await store.getEntity(entityTypeKey, entityId);
  if (entity === null) {
    throw new NotFoundError(`Entity '${entityId}' not found`);
  }

  const filtered = filterEntityProperties(entity, scopedEt, fields);
  return applyFieldProjection(filtered, fields, ENTITY_ALWAYS_FIELDS);
}

/** One step of an entity's path. `name` is the value of the type's name
 * property; null when it is unset or the lens hides it. `identity` is the
 * entity's identity; null when its type has none or the lens hides it. */
export interface PathStep {
  type: string;
  id: string;
  identity: string | null;
  name: string | null;
}

/**
 * The entity's path through the lens: root first, ending with the entity.
 * The walk follows only the parent relations the lens shows, and the lens
 * cuts it again at the nearest ancestor whose type it hides: the path
 * starts below a hidden parent relation or a hidden ancestor and never
 * names either. A root's path is itself alone. A hidden type or an unknown
 * entity is not found, as `getEntity`.
 *
 * On data the accepted race left with two parents the walk is no chain:
 * the path then lists every visible ancestor the walk reaches, in the
 * walk's deterministic order reversed, and reports no error.
 *
 * Two statements: the walk, then one batch read for the names.
 */
export async function getPath(
  lensKey: string,
  entityTypeKey: string,
  entityId: string,
  store: RuntimeStore,
): Promise<PathStep[]> {
  const loaded = await loadSchema(lensKey, store);
  const visibleTypes = loaded.scoped.entityTypes;
  if (!(entityTypeKey in visibleTypes)) {
    throw new NotFoundError(`Entity type '${entityTypeKey}' not found`);
  }

  // The walk follows only the parent relations the lens shows, so it ends
  // at the first step over one it hides. Nearest first: keep the
  // ancestors below the first one of a hidden type.
  const ancestors = await store.getAncestors(entityId, parentReadings(loaded.scoped));
  const hidden = ancestors.findIndex((ancestor) => !(ancestor.type in visibleTypes));
  const visible = hidden === -1 ? ancestors : ancestors.slice(0, hidden);
  const steps = [...visible.reverse(), { type: entityTypeKey, id: entityId }];

  // The name property is a string, which decodes without definitions.
  const rows = await store.getEntitiesByIds(steps.map((step) => step.id), {});
  const entity = rows[entityId];
  if (entity === undefined || entity._entityTypeKey !== entityTypeKey) {
    throw new NotFoundError(`Entity '${entityId}' not found`);
  }

  return steps.map((step) => {
    const nameProperty = visibleTypes[step.type]?.nameProperty ?? null;
    const value = nameProperty === null ? undefined : rows[step.id]?.[nameProperty];
    const identity = (visibleTypes[step.type]?.identityProperties ?? null) === null ? undefined : rows[step.id]?._identity;
    return {
      type: step.type,
      id: step.id,
      identity: typeof identity === "string" ? identity : null,
      name: typeof value === "string" ? value : null,
    };
  });
}

/**
 * Partial update (`prepareUpdateEntity`): validate against the scoped
 * properties, NO default re-application. Null removes an optional property
 * (and is rejected on a required one); a payload that changes nothing
 * returns the current state without advancing `_updatedAt`. Through a
 * ruleset with an anchor, an entity of the anchor's hierarchy outside the
 * anchor's subtree is refused on `entityId`.
 *
 * An update that sets an identity property locks the entity, then rebuilds
 * the identity from the stored values with the update over them
 * (`updatedIdentity`): a rename,
 * under the create's checks. The old identity names nothing from then on.
 */
export async function updateEntity(
  lensKey: string,
  entityTypeKey: string,
  entityId: string,
  body: Row,
  store: RuntimeStore,
  rulesetKey: string | null = null,
): Promise<Row> {
  return writeWithDesign(lensKey, store, async (tx, loaded, search) => {
    const scopedEt = scopedEntityType(loaded, entityTypeKey);
    const guard = await AnchorGuard.open(rulesetKey, loaded, tx);

    const { errors, write } = prepareUpdateEntity(loaded, entityTypeKey, entityId, body);
    const outside = (await guard?.entityError(entityTypeKey, entityId)) ?? null;
    if (outside !== null) {
      errors.entityId = outside;
    }
    let identity: string | undefined;
    if (
      write !== null &&
      Object.keys(errors).length === 0 &&
      touchesIdentity(identityPropertiesOfType(loaded, entityTypeKey), write)
    ) {
      // Locked until the write: a concurrent update of another identity
      // property waits, and then builds on this one's values.
      await tx.lockTargets([entityId], {});
      const stored = await tx.getEntity(entityTypeKey, entityId);
      if (stored === null) {
        throw new NotFoundError(`Entity '${entityId}' not found`);
      }
      identity = updatedIdentity(loaded, entityTypeKey, stored, write, errors);
    }
    if (Object.keys(errors).length > 0) {
      throw new ValidationError("Instance validation failed", { fields: errors });
    }

    await claimIdentity(loaded, tx, entityTypeKey, entityId, identity);
    const entity =
      write === null
        ? await tx.getEntity(entityTypeKey, entityId)
        : await claimed(
            loaded,
            entityTypeKey,
            tx.updateEntity(
              write.entityTypeKey,
              write.entityId,
              write.setProperties,
              write.removeProperties,
              write.propertyDefs,
              planSearchWrite(search.dependencies, write.change),
              identity,
            ),
          );
    if (entity === null) {
      throw new NotFoundError(`Entity '${entityId}' not found`);
    }

    return filterEntityProperties(entity, scopedEt);
  });
}

/**
 * Delete an entity, every relation attached to it in either direction, and
 * its search data. Wherever the ontology flags a parent relation, only a
 * leaf may go: an entity with children over any parent relation of the
 * full schema is refused (409), through every lens, before the delete. An
 * entity with a relation attached of a type the lens hides is refused too
 * (409, `HIDDEN_RELATIONS_MESSAGE`): a lens never removes what it does not
 * show. Through a ruleset with an anchor the guard refuses first
 * (`AnchorGuard.checkDelete`): outside the anchor's subtree, then the
 * anchor of any ruleset (422 on `entityId`); "has children", then the
 * hidden relations, come last.
 */
export async function deleteEntity(
  lensKey: string,
  entityTypeKey: string,
  entityId: string,
  store: RuntimeStore,
  rulesetKey: string | null = null,
): Promise<void> {
  await writeWithDesign(lensKey, store, async (tx, loaded, search) => {
    scopedEntityType(loaded, entityTypeKey);
    const guard = await AnchorGuard.open(rulesetKey, loaded, tx);

    const write = prepareDeleteEntity(loaded, entityTypeKey, entityId);
    const readings = parentReadings(loaded.full);
    const flagged = Object.keys(readings).length > 0;
    const hidesRelations = hiddenRelationEnds(loaded, entityTypeKey).length > 0;
    // A missing entity stays not-found, whatever its id has attached.
    if ((flagged || hidesRelations) && (await tx.getEntity(entityTypeKey, entityId)) === null) {
      throw new NotFoundError(`Entity '${entityId}' not found`);
    }
    await guard?.checkDelete(entityTypeKey, entityId);
    if (flagged && (await tx.hasChildren(entityId, readings))) {
      throw new ConflictError(HAS_CHILDREN_MESSAGE);
    }
    if (await hasHiddenRelations(loaded, entityTypeKey, entityId, tx)) {
      throw new ConflictError(HIDDEN_RELATIONS_MESSAGE);
    }

    const deleted = await tx.deleteEntity(write.entityTypeKey, write.entityId, planSearchWrite(search.dependencies, write.change));
    if (!deleted) {
      throw new NotFoundError(`Entity '${entityId}' not found`);
    }
  });
}

// ---------------------------------------------------------------------------
// Document properties: chunk sync, slice read, partial writes
// ---------------------------------------------------------------------------

/**
 * Resolve a scoped document property and return its current value plus the
 * loaded schema. Raises NotFoundError for unknown/out-of-scope types or
 * properties, non-document properties, and missing entities. An unset value
 * reads as "".
 */
async function loadDocumentValue(
  lensKey: string,
  entityTypeKey: string,
  entityId: string,
  propertyKey: string,
  store: RuntimeStore,
): Promise<string> {
  const loaded = await loadSchema(lensKey, store);
  return documentValue(loaded, entityTypeKey, entityId, propertyKey, store);
}

/** The current value of a scoped document property, read through `store`
 * (`loadDocumentValue`). */
async function documentValue(
  loaded: LoadedSchema,
  entityTypeKey: string,
  entityId: string,
  propertyKey: string,
  store: RuntimeStore,
): Promise<string> {
  const scopedEt = loaded.scoped.entityTypes[entityTypeKey];
  if (scopedEt === undefined) {
    throw new NotFoundError(`Entity type '${entityTypeKey}' not found`);
  }

  const propDef = scopedEt.properties[propertyKey];
  if (propDef === undefined || propDef.dataType !== "document") {
    throw new NotFoundError(
      `Document property '${propertyKey}' not found on entity type '${entityTypeKey}'`,
    );
  }

  const entity = await store.getEntity(entityTypeKey, entityId);
  if (entity === null) {
    throw new NotFoundError(`Entity '${entityId}' not found`);
  }

  const value = entity[propertyKey];
  return typeof value === "string" ? value : "";
}

/**
 * Read (a slice of) a document property value. `offset`/`limit` are
 * character-based (code points); without them the full document is
 * returned. Slicing is forgiving: past-end offsets yield empty content,
 * over-long limits are truncated.
 */
export async function getDocument(
  lensKey: string,
  entityTypeKey: string,
  entityId: string,
  propertyKey: string,
  offset: number,
  limit: number | null,
  store: RuntimeStore,
): Promise<Row> {
  const value = await loadDocumentValue(
    lensKey,
    entityTypeKey,
    entityId,
    propertyKey,
    store,
  );

  return documentSlice(propertyKey, value, offset, limit);
}

/** A document's text as the document read answers it: the slice from
 * `offset`, `limit` characters long (code points) or to the end, with its
 * length and the whole text's. Past-end offsets yield empty content. */
export function documentSlice(propertyKey: string, value: string, offset: number, limit: number | null): Row {
  const content = limit === null ? cpSlice(value, offset) : cpSlice(value, offset, offset + limit);
  return {
    propertyKey,
    content,
    offset,
    length: cpLength(content),
    totalLength: cpLength(value),
  };
}

/** One partial-write operation on a document property. `str_replace` needs
 * `oldString`/`newString`; `replace_range` needs `offset`/`length`/`content`
 * (plus optional `expect` as a guard against stale offsets). Per-op field
 * validation happens in the service, not in the request schema. */
export interface DocumentEditBody {
  op: "str_replace" | "replace_range";
  oldString?: string | null | undefined;
  newString?: string | null | undefined;
  replaceAll?: boolean | undefined;
  offset?: number | null | undefined;
  length?: number | null | undefined;
  content?: string | null | undefined;
  expect?: string | null | undefined;
}

// Characters returned around an edit so callers can verify without re-reading.
const EDIT_CONTEXT_CHARS = 200;

/** Returns [newValue, editOffset, editLength, replacements]. */
function applyStrReplace(value: string, body: DocumentEditBody): [string, number, number, number] {
  const old = body.oldString ?? null;
  const replacement = body.newString ?? null;
  if (!old) {
    throw new ValidationError("oldString must be a non-empty string");
  }
  if (replacement === null) {
    throw new ValidationError("newString is required for str_replace");
  }
  if (old === replacement) {
    throw new ValidationError("newString must differ from oldString");
  }

  const count = countOccurrences(value, old);
  if (count === 0) {
    throw new ValidationError("oldString not found in document");
  }
  if (count > 1 && !body.replaceAll) {
    throw new ValidationError(
      `oldString matches ${count} times — provide a longer, unique string ` +
        "or set replaceAll to true",
    );
  }

  const first = cpIndexOf(value, old);
  if (body.replaceAll) {
    return [value.replaceAll(old, replacement), first, cpLength(replacement), count];
  }
  const firstUnits = value.indexOf(old);
  return [
    value.slice(0, firstUnits) + replacement + value.slice(firstUnits + old.length),
    first,
    cpLength(replacement),
    1,
  ];
}

/** Returns [newValue, editOffset, editLength, replacements]. */
function applyReplaceRange(
  value: string,
  body: DocumentEditBody,
): [string, number, number, number] {
  const offset = body.offset ?? null;
  const length = body.length ?? null;
  const content = body.content ?? null;
  if (offset === null || length === null || content === null) {
    throw new ValidationError("replace_range requires offset, length, and content");
  }
  if (offset < 0 || length < 0) {
    throw new ValidationError("offset and length must be >= 0");
  }
  const total = cpLength(value);
  if (offset > total) {
    throw new ValidationError(`offset ${offset} is beyond the document end (${total} chars)`);
  }
  if (offset + length > total) {
    throw new ValidationError(
      `range [${offset}, ${offset + length}) exceeds the document end (${total} chars)`,
    );
  }
  const expect = body.expect ?? null;
  if (expect !== null && cpSlice(value, offset, offset + length) !== expect) {
    throw new ConflictError(
      `expect mismatch at [${offset}, ${offset + length}) — the document ` +
        "changed since it was read; re-read before editing",
    );
  }
  return [
    cpSlice(value, 0, offset) + content + cpSlice(value, offset + length),
    offset,
    cpLength(content),
    1,
  ];
}

/**
 * One partial-write operation on a document's text, as the document edit
 * applies it: the new text, and the answer of the edit (the new length, the
 * edited range, the replacements and the context around the edit). Its
 * faults are the edit's: a 422 for a bad body or a miss, a 409 for an
 * `expect` mismatch.
 */
export function applyDocumentEdit(
  propertyKey: string,
  value: string,
  body: DocumentEditBody,
): { value: string; answer: Row } {
  const [newValue, offset, length, replacements] =
    body.op === "str_replace" ? applyStrReplace(value, body) : applyReplaceRange(value, body);
  const contextStart = Math.max(0, offset - EDIT_CONTEXT_CHARS);
  const contextEnd = Math.min(cpLength(newValue), offset + length + EDIT_CONTEXT_CHARS);
  return {
    value: newValue,
    answer: {
      propertyKey,
      totalLength: cpLength(newValue),
      editedRange: { offset, length },
      replacements,
      context: cpSlice(newValue, contextStart, contextEnd),
      contextOffset: contextStart,
    },
  };
}

/**
 * Apply one partial-write operation to a document property.
 *
 * `str_replace` swaps an exact, unique string (or all occurrences with
 * `replaceAll`); `replace_range` overwrites the character range
 * `[offset, offset+length)` with `content` (insert with length 0, append
 * at `offset == totalLength`). The changed value is persisted whole and the
 * property's search data follows: the search indices queue its passages.
 * Through a ruleset with an anchor, an entity of the anchor's hierarchy
 * outside the anchor's subtree is refused on `entityId`.
 */
export async function editDocument(
  lensKey: string,
  entityTypeKey: string,
  entityId: string,
  propertyKey: string,
  body: DocumentEditBody,
  store: RuntimeStore,
  rulesetKey: string | null = null,
): Promise<Row> {
  return writeWithDesign(lensKey, store, async (tx, loaded, search) => {
    const value = await documentValue(loaded, entityTypeKey, entityId, propertyKey, tx);
    await (await AnchorGuard.open(rulesetKey, loaded, tx))?.checkEntity(entityTypeKey, entityId);

    const edited = applyDocumentEdit(propertyKey, value, body);
    const setProps: Row = {
      [propertyKey]: edited.value,
      [docLengthKey(propertyKey)]: cpLength(edited.value),
    };
    const fullEt = loaded.full.entityTypes[entityTypeKey];
    const entity = await tx.updateEntity(
      entityTypeKey,
      entityId,
      setProps,
      [],
      fullEt?.properties ?? {},
      planSearchWrite(search.dependencies, {
        kind: "entityUpdated",
        entityType: entityTypeKey,
        entityId,
        changedKeys: [propertyKey],
      }),
    );
    if (entity === null) {
      throw new NotFoundError(`Entity '${entityId}' not found`);
    }
    return edited.answer;
  });
}

// ---------------------------------------------------------------------------
// Relation instance CRUD
// ---------------------------------------------------------------------------

/**
 * The parent rules for a new relation of a parent relation type, checked
 * once, here, against the cached FULL schema — across every parent
 * relation, whatever the lens shows. No adapter re-check and no lock: the
 * rare race of two concurrent writes is accepted. Faults join the other
 * field errors and never name the existing parent:
 *
 * - the child end already has a parent ("at most one parent");
 * - the parent end is the child or one of its descendants (a cycle; a
 *   self-loop is one), found as the child among the parent's ancestors.
 *
 * An end that already carries an endpoint error (not found, wrong type)
 * is not checked.
 */
async function checkParentRules(
  parentEnd: ParentEnd,
  fromEntityId: string,
  toEntityId: string,
  fullSchema: SchemaCacheValue,
  errors: Record<string, string>,
  store: RuntimeStore,
): Promise<void> {
  const [childField, childId, parentField, parentId] =
    parentEnd === "source"
      ? (["toEntityId", toEntityId, "fromEntityId", fromEntityId] as const)
      : (["fromEntityId", fromEntityId, "toEntityId", toEntityId] as const);
  const childFound = !(childField in errors);
  const parentFound = !(parentField in errors);
  const readings = parentReadings(fullSchema);

  if (childFound && (await store.getAncestors(childId, readings)).length > 0) {
    errors[childField] = `Entity '${childId}' already has a parent`;
  }
  if (childFound && parentFound) {
    const closesCycle =
      parentId === childId ||
      (await store.getAncestors(parentId, readings)).some((ancestor) => ancestor.id === childId);
    if (closesCycle) {
      errors[parentField] = `Entity '${parentId}' cannot be the parent: this would close a cycle`;
    }
  }
}

/** A relation's two ends as a caller names them: each by id or by
 * identity, exactly one of each pair. */
export interface RelationEnds {
  fromEntityId?: string | null | undefined;
  toEntityId?: string | null | undefined;
  fromEntityIdentity?: string | null | undefined;
  toEntityIdentity?: string | null | undefined;
}

/**
 * The ids of a relation's ends (`RelationEnds`), each end's faults added
 * to `errors`: both or neither of a pair under both of its fields; an
 * identity no entity of the end's declared type has, through the lens,
 * under its identity field, as an end id that is not found. A null id is
 * not to be checked further.
 */
async function resolveRelationEnds(
  loaded: LoadedSchema,
  relationTypeKey: string,
  ends: RelationEnds,
  store: RuntimeStore,
  errors: FieldErrors,
): Promise<{ fromEntityId: string | null; toEntityId: string | null }> {
  const rt = loaded.full.relationTypes[relationTypeKey];
  const resolve = async (end: "from" | "to"): Promise<string | null> => {
    const [idField, identityField, label] =
      end === "from"
        ? (["fromEntityId", "fromEntityIdentity", "Source"] as const)
        : (["toEntityId", "toEntityIdentity", "Target"] as const);
    const id = ends[idField];
    const identity = ends[identityField];
    if (!exactlyOne(id, identity)) {
      exactlyOneFault(errors, idField, identityField);
      return null;
    }
    if (id !== null && id !== undefined) return id;
    const type = rt === undefined ? null : end === "from" ? rt.fromEntityTypeKey : rt.toEntityTypeKey;
    const resolved = type === null ? null : await entityIdOfIdentity(loaded, type, identity!, store);
    if (resolved === null) {
      errors[identityField] = `${label} entity '${identity}' not found`;
    }
    return resolved;
  };
  return { fromEntityId: await resolve("from"), toEntityId: await resolve("to") };
}

/**
 * Create a relation (`prepareCreateRelation`): validate properties against
 * the SCOPED definitions, apply defaults from the FULL schema, and check
 * that both endpoints exist and their entity types equal the relation
 * type's declared source/target — checked against the FULL schema, not the
 * lens, so a narrow lens cannot create an edge that is invalid under a
 * wider one. Each end is named by id or by identity (`RelationEnds`). For
 * a parent relation type the parent rules follow (`checkParentRules`).
 * Through a ruleset with an anchor the guard checks the ends and refuses a
 * standalone parent relation of the anchor's hierarchy
 * (`AnchorGuard.checkRelationCreate`). Endpoint, guard and rule errors are
 * collected alongside property errors in ONE response.
 */
export async function createRelation(
  lensKey: string,
  relationTypeKey: string,
  ends: RelationEnds,
  userProps: Row,
  store: RuntimeStore,
  rulesetKey: string | null = null,
): Promise<Row> {
  const relationId = randomUUID();
  return writeWithDesign(lensKey, store, async (tx, loaded, search) => {
    const scopedRt = scopedRelationType(loaded, relationTypeKey);
    const guard = await AnchorGuard.open(rulesetKey, loaded, tx);

    const endFaults: FieldErrors = {};
    const resolved = await resolveRelationEnds(loaded, relationTypeKey, ends, tx, endFaults);
    const fromEntityId = resolved.fromEntityId ?? "";
    const toEntityId = resolved.toEntityId ?? "";
    const { errors, write } = prepareCreateRelation(
      loaded,
      relationTypeKey,
      fromEntityId,
      toEntityId,
      userProps,
      relationId,
    );
    Object.assign(errors, endFaults);
    if (resolved.fromEntityId === null || resolved.toEntityId === null) {
      throw new ValidationError("Instance validation failed", { fields: errors });
    }

    // Endpoint validation against the FULL schema's declared source/target.
    const fullRtForValidation = loaded.full.relationTypes[relationTypeKey] ?? scopedRt;
    // The pair is locked before any row the checks below lock, in the order
    // a changeset commit takes them; a taken pair is refused after them.
    const pairTaken =
      fullRtForValidation.onePerPair &&
      (await tx.lockPairs(relationTypeKey, [{ fromId: fromEntityId, toId: toEntityId }])).length > 0;
    const fromError = await endpointError(
      tx,
      loaded.full,
      fromEntityId,
      fullRtForValidation.fromEntityTypeKey,
      relationTypeKey,
      "Source",
    );
    if (fromError !== null) {
      errors.fromEntityId = fromError;
    }
    const toError = await endpointError(
      tx,
      loaded.full,
      toEntityId,
      fullRtForValidation.toEntityTypeKey,
      relationTypeKey,
      "Target",
    );
    if (toError !== null) {
      errors.toEntityId = toError;
    }

    await guard?.checkRelationCreate(fullRtForValidation, fromEntityId, toEntityId, errors);

    if (fullRtForValidation.parent !== null) {
      await checkParentRules(fullRtForValidation.parent, fromEntityId, toEntityId, loaded.full, errors, tx);
    }

    if (Object.keys(errors).length > 0) {
      throw new ValidationError("Instance validation failed", { fields: errors });
    }

    if (pairTaken) throw new PairTakenError(relationTypeKey);

    const relation = await tx.createRelation(
      write.relationTypeKey,
      write.relationId,
      write.fromEntityId,
      write.toEntityId,
      write.properties,
      write.propertyDefs,
      planSearchWrite(search.dependencies, write.change),
    );

    return filterRelationProperties(relation, scopedRt);
  });
}

/**
 * One page of a relation type's relations. Each end filter names the
 * entity by id or by identity, exactly one; an identity no entity of the
 * end's type has, through the lens, matches nothing, as an unknown id.
 */
export async function listRelations(
  lensKey: string,
  relationTypeKey: string,
  limit: number,
  offset: number,
  sort: string,
  order: string,
  ends: RelationEnds,
  filters: Record<string, string>,
  store: RuntimeStore,
): Promise<PaginatedResult> {
  const loaded = await loadSchema(lensKey, store);
  const scopedRt = loaded.scoped.relationTypes[relationTypeKey];
  if (scopedRt === undefined) {
    throw new NotFoundError(`Relation type '${relationTypeKey}' not found`);
  }

  const pairFaults: FieldErrors = {};
  for (const [idField, identityField] of [
    ["fromEntityId", "fromEntityIdentity"],
    ["toEntityId", "toEntityIdentity"],
  ] as const) {
    if (ends[idField] != null && ends[identityField] != null) exactlyOneFault(pairFaults, idField, identityField);
  }
  if (Object.keys(pairFaults).length > 0) {
    throw new ValidationError("Give each end by id or by identity, not both", { fields: pairFaults });
  }
  const sortField = validateSortField(sort, scopedRt.properties);
  const conditions = parseFilterConditions(filters, scopedRt.properties, relationTypeKey);
  const endId = async (id: string | null | undefined, identity: string | null | undefined, type: string): Promise<string | null> =>
    identity === null || identity === undefined
      ? (id ?? null)
      : ((await entityIdOfIdentity(loaded, type, identity, store)) ?? NO_ENTITY);
  const fromEntityId = await endId(ends.fromEntityId, ends.fromEntityIdentity, scopedRt.fromEntityTypeKey);
  const toEntityId = await endId(ends.toEntityId, ends.toEntityIdentity, scopedRt.toEntityTypeKey);

  const [rawItems, total] = await store.listRelations(
    relationTypeKey,
    scopedRt.properties,
    conditions,
    fromEntityId,
    toEntityId,
    sortField,
    order,
    limit,
    offset,
  );

  const items = rawItems.map((r) => filterRelationProperties(r, scopedRt));

  return { items, total, limit, offset };
}

export async function getRelation(
  lensKey: string,
  relationTypeKey: string,
  relationId: string,
  store: RuntimeStore,
): Promise<Row> {
  const loaded = await loadSchema(lensKey, store);
  const scopedRt = loaded.scoped.relationTypes[relationTypeKey];
  if (scopedRt === undefined) {
    throw new NotFoundError(`Relation type '${relationTypeKey}' not found`);
  }

  const relation = await store.getRelation(relationTypeKey, relationId);
  if (relation === null) {
    throw new NotFoundError(`Relation '${relationId}' not found`);
  }
  return filterRelationProperties(relation, scopedRt);
}

/**
 * Partial update of relation properties (`prepareUpdateRelation`).
 * ENDPOINTS ARE IMMUTABLE: payload keys `fromEntityId` / `toEntityId` are
 * dropped SILENTLY — no error — and properties in the same payload still
 * apply. Through a ruleset with an anchor the guard may refuse it on `relationId`
 * (`AnchorGuard.relationError`).
 */
export async function updateRelation(
  lensKey: string,
  relationTypeKey: string,
  relationId: string,
  body: Row,
  store: RuntimeStore,
  rulesetKey: string | null = null,
): Promise<Row> {
  return writeWithDesign(lensKey, store, async (tx, loaded, search) => {
    const scopedRt = scopedRelationType(loaded, relationTypeKey);
    const guard = await AnchorGuard.open(rulesetKey, loaded, tx);

    const { errors, write } = prepareUpdateRelation(loaded, relationTypeKey, relationId, body);
    const refused =
      (await guard?.relationError(loaded.full.relationTypes[relationTypeKey] ?? scopedRt, relationId, "update")) ?? null;
    if (refused !== null) {
      errors.relationId = refused;
    }
    if (Object.keys(errors).length > 0) {
      throw new ValidationError("Instance validation failed", { fields: errors });
    }

    const relation =
      write === null
        ? await tx.getRelation(relationTypeKey, relationId)
        : await tx.updateRelation(
            write.relationTypeKey,
            write.relationId,
            write.setProperties,
            write.removeProperties,
            write.propertyDefs,
            planSearchWrite(search.dependencies, write.change),
          );
    if (relation === null) {
      throw new NotFoundError(`Relation '${relationId}' not found`);
    }
    return filterRelationProperties(relation, scopedRt);
  });
}

/** Delete a relation; neither endpoint is touched. Through a ruleset with
 * an anchor the guard may refuse it on `relationId` (`AnchorGuard.checkRelationDelete`). */
export async function deleteRelation(
  lensKey: string,
  relationTypeKey: string,
  relationId: string,
  store: RuntimeStore,
  rulesetKey: string | null = null,
): Promise<void> {
  await writeWithDesign(lensKey, store, async (tx, loaded, search) => {
    const scopedRt = scopedRelationType(loaded, relationTypeKey);
    const guard = await AnchorGuard.open(rulesetKey, loaded, tx);
    await guard?.checkRelationDelete(loaded.full.relationTypes[relationTypeKey] ?? scopedRt, relationId);

    const write = prepareDeleteRelation(loaded, relationTypeKey, relationId);
    const deleted = await tx.deleteRelation(
      write.relationTypeKey,
      write.relationId,
      planSearchWrite(search.dependencies, write.change),
    );
    if (!deleted) {
      throw new NotFoundError(`Relation '${relationId}' not found`);
    }
  });
}

// ---------------------------------------------------------------------------
// Graph traversal
// ---------------------------------------------------------------------------

export interface NeighborhoodResult {
  entity: Row;
  neighbors: Row[];
}

/**
 * One entity plus its immediate neighbourhood. Relations whose type the
 * lens does not expose are dropped together with their neighbour; every
 * kept relation and neighbour is filtered to the lens.
 */
export async function getNeighbors(
  lensKey: string,
  entityTypeKey: string,
  entityId: string,
  direction: string,
  relationTypeKey: string | null,
  limit: number,
  store: RuntimeStore,
  fields?: string[] | null,
  relationFields?: string[] | null,
): Promise<NeighborhoodResult> {
  const loaded = await loadSchema(lensKey, store);
  const scopedEt = loaded.scoped.entityTypes[entityTypeKey];
  if (scopedEt === undefined) {
    throw new NotFoundError(`Entity type '${entityTypeKey}' not found`);
  }

  let entity = await store.getEntity(entityTypeKey, entityId);
  if (entity === null) {
    throw new NotFoundError(`Entity '${entityId}' not found`);
  }

  // Per-type-key defs for row decoding, from the FULL schema — neighbours
  // and their relations may be of types the lens does not expose. Relation
  // defs go in first; entity defs shadow them on a shared type key.
  const propertyDefsByType: Record<string, Record<string, PropertyDef>> = {};
  for (const [typeKey, rtDef] of Object.entries(loaded.full.relationTypes)) {
    propertyDefsByType[typeKey] = { ...rtDef.properties };
  }
  for (const [typeKey, etDef] of Object.entries(loaded.full.entityTypes)) {
    const defs = (propertyDefsByType[typeKey] ??= {});
    Object.assign(defs, etDef.properties);
  }

  // The relation types to read: the requested one, if the lens shows it,
  // else every type the lens shows — filtered in storage, before the limit,
  // so hidden relations take no room in the page. A lens that shows every
  // relation type needs no filter.
  const shownRelationTypeKeys = Object.keys(loaded.scoped.relationTypes);
  const relationTypeKeys =
    relationTypeKey !== null
      ? shownRelationTypeKeys.filter((key) => key === relationTypeKey)
      : shownRelationTypeKeys.length < Object.keys(loaded.full.relationTypes).length
        ? shownRelationTypeKeys
        : null;

  const neighbors = await store.getNeighbors(
    entityId,
    direction,
    relationTypeKeys,
    limit,
    propertyDefsByType,
  );

  // Keep only neighbours over a relation type the lens exposes, to an
  // entity type it exposes — the lens never serves a relation type into a
  // hidden one, so the second test only fails closed.
  const filteredNeighbors: Row[] = [];
  for (const { relation: rel, entity: neighborEntity, direction: traversalDirection } of neighbors) {
    const scopedRt = loaded.scoped.relationTypes[rel._relationTypeKey as string];
    const scopedNeighborEt = loaded.scoped.entityTypes[neighborEntity._entityTypeKey as string];
    if (scopedRt === undefined || scopedNeighborEt === undefined) {
      continue;
    }
    filteredNeighbors.push({
      relation: { ...filterRelationProperties(rel, scopedRt), direction: traversalDirection },
      entity: filterEntityProperties(neighborEntity, scopedNeighborEt, fields),
    });
  }

  // Filter the centre entity.
  entity = filterEntityProperties(entity, scopedEt, fields);

  if (fields !== null && fields !== undefined) {
    entity = applyFieldProjection(entity, fields, ENTITY_ALWAYS_FIELDS);
    for (const n of filteredNeighbors) {
      n.entity = applyFieldProjection(n.entity as Row, fields, ENTITY_NEIGHBOR_ALWAYS_FIELDS);
    }
  }
  if (relationFields !== null && relationFields !== undefined) {
    for (const n of filteredNeighbors) {
      n.relation = applyFieldProjection(n.relation as Row, relationFields, RELATION_ALWAYS_FIELDS);
    }
  }

  return { entity, neighbors: filteredNeighbors };
}

// ---------------------------------------------------------------------------
// Semantic search
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// OQL query execution
// ---------------------------------------------------------------------------

/**
 * Validate, compile, and execute a read-only OQL query.
 *
 * Returns `{columns, results}` with properties filtered to the scoped
 * lens schema. Parsing and validation happen here, above the port;
 * the adapter compiles the validated query to its native dialect at
 * execution time. Ad-hoc queries run with NO parameter values —
 * placeholders parse, but binding is a saved-query concern.
 */
export async function executeQuery(
  lensKey: string,
  query: string,
  store: RuntimeStore,
): Promise<{ columns: string[]; results: Row[] }> {
  const loaded = await loadSchema(lensKey, store);
  const scoped = loaded.scoped;

  // Map variables → schema keys (uses original type keys).
  const varMap = getReturnVariables(query, scoped);

  // Validate against the scoped schema; the adapter compiles the
  // validated query to its native dialect at execution time.
  const validated = parseAndValidate(query, scoped);

  const [columns, rows] = await store.executeOql(validated);

  // Post-process: filter out-of-scope properties and stub document values.
  postprocessQueryRows(rows, varMap, scoped);

  return { columns, results: rows };
}

function isPlainObject(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}

/**
 * Filter out-of-scope properties and stub document values (in place).
 *
 * Every entity and relation in a row — a column of its own, or at any
 * depth inside a list or map (`collect(p)`, `[p]`, `{x: p}`) — is stripped
 * to its type's scoped properties with document values stubbed, exactly as
 * a read result is (`docs/capabilities/ontology-lenses.md#what-scoping-cuts`).
 * One of a type the lens does not show becomes null: the compiler never
 * matches one, so this only fails closed. Scalar columns of the form
 * `var.property` that reference a document property are stubbed as well;
 * an ALIASED projection of a document property is not of that form and
 * returns the full text — the documented exception.
 */
function postprocessQueryRows(
  rows: Row[],
  varMap: Map<string, string | null>,
  scoped: SchemaCacheValue,
): void {
  for (const row of rows) {
    for (const [col, value] of Object.entries(row)) {
      if (typeof value === "string" && col.includes(".")) {
        // Scalar projection like `RETURN p.bio` — stub document values.
        const dot = col.indexOf(".");
        const variable = col.slice(0, dot).trim();
        const prop = col.slice(dot + 1).trim();
        const typeKey = varMap.get(variable);
        if (typeKey === null || typeKey === undefined) {
          continue;
        }
        const etDef = scoped.entityTypes[typeKey];
        if (etDef === undefined) {
          continue;
        }
        const propDef = etDef.properties[prop];
        if (propDef !== undefined && propDef.dataType === "document") {
          row[col] = { document: true, length: cpLength(value) };
        }
      } else {
        row[col] = projectQueryValue(value, scoped);
      }
    }
  }
}

/** One projected value through the lens: lists and maps walked, every
 * entity or relation in them (it carries its type key) stripped, and one
 * of a type the lens does not show replaced by null. */
function projectQueryValue(value: unknown, scoped: SchemaCacheValue): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => projectQueryValue(item, scoped));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  if ("_entityTypeKey" in value) {
    const etDef = scoped.entityTypes[value._entityTypeKey as string];
    return etDef === undefined
      ? null
      : stripOutOfScopeProps(value, etDef.properties, true, etDef.identityProperties !== null);
  }
  if ("_relationTypeKey" in value) {
    const rtDef = scoped.relationTypes[value._relationTypeKey as string];
    return rtDef === undefined ? null : stripOutOfScopeProps(value, rtDef.properties, false);
  }
  for (const [key, item] of Object.entries(value)) {
    value[key] = projectQueryValue(item, scoped);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Saved-query execution
// ---------------------------------------------------------------------------

const BINDING_RE = /^\{\{(\w+)\.(\w+)\}\}$/;
const PARAM_REF_RE = /\$([a-zA-Z_]\w*)/g;

/** Render a list the way error messages spell one: `['a', 'b']`. */
function pyList(items: string[]): string {
  return `[${items.map((item) => `'${item}'`).join(", ")}]`;
}

/**
 * Resolve binding expressions against earlier step outputs: `fieldName`
 * collected from every row IN ROW ORDER into a flat list. A row lacking
 * the field is skipped; an empty list is not an error and flows on. A
 * field of a search step (`searchSteps`) other than its references is
 * refused, naming the binding.
 */
export function resolveBindings(
  bindings: Record<string, string>,
  stepResults: Record<string, Row[]>,
  searchSteps: ReadonlySet<string> = new Set(),
): Record<string, unknown[]> {
  const resolved: Record<string, unknown[]> = {};
  for (const [paramName, expr] of Object.entries(bindings)) {
    const match = BINDING_RE.exec(expr);
    if (!match) {
      throw new ValidationError(`Invalid binding expression: ${expr}`);
    }
    const stepName = match[1]!;
    const fieldName = match[2]!;
    if (searchSteps.has(stepName) && !SEARCH_STEP_FIELDS.includes(fieldName)) {
      throw new ValidationError(
        `Binding '${paramName}' reads '${fieldName}' of search step '${stepName}', ` +
          `which yields only ${SEARCH_STEP_FIELDS.join(", ")}`,
      );
    }
    const rows = stepResults[stepName] ?? [];
    resolved[paramName] = rows.filter((row) => fieldName in row).map((row) => row[fieldName]);
  }
  return resolved;
}

/** Replace `$name` references textually; an unmatched `$name` is left in
 * the text verbatim. */
export function substituteParams(template: string, params: Row): string {
  return template.replace(PARAM_REF_RE, (whole, name: string) =>
    name in params ? valueToText(params[name]) : whole,
  );
}

/** A search step as the entity search request it carries, with `query`
 * as given; absent fields are left out. */
export function searchStepRequest(step: StepConfig, query: string): EntitySearchRequest {
  const { types, indices, keyword, semantic, filter, limit } = step;
  return {
    query,
    ...(types != null ? { types } : {}),
    ...(indices != null ? { indices } : {}),
    ...(keyword != null ? { keyword } : {}),
    ...(semantic != null ? { semantic } : {}),
    ...(filter != null ? { filter } : {}),
    ...(limit != null ? { limit } : {}),
  };
}

/** The entity search's field errors of the search step at `index`, each
 * placed under the step (`steps[0].types.0: …`). Any other failure is
 * rethrown. */
export function searchStepErrors(exc: unknown, index: number): string[] {
  const fields = exc instanceof ValidationError ? exc.details?.fields : undefined;
  if (fields === undefined) throw exc;
  return Object.entries(fields as Record<string, string>).map(
    ([path, message]) => `steps[${index}].${path}: ${message}`,
  );
}

/**
 * Execute a saved query pipeline by key with parameter values
 * (`docs/capabilities/saved-queries.md#execution`): exact parameter match,
 * strict coercion (collect-all), steps in order, bindings resolved before
 * each step, the LAST step's output returned post-processed like an ad-hoc
 * query. Nothing proactively invalidates stored pipelines — a schema
 * change surfaces here, at the next run.
 */
export async function executeSavedQuery(
  lensKey: string,
  queryKey: string,
  params: Row,
  store: RuntimeStore,
): Promise<Row> {
  const loaded = await loadSchema(lensKey, store);
  const config = loaded.savedQueries[queryKey];
  if (config === undefined) {
    throw new NotFoundError(`Saved query '${queryKey}' not found`);
  }

  // Exact match: no optionals, no defaults; missing and unrecognized
  // parameters are collected and reported together.
  const declaredNames = new Set(config.parameters.map((p) => p.name));
  const providedNames = new Set(Object.keys(params));
  const missing = [...declaredNames].filter((n) => !providedNames.has(n)).sort();
  const extra = [...providedNames].filter((n) => !declaredNames.has(n)).sort();
  const errors: string[] = [];
  if (missing.length > 0) {
    errors.push(`Missing required parameters: ${pyList(missing)}`);
  }
  if (extra.length > 0) {
    errors.push(`Unknown parameters: ${pyList(extra)}`);
  }
  if (errors.length > 0) {
    throw new ValidationError(`Parameter validation failed: ${errors.join("; ")}`, { errors });
  }

  // Coerce values to their declared types with the same strict coercion as
  // instance writes; all failures reported together, keyed by parameter.
  const coercedParams: Row = {};
  const coercionErrors: Record<string, string> = {};
  for (const paramDef of config.parameters) {
    try {
      coercedParams[paramDef.name] = coerceValue(
        params[paramDef.name],
        paramDef.dataType,
        paramDef.name,
      );
    } catch (exc) {
      if (exc instanceof CoercionError) {
        coercionErrors[paramDef.name] = exc.message;
      } else {
        throw exc;
      }
    }
  }
  if (Object.keys(coercionErrors).length > 0) {
    throw new ValidationError("Parameter type coercion failed", { fields: coercionErrors });
  }

  const scoped = loaded.scoped;
  const searchSteps = new Set(config.steps.filter((s) => s.type === "search").map((s) => s.name));
  const stepResults: Record<string, Row[]> = {};
  let lastOutput: Row = { columns: [], results: [] };

  for (const [index, step] of config.steps.entries()) {
    // Resolve bindings from previous step outputs.
    let resolvedBindings: Record<string, unknown> = {};
    if (step.bindings) {
      resolvedBindings = resolveBindings(step.bindings, stepResults, searchSteps);
    }

    if (step.type === "oql") {
      // Every coerced parameter is passed to every oql step, plus that
      // step's resolved bindings — the binding wins on a name collision.
      const queryParams = { ...coercedParams, ...resolvedBindings };

      const varMap = getReturnVariables(step.oql!, scoped);
      const validated = parseAndValidate(step.oql!, scoped);

      const [columns, rows] = await store.executeOql(validated, queryParams);

      // Post-process exactly like an ad-hoc query: strip out-of-scope
      // properties and stub document values.
      postprocessQueryRows(rows, varMap, scoped);

      stepResults[step.name] = rows;
      lastOutput = { columns, results: rows };
    } else if (step.type === "search") {
      // Bindings are resolved but IGNORED here — only declared parameters
      // reach the search text, textually substituted.
      const request = searchStepRequest(step, substituteParams(step.query!, coercedParams));
      let result;
      try {
        result = await searchEntities(lensKey, request, store);
      } catch (exc) {
        throw new ValidationError(`Saved query '${queryKey}' validation failed`, {
          errors: searchStepErrors(exc, index),
        });
      }

      // Later steps bind the found entities' references only.
      stepResults[step.name] = result.items.map(({ entity }) => ({
        _id: entity._id,
        _entityTypeKey: entity._entityTypeKey,
        name: entity.name,
      }));
      lastOutput = { ...result };
    }
  }

  return lastOutput;
}

// ---------------------------------------------------------------------------
// Saved-query discovery
// ---------------------------------------------------------------------------

/** One saved query in the runtime listing's wire shape: absent step fields
 * are OMITTED, not serialized as null. */
function savedQueryToWire(sq: {
  key: string;
  name: string;
  description: string;
  steps: StepConfig[];
  parameters: { name: string; description: string; dataType: string }[];
}): Row {
  return {
    key: sq.key,
    name: sq.name,
    description: sq.description,
    steps: sq.steps.map((s) => ({
      name: s.name,
      type: s.type,
      ...(s.oql ? { oql: s.oql } : {}),
      ...(s.query ? { query: s.query } : {}),
      ...(s.types != null ? { types: s.types } : {}),
      ...(s.indices != null ? { indices: s.indices } : {}),
      ...(s.keyword != null ? { keyword: s.keyword } : {}),
      ...(s.semantic != null ? { semantic: s.semantic } : {}),
      ...(s.filter && Object.keys(s.filter).length > 0 ? { filter: s.filter } : {}),
      ...(s.limit !== null && s.limit !== undefined ? { limit: s.limit } : {}),
      ...(s.bindings && Object.keys(s.bindings).length > 0 ? { bindings: s.bindings } : {}),
    })),
    parameters: sq.parameters.map((p) => ({
      name: p.name,
      description: p.description,
      dataType: p.dataType,
    })),
  };
}

/** The lens's saved queries, served FROM THE SCHEMA CACHE — the runtime
 * listing reflects the state of the process that answers it. */
export async function listSavedQueries(lensKey: string, store: RuntimeStore): Promise<Row[]> {
  const loaded = await loadSchema(lensKey, store);
  return Object.values(loaded.savedQueries).map(savedQueryToWire);
}

/**
 * Semantic search over saved-query DESCRIPTIONS — nothing else is
 * embedded. Returns key/name/description/parameters/score, never steps.
 * Requires an embedding provider (`details.code: FEATURE_DISABLED`).
 */
export async function searchSavedQueries(
  lensKey: string,
  query: string,
  limit: number,
  minScore: number | null,
  store: RuntimeStore,
): Promise<Row[]> {
  const provider = getEmbeddingProvider();
  if (!provider) {
    throw new ValidationError(
      "Semantic search requires EMBEDDING_PROVIDER to be configured",
      { code: "FEATURE_DISABLED" },
    );
  }

  const queryEmbedding = await provider.embed(query);
  if (queryEmbedding === null) {
    throw new ValidationError("Failed to generate embedding for search query");
  }

  const results = await store.searchSavedQueries(queryEmbedding, lensKey, limit, minScore);

  // Deserialize the stored parameters JSON for each hit.
  for (const r of results) {
    const paramsRaw = r.parameters ?? "[]";
    const paramsList = (
      typeof paramsRaw === "string" ? JSON.parse(paramsRaw) : (paramsRaw ?? [])
    ) as Row[];
    r.parameters = paramsList.map((p) => ({
      name: p.name,
      description: p.description,
      dataType: p.dataType,
    }));
  }

  return results;
}

/** Remove properties not in the scoped definitions and stub documents
 * (of an entity), and an identity the lens does not show whole. Unlike entity reads, only the SYSTEM properties survive
 * here — other underscore-prefixed bookkeeping is stripped. */
function stripOutOfScopeProps(
  value: Row,
  properties: Record<string, PropertyDef>,
  entity: boolean,
  identityShown = false,
): Row {
  const allowed = new Set([...Object.keys(properties), ...SYSTEM_PROPERTIES]);
  // The identity only where the lens shows the type's whole identity.
  if (!identityShown) allowed.delete(IDENTITY_FIELD);
  // Stub document values before the helper `_doc_*_length` keys are stripped.
  const result = entity ? stubDocumentProperties(value, properties) : value;
  for (const key of Object.keys(result)) {
    if (!allowed.has(key)) {
      delete result[key];
    }
  }
  return result;
}
