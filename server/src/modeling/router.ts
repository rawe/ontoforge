/**
 * Modeling REST routes, mounted at `/api/ontologies/:ontologyKey/model`.
 *
 * Every request names its ontology in the path and runs against a
 * modeling store bound to it — an unknown ontology key answers 404
 * before any route logic runs. Within the ontology the surface
 * addresses types and properties by INTERNAL IDENTIFIER, not key
 * (`docs/interfaces/`, "What a path segment identifies"). Routers
 * parse and shape only — every domain rule lives in `service.ts`,
 * shared with the modeling MCP server.
 */

import { Readable } from "node:stream";

import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";

import { isOntologyAdmin, lensFilter } from "../access/authorize.js";
import { accessOf, actorOf } from "../auth/plugin.js";
import { getModelingStore, getOntologyRegistry, getRuntimeStore } from "../core/ports.js";
import * as journal from "../runtime/journal.js";
import { accessRefusals, invalidRequest, refusal } from "../runtime/refusals.js";
import { navigatorModelingRouter } from "./navigatorRouter.js";
import { retrieverModelingRouter } from "./retrieverRouter.js";
import {
  AgentConfigResponse,
  AgentConfigUpsert,
  EntityTypeCreate,
  EntityTypeResponse,
  EntityTypeUpdate,
  IncludeSearchIndex,
  IncludeTypeRequest,
  IncludeTypeResponse,
  IncludeTypeUpdate,
  LensCreate,
  LensResponse,
  LensUpdate,
  SearchProfileResponse,
  SearchProfileUpsert,
  RuntimeSkillResponse,
  RuntimeSkillUpsert,
  PropertyDefinitionCreate,
  PropertyDefinitionResponse,
  PropertyDefinitionUpdate,
  RelationTypeCreate,
  RelationTypeResponse,
  RelationTypeUpdate,
  SavedQueryResponse,
  SavedQueryUpsert,
  IndexStatusResponse,
  SearchIndexBody,
  SearchIndexPreviewResponse,
  SearchIndexResponse,
  SearchSettingsResponse,
  SearchSettingsUpdate,
  TransferEnvelope,
  ValidationResult,
} from "./schemas.js";
import * as searchIndices from "./searchIndices.js";
import * as service from "./service.js";

// Every params schema carries `ontologyKey` — the mount prefix's own
// parameter, which every handler needs to bind its store.
const OntologyParams = z.object({ ontologyKey: z.string() });

const settingsRefusals = {
  ...accessRefusals("the caller is not an Ontology Administrator of the ontology"),
  404: refusal("RESOURCE_NOT_FOUND: no such ontology, or not visible to the caller"),
};
const LensIdParams = OntologyParams.extend({ lensId: z.string() });
const LensTypeParams = OntologyParams.extend({ lensId: z.string(), typeId: z.string() });
const EntityTypeIdParams = OntologyParams.extend({ entityTypeId: z.string() });
const RelationTypeIdParams = OntologyParams.extend({ relationTypeId: z.string() });
const EntityTypePropertyParams = OntologyParams.extend({
  entityTypeId: z.string(),
  propertyId: z.string(),
});
const RelationTypePropertyParams = OntologyParams.extend({
  relationTypeId: z.string(),
  propertyId: z.string(),
});

// Assistants, saved queries, search profiles and runtime skills are the
// modeling exceptions addressed by KEY, not internal identifier
// (`docs/interfaces/`).
const LensKeyParams = OntologyParams.extend({ lensKey: z.string() });
const AssistantKeyParams = OntologyParams.extend({ lensKey: z.string(), assistantKey: z.string() });
const QueryKeyParams = OntologyParams.extend({ lensKey: z.string(), queryKey: z.string() });
const SearchProfileKeyParams = OntologyParams.extend({ lensKey: z.string(), profileKey: z.string() });
const SkillKeyParams = OntologyParams.extend({ lensKey: z.string(), skillKey: z.string() });
// Search indices are addressed by key too: managed keys are derived from
// the schema and carry no identifier of their own.
const IndexKeyParams = OntologyParams.extend({ indexKey: z.string() });

// `cascade` arrives as a query-string token; accept the usual boolean
// spellings clients send.
const CascadeQuery = z.object({
  cascade: z
    .enum(["true", "false", "1", "0"])
    .default("false")
    .transform((value) => value === "true" || value === "1"),
});

/**
 * Whether the request reads a lens's inclusions as the runtime serves them:
 * with authentication on, a Reader or Writer of the lens who does not
 * administer the ontology sees no more of the design than its lens shows.
 */
async function readsAsServed(request: FastifyRequest, ontologyKey: string): Promise<boolean> {
  const access = await accessOf(request);
  if (access.kind !== "caller") return false;
  const ontology = await getOntologyRegistry().getOntology(ontologyKey);
  return ontology === null || !isOntologyAdmin(access.caller, ontology.ontologyId as string);
}

/** Routes mounted at `/api/ontologies/:ontologyKey/model`. */
export const modelingRouter: FastifyPluginAsyncZod = async (app) => {
  await app.register(retrieverModelingRouter);
  await app.register(navigatorModelingRouter);
  // --- Lenses ---

  app.post(
    "/lenses",
    {
      schema: {
        tags: ["modeling"],
        params: OntologyParams,
        body: LensCreate,
        response: { 201: LensResponse },
      },
    },
    async (request, reply) => {
      const store = await getModelingStore(request.params.ontologyKey);
      const result = await service.createLens(request.body, store);
      return reply.status(201).send(result);
    },
  );

  app.get(
    "/lenses",
    {
      schema: {
        tags: ["modeling"],
        params: OntologyParams,
        response: { 200: z.array(LensResponse) },
      },
    },
    async (request) => {
      const lenses = await service.listLenses(await getModelingStore(request.params.ontologyKey));
      // With authentication on: the lenses the caller holds a role on, every one for administrators.
      const access = await accessOf(request);
      if (access.kind === "trusted") return lenses;
      const ontology = await getOntologyRegistry().getOntology(request.params.ontologyKey);
      const visible = lensFilter(access, ontology?.ontologyId as string);
      return lenses.filter((lens) => visible(lens.lensId));
    },
  );

  app.get(
    "/lenses/:lensId",
    {
      schema: {
        tags: ["modeling"],
        params: LensIdParams,
        response: { 200: LensResponse },
      },
    },
    async (request) =>
      service.getLens(
        request.params.lensId,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.put(
    "/lenses/:lensId",
    {
      schema: {
        tags: ["modeling"],
        params: LensIdParams,
        body: LensUpdate,
        response: { 200: LensResponse },
      },
    },
    async (request) =>
      service.updateLens(
        request.params.lensId,
        request.body,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.delete(
    "/lenses/:lensId",
    {
      schema: {
        tags: ["modeling"],
        params: LensIdParams,
      },
    },
    async (request) =>
      service.deleteLens(
        request.params.lensId,
        await getModelingStore(request.params.ontologyKey),
        await getRuntimeStore(request.params.ontologyKey),
        await actorOf(request),
      ),
  );

  // --- Scope Management ---
  // Adding an inclusion names the type by KEY in the body; updating or
  // removing one names it by INTERNAL IDENTIFIER in the path.

  app.post(
    "/lenses/:lensId/includes/entity-types",
    {
      schema: {
        tags: ["modeling"],
        params: LensIdParams,
        body: IncludeTypeRequest,
        response: { 201: IncludeTypeResponse },
      },
    },
    async (request, reply) => {
      const result = await service.addIncludesEntityType(
        request.params.lensId,
        request.body,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(201).send(result);
    },
  );

  app.get(
    "/lenses/:lensId/includes/entity-types",
    {
      schema: {
        tags: ["modeling"],
        params: LensIdParams,
        response: { 200: z.array(IncludeTypeResponse) },
      },
    },
    async (request) => {
      const { lensId, ontologyKey } = request.params;
      const store = await getModelingStore(ontologyKey);
      if (await readsAsServed(request, ontologyKey)) {
        return service.listServedIncludes(lensId, "EntityType", store, await getRuntimeStore(ontologyKey));
      }
      return service.listIncludesEntityTypes(lensId, store);
    },
  );

  app.put(
    "/lenses/:lensId/includes/entity-types/:typeId",
    {
      schema: {
        tags: ["modeling"],
        params: LensTypeParams,
        body: IncludeTypeUpdate,
        response: { 200: IncludeTypeResponse },
      },
    },
    async (request) =>
      service.updateIncludesEntityType(
        request.params.lensId,
        request.params.typeId,
        request.body,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.delete(
    "/lenses/:lensId/includes/entity-types/:typeId",
    {
      schema: {
        tags: ["modeling"],
        params: LensTypeParams,
      },
    },
    async (request, reply) => {
      await service.removeIncludesEntityType(
        request.params.lensId,
        request.params.typeId,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(204).send();
    },
  );

  app.post(
    "/lenses/:lensId/includes/relation-types",
    {
      schema: {
        tags: ["modeling"],
        params: LensIdParams,
        body: IncludeTypeRequest,
        response: { 201: IncludeTypeResponse },
      },
    },
    async (request, reply) => {
      const result = await service.addIncludesRelationType(
        request.params.lensId,
        request.body,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(201).send(result);
    },
  );

  app.get(
    "/lenses/:lensId/includes/relation-types",
    {
      schema: {
        tags: ["modeling"],
        params: LensIdParams,
        response: { 200: z.array(IncludeTypeResponse) },
      },
    },
    async (request) => {
      const { lensId, ontologyKey } = request.params;
      const store = await getModelingStore(ontologyKey);
      if (await readsAsServed(request, ontologyKey)) {
        return service.listServedIncludes(lensId, "RelationType", store, await getRuntimeStore(ontologyKey));
      }
      return service.listIncludesRelationTypes(lensId, store);
    },
  );

  app.put(
    "/lenses/:lensId/includes/relation-types/:typeId",
    {
      schema: {
        tags: ["modeling"],
        params: LensTypeParams,
        body: IncludeTypeUpdate,
        response: { 200: IncludeTypeResponse },
      },
    },
    async (request) =>
      service.updateIncludesRelationType(
        request.params.lensId,
        request.params.typeId,
        request.body,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.delete(
    "/lenses/:lensId/includes/relation-types/:typeId",
    {
      schema: {
        tags: ["modeling"],
        params: LensTypeParams,
      },
    },
    async (request, reply) => {
      await service.removeIncludesRelationType(
        request.params.lensId,
        request.params.typeId,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(204).send();
    },
  );

  // Search-index inclusions name the index by KEY, in the body and the
  // path alike — managed keys carry no identifier of their own.

  app.post(
    "/lenses/:lensId/includes/search-indices",
    {
      schema: {
        tags: ["modeling"],
        params: LensIdParams,
        body: IncludeSearchIndex,
        response: { 201: IncludeSearchIndex },
      },
    },
    async (request, reply) => {
      const result = await searchIndices.includeIndexInLens(
        request.params.lensId,
        request.body,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(201).send(result);
    },
  );

  app.get(
    "/lenses/:lensId/includes/search-indices",
    {
      schema: {
        tags: ["modeling"],
        params: LensIdParams,
        response: { 200: z.array(IncludeSearchIndex) },
      },
    },
    async (request) => {
      const { lensId, ontologyKey } = request.params;
      const store = await getModelingStore(ontologyKey);
      if (await readsAsServed(request, ontologyKey)) {
        return searchIndices.listServedLensIndexInclusions(lensId, store, await getRuntimeStore(ontologyKey));
      }
      return searchIndices.listLensIndexInclusions(lensId, store);
    },
  );

  app.delete(
    "/lenses/:lensId/includes/search-indices/:indexKey",
    {
      schema: {
        tags: ["modeling"],
        params: LensIdParams.extend({ indexKey: z.string() }),
      },
    },
    async (request, reply) => {
      await searchIndices.excludeIndexFromLens(
        request.params.lensId,
        request.params.indexKey,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(204).send();
    },
  );

  // --- Validation ---
  // Both operations always answer 200 with {valid, errors[], warnings[]}
  // — they report, they never raise.

  app.post(
    "/lenses/:lensId/validate",
    {
      schema: {
        tags: ["modeling"],
        params: LensIdParams,
        response: { 200: ValidationResult },
      },
    },
    async (request) =>
      service.validateLens(
        request.params.lensId,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.post(
    "/schema/validate",
    {
      schema: {
        tags: ["modeling"],
        params: OntologyParams,
        response: { 200: ValidationResult },
      },
    },
    async (request) => service.validateAll(await getModelingStore(request.params.ontologyKey)),
  );

  // --- Export / Import (transfer format) ---
  // The document carries this one ontology's design and no identity of
  // its own; import writes into the ontology the URL names.

  app.get(
    "/export",
    { schema: { tags: ["modeling"], params: OntologyParams } },
    async (request) =>
      service.getSchemaExport(await getModelingStore(request.params.ontologyKey)),
  );

  app.post(
    "/import",
    {
      schema: {
        tags: ["modeling"],
        params: OntologyParams,
        // The version's own fields are checked by the import itself.
        body: TransferEnvelope,
      },
    },
    async (request, reply) => {
      const result = await service.importSchema(
        request.body,
        await getModelingStore(request.params.ontologyKey),
        await getRuntimeStore(request.params.ontologyKey),
      );
      return reply.status(201).send(result);
    },
  );

  // --- Search settings ---
  // The keyword language set and the managed-index switches.

  app.get(
    "/search-settings",
    {
      schema: {
        tags: ["modeling"],
        params: OntologyParams,
        response: { 200: SearchSettingsResponse },
      },
    },
    async (request) =>
      service.getSearchSettings(await getModelingStore(request.params.ontologyKey)),
  );

  app.put(
    "/search-settings",
    {
      schema: {
        tags: ["modeling"],
        params: OntologyParams,
        body: SearchSettingsUpdate,
        response: { 200: SearchSettingsResponse },
      },
    },
    async (request) =>
      service.updateSearchSettings(
        request.body,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  // --- Journal settings ---
  // The journal itself is read through a lens (`runtime/journalRouter.ts`).

  app.get(
    "/journal-settings",
    {
      schema: {
        tags: ["journal"],
        summary: "Read the journal settings",
        params: OntologyParams,
        response: { 200: journal.JournalSettingsResponse.describe("The settings in force"), ...settingsRefusals },
      },
    },
    async (request) => journal.readSettings(await getModelingStore(request.params.ontologyKey)),
  );

  app.put(
    "/journal-settings",
    {
      schema: {
        tags: ["journal"],
        summary: "Change the journal settings",
        description:
          "Switching the journal off (enabled: false) deletes every entry of the ontology at once and for good, and the " +
          "journal sequence numbers start again at 1 the next time it is switched on. There is no confirmation and no " +
          "undo. An absent field stays as it is; a value already in force changes nothing. The design revision stays.",
        params: OntologyParams,
        body: journal.JournalSettingsUpdate,
        response: {
          200: journal.JournalSettingsResponse.describe("The settings now in force"),
          400: refusal("INVALID_JSON: the body is not valid JSON"),
          ...settingsRefusals,
          409: refusal("RESOURCE_CONFLICT: writes of the ontology took longer than 5 seconds; may be repeated"),
          ...invalidRequest,
        },
      },
    },
    async (request) => journal.updateSettings(request.body, await getModelingStore(request.params.ontologyKey)),
  );

  // --- Search indices ---
  // Managed and custom indices with their status; custom-index CRUD, the
  // draft preview with its cost estimate, rebuild. Definitions are parsed
  // by the service (issues by dotted path).

  app.get(
    "/search-indices",
    {
      schema: {
        tags: ["modeling"],
        params: OntologyParams,
        response: { 200: z.array(SearchIndexResponse) },
      },
    },
    async (request) =>
      searchIndices.listSearchIndices(await getModelingStore(request.params.ontologyKey)),
  );

  app.post(
    "/search-indices/preview",
    {
      schema: {
        tags: ["modeling"],
        params: OntologyParams,
        body: SearchIndexBody,
        response: { 200: SearchIndexPreviewResponse },
      },
    },
    async (request) =>
      searchIndices.previewSearchIndex(
        request.body,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.post(
    "/search-indices",
    {
      schema: {
        tags: ["modeling"],
        params: OntologyParams,
        body: SearchIndexBody,
        response: { 201: SearchIndexResponse },
      },
    },
    async (request, reply) => {
      const result = await searchIndices.createSearchIndex(
        request.body,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(201).send(result);
    },
  );

  app.get(
    "/search-indices/:indexKey",
    {
      schema: {
        tags: ["modeling"],
        params: IndexKeyParams,
        response: { 200: SearchIndexResponse },
      },
    },
    async (request) =>
      searchIndices.getSearchIndex(
        request.params.indexKey,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.put(
    "/search-indices/:indexKey",
    {
      schema: {
        tags: ["modeling"],
        params: IndexKeyParams,
        body: SearchIndexBody,
        response: { 200: SearchIndexResponse },
      },
    },
    async (request) =>
      searchIndices.updateSearchIndex(
        request.params.indexKey,
        request.body,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.delete(
    "/search-indices/:indexKey",
    {
      schema: {
        tags: ["modeling"],
        params: IndexKeyParams,
        querystring: CascadeQuery,
      },
    },
    async (request, reply) => {
      await searchIndices.deleteSearchIndex(
        request.params.indexKey,
        request.query.cascade,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(204).send();
    },
  );

  app.get(
    "/search-indices/:indexKey/status",
    {
      schema: {
        tags: ["modeling"],
        params: IndexKeyParams,
        response: { 200: IndexStatusResponse },
      },
    },
    async (request) =>
      searchIndices.getSearchIndexStatusBody(
        request.params.indexKey,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.post(
    "/search-indices/:indexKey/rebuild",
    {
      schema: {
        tags: ["modeling"],
        params: IndexKeyParams,
        response: { 202: IndexStatusResponse },
      },
    },
    async (request, reply) => {
      const result = await searchIndices.rebuildSearchIndex(
        request.params.indexKey,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(202).send(result);
    },
  );

  // --- Entity Types ---

  app.post(
    "/entity-types",
    {
      schema: {
        tags: ["modeling"],
        params: OntologyParams,
        querystring: CascadeQuery,
        body: EntityTypeCreate,
        response: { 201: EntityTypeResponse },
      },
    },
    async (request, reply) => {
      const result = await service.createEntityType(
        request.body,
        await getModelingStore(request.params.ontologyKey),
        request.query.cascade,
      );
      return reply.status(201).send(result);
    },
  );

  app.get(
    "/entity-types",
    {
      schema: {
        tags: ["modeling"],
        params: OntologyParams,
        response: { 200: z.array(EntityTypeResponse) },
      },
    },
    async (request) =>
      service.listEntityTypes(await getModelingStore(request.params.ontologyKey)),
  );

  app.get(
    "/entity-types/:entityTypeId",
    {
      schema: {
        tags: ["modeling"],
        params: EntityTypeIdParams,
        response: { 200: EntityTypeResponse },
      },
    },
    async (request) =>
      service.getEntityType(
        request.params.entityTypeId,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.put(
    "/entity-types/:entityTypeId",
    {
      schema: {
        tags: ["modeling"],
        params: EntityTypeIdParams,
        querystring: CascadeQuery,
        body: EntityTypeUpdate,
        response: { 200: EntityTypeResponse },
      },
    },
    async (request) =>
      service.updateEntityType(
        request.params.entityTypeId,
        request.body,
        await getModelingStore(request.params.ontologyKey),
        request.query.cascade,
      ),
  );

  app.delete(
    "/entity-types/:entityTypeId",
    {
      schema: {
        tags: ["modeling"],
        params: EntityTypeIdParams,
        querystring: CascadeQuery,
      },
    },
    async (request, reply) => {
      await service.deleteEntityType(
        request.params.entityTypeId,
        request.query.cascade,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(204).send();
    },
  );

  // --- Relation Types ---

  app.post(
    "/relation-types",
    {
      schema: {
        tags: ["modeling"],
        params: OntologyParams,
        body: RelationTypeCreate,
        response: { 201: RelationTypeResponse },
      },
    },
    async (request, reply) => {
      const result = await service.createRelationType(
        request.body,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(201).send(result);
    },
  );

  app.get(
    "/relation-types",
    {
      schema: {
        tags: ["modeling"],
        params: OntologyParams,
        response: { 200: z.array(RelationTypeResponse) },
      },
    },
    async (request) =>
      service.listRelationTypes(await getModelingStore(request.params.ontologyKey)),
  );

  app.get(
    "/relation-types/:relationTypeId",
    {
      schema: {
        tags: ["modeling"],
        params: RelationTypeIdParams,
        response: { 200: RelationTypeResponse },
      },
    },
    async (request) =>
      service.getRelationType(
        request.params.relationTypeId,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.put(
    "/relation-types/:relationTypeId",
    {
      schema: {
        tags: ["modeling"],
        params: RelationTypeIdParams,
        body: RelationTypeUpdate,
        response: { 200: RelationTypeResponse },
      },
    },
    async (request) =>
      service.updateRelationType(
        request.params.relationTypeId,
        request.body,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.delete(
    "/relation-types/:relationTypeId",
    {
      schema: {
        tags: ["modeling"],
        params: RelationTypeIdParams,
        querystring: CascadeQuery,
      },
    },
    async (request, reply) => {
      await service.deleteRelationType(
        request.params.relationTypeId,
        request.query.cascade,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(204).send();
    },
  );

  // --- Entity Type Properties ---

  app.post(
    "/entity-types/:entityTypeId/properties",
    {
      schema: {
        tags: ["modeling"],
        params: EntityTypeIdParams,
        querystring: CascadeQuery,
        body: PropertyDefinitionCreate,
        response: { 201: PropertyDefinitionResponse },
      },
    },
    async (request, reply) => {
      const result = await service.createProperty(
        request.params.entityTypeId,
        "EntityType",
        request.body,
        request.query.cascade,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(201).send(result);
    },
  );

  app.get(
    "/entity-types/:entityTypeId/properties",
    {
      schema: {
        tags: ["modeling"],
        params: EntityTypeIdParams,
        response: { 200: z.array(PropertyDefinitionResponse) },
      },
    },
    async (request) =>
      service.listProperties(
        request.params.entityTypeId,
        "EntityType",
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.put(
    "/entity-types/:entityTypeId/properties/:propertyId",
    {
      schema: {
        tags: ["modeling"],
        params: EntityTypePropertyParams,
        body: PropertyDefinitionUpdate,
        response: { 200: PropertyDefinitionResponse },
      },
    },
    async (request) =>
      service.updateProperty(
        request.params.entityTypeId,
        "EntityType",
        request.params.propertyId,
        request.body,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.delete(
    "/entity-types/:entityTypeId/properties/:propertyId",
    {
      schema: {
        tags: ["modeling"],
        params: EntityTypePropertyParams,
        querystring: CascadeQuery,
      },
    },
    async (request, reply) => {
      await service.deleteProperty(
        request.params.entityTypeId,
        "EntityType",
        request.params.propertyId,
        request.query.cascade,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(204).send();
    },
  );

  // --- Relation Type Properties ---

  app.post(
    "/relation-types/:relationTypeId/properties",
    {
      schema: {
        tags: ["modeling"],
        params: RelationTypeIdParams,
        querystring: CascadeQuery,
        body: PropertyDefinitionCreate,
        response: { 201: PropertyDefinitionResponse },
      },
    },
    async (request, reply) => {
      const result = await service.createProperty(
        request.params.relationTypeId,
        "RelationType",
        request.body,
        request.query.cascade,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(201).send(result);
    },
  );

  app.get(
    "/relation-types/:relationTypeId/properties",
    {
      schema: {
        tags: ["modeling"],
        params: RelationTypeIdParams,
        response: { 200: z.array(PropertyDefinitionResponse) },
      },
    },
    async (request) =>
      service.listProperties(
        request.params.relationTypeId,
        "RelationType",
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.put(
    "/relation-types/:relationTypeId/properties/:propertyId",
    {
      schema: {
        tags: ["modeling"],
        params: RelationTypePropertyParams,
        body: PropertyDefinitionUpdate,
        response: { 200: PropertyDefinitionResponse },
      },
    },
    async (request) =>
      service.updateProperty(
        request.params.relationTypeId,
        "RelationType",
        request.params.propertyId,
        request.body,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.delete(
    "/relation-types/:relationTypeId/properties/:propertyId",
    {
      schema: {
        tags: ["modeling"],
        params: RelationTypePropertyParams,
        querystring: CascadeQuery,
      },
    },
    async (request, reply) => {
      await service.deleteProperty(
        request.params.relationTypeId,
        "RelationType",
        request.params.propertyId,
        request.query.cascade,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(204).send();
    },
  );

  // --- Agents (addressed by lens key + assistant key) ---

  app.get(
    "/lenses/:lensKey/assistants/agents",
    {
      schema: {
        tags: ["modeling"],
        params: LensKeyParams,
        response: { 200: z.array(AgentConfigResponse) },
      },
    },
    async (request) =>
      service.listAgents(
        request.params.lensKey,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.get(
    "/lenses/:lensKey/assistants/agents/:assistantKey",
    {
      schema: {
        tags: ["modeling"],
        params: AssistantKeyParams,
        response: { 200: AgentConfigResponse },
      },
    },
    async (request) =>
      service.getAgent(
        request.params.lensKey,
        request.params.assistantKey,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.put(
    "/lenses/:lensKey/assistants/agents/:assistantKey",
    {
      schema: {
        tags: ["modeling"],
        params: AssistantKeyParams,
        body: AgentConfigUpsert,
        response: { 200: AgentConfigResponse, 201: AgentConfigResponse },
      },
    },
    async (request, reply) => {
      const [result, created] = await service.upsertAgent(
        request.params.lensKey,
        request.params.assistantKey,
        request.body,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(created ? 201 : 200).send(result);
    },
  );

  app.delete(
    "/lenses/:lensKey/assistants/agents/:assistantKey",
    {
      schema: { tags: ["modeling"], params: AssistantKeyParams },
    },
    async (request, reply) => {
      await service.deleteAgent(
        request.params.lensKey,
        request.params.assistantKey,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(204).send();
    },
  );

  // --- Saved Queries (addressed by lens key + query key) ---

  app.get(
    "/lenses/:lensKey/saved-queries",
    {
      schema: {
        tags: ["modeling"],
        params: LensKeyParams,
        response: { 200: z.array(SavedQueryResponse) },
      },
    },
    async (request) =>
      service.listSavedQueries(
        request.params.lensKey,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.put(
    "/lenses/:lensKey/saved-queries/:queryKey",
    {
      schema: {
        tags: ["modeling"],
        params: QueryKeyParams,
        body: SavedQueryUpsert,
        response: { 200: SavedQueryResponse, 201: SavedQueryResponse },
      },
    },
    async (request, reply) => {
      const [result, created] = await service.upsertSavedQuery(
        request.params.lensKey,
        request.params.queryKey,
        request.body,
        await getModelingStore(request.params.ontologyKey),
        await getRuntimeStore(request.params.ontologyKey),
      );
      return reply.status(created ? 201 : 200).send(result);
    },
  );

  app.delete(
    "/lenses/:lensKey/saved-queries/:queryKey",
    {
      schema: { tags: ["modeling"], params: QueryKeyParams },
    },
    async (request, reply) => {
      await service.deleteSavedQuery(
        request.params.lensKey,
        request.params.queryKey,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(204).send();
    },
  );

  // --- Search Profiles (addressed by lens key + key) ---

  app.get(
    "/lenses/:lensKey/search-profiles",
    {
      schema: {
        tags: ["modeling"],
        params: LensKeyParams,
        response: { 200: z.array(SearchProfileResponse) },
      },
    },
    async (request) =>
      service.listSearchProfiles(
        request.params.lensKey,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.put(
    "/lenses/:lensKey/search-profiles/:profileKey",
    {
      schema: {
        tags: ["modeling"],
        params: SearchProfileKeyParams,
        body: SearchProfileUpsert,
        response: { 200: SearchProfileResponse, 201: SearchProfileResponse },
      },
    },
    async (request, reply) => {
      const [result, created] = await service.upsertSearchProfile(
        request.params.lensKey,
        request.params.profileKey,
        request.body,
        await getModelingStore(request.params.ontologyKey),
        await getRuntimeStore(request.params.ontologyKey),
      );
      return reply.status(created ? 201 : 200).send(result);
    },
  );

  app.delete(
    "/lenses/:lensKey/search-profiles/:profileKey",
    {
      schema: { tags: ["modeling"], params: SearchProfileKeyParams },
    },
    async (request, reply) => {
      await service.deleteSearchProfile(
        request.params.lensKey,
        request.params.profileKey,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(204).send();
    },
  );

  // --- Runtime Skills (addressed by lens key + key) ---

  app.get(
    "/lenses/:lensKey/skills",
    {
      schema: {
        tags: ["modeling"],
        params: LensKeyParams,
        response: { 200: z.array(RuntimeSkillResponse) },
      },
    },
    async (request) =>
      service.listRuntimeSkills(
        request.params.lensKey,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.get(
    "/lenses/:lensKey/skills/:skillKey",
    {
      schema: {
        tags: ["modeling"],
        params: SkillKeyParams,
        response: { 200: RuntimeSkillResponse },
      },
    },
    async (request) =>
      service.getRuntimeSkill(
        request.params.lensKey,
        request.params.skillKey,
        await getModelingStore(request.params.ontologyKey),
      ),
  );

  app.put(
    "/lenses/:lensKey/skills/:skillKey",
    {
      schema: {
        tags: ["modeling"],
        params: SkillKeyParams,
        body: RuntimeSkillUpsert,
        response: { 200: RuntimeSkillResponse, 201: RuntimeSkillResponse },
      },
    },
    async (request, reply) => {
      const [result, created] = await service.upsertRuntimeSkill(
        request.params.lensKey,
        request.params.skillKey,
        request.body,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(created ? 201 : 200).send(result);
    },
  );

  app.delete(
    "/lenses/:lensKey/skills/:skillKey",
    {
      schema: { tags: ["modeling"], params: SkillKeyParams },
    },
    async (request, reply) => {
      await service.deleteRuntimeSkill(
        request.params.lensKey,
        request.params.skillKey,
        await getModelingStore(request.params.ontologyKey),
      );
      return reply.status(204).send();
    },
  );

  // --- Rebuild search data (per-ontology; a provider switch = run once
  // per ontology) ---

  app.post(
    "/rebuild-search-data",
    { schema: { tags: ["modeling"], params: OntologyParams } },
    async (request, reply) => {
      // The one refusal lands before any streaming starts, so it reaches
      // the client in the standard error envelope rather than mid-stream:
      // an unknown ontology key answers 404 from the binding. A missing
      // provider is not a refusal — the run then has no vectors to write
      // and says so in its summary. The run covers the saved-query
      // descriptions; search indices maintain themselves.
      const store = await getModelingStore(request.params.ontologyKey);
      const stream = Readable.from(service.rebuildSearchData(store));
      return reply.type("application/x-ndjson").send(stream);
    },
  );
};
