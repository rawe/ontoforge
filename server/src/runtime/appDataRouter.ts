/** App data, REST, mounted at `…/runtime/lenses/:lensKey/app-data`; not part
 * of the ruleset mirror. Every rule lives in `appData.ts`. */
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";

import { getRuntimeStore } from "../core/ports.js";
import * as appData from "./appData.js";

const Lens = z.object({ ontologyKey: z.string(), lensKey: z.string() });
const Collection = Lens.extend({ collection: appData.CollectionName });
const AppDataRecord = Collection.extend({ key: appData.RecordKey });

const refusal = (description: string) =>
  z
    .object({
      error: z.object({
        code: z.string(),
        message: z.string(),
        details: z.record(z.string(), z.unknown()).optional(),
      }),
    })
    .describe(description);

const NOT_FOUND = "RESOURCE_NOT_FOUND: no such ontology or lens, or not visible to the caller";
const NO_RECORD = `${NOT_FOUND}; with details.code APP_DATA_NOT_FOUND: no such record`;
const invalid = { 422: refusal("VALIDATION_ERROR: details.errors lists each problem as {path, message}") };
const access = {
  401: refusal("UNAUTHENTICATED: authentication is on and the caller is not signed in"),
  403: refusal("FORBIDDEN: the caller's role on the lens does not allow it"),
};
const reading = { ...access, 404: refusal(NOT_FOUND), ...invalid };
const writing = {
  ...reading,
  409: refusal("RESOURCE_CONFLICT: another app data write in the ontology took longer than 5 seconds; may be repeated"),
};
const withBody = {
  400: refusal("INVALID_JSON: the body is not valid JSON"),
  413: refusal("PAYLOAD_TOO_LARGE: the request exceeds the server's body limit"),
};
const NoContent = z.undefined();

export const appDataRouter: FastifyPluginAsyncZod = async (app) => {
  const tags = ["app-data"];

  app.get(
    "",
    {
      schema: {
        tags,
        summary: "List the collections",
        description: "Every collection with at least one record, by name. Every lens of the ontology shows the same app data.",
        params: Lens,
        querystring: appData.AppDataPageQuery,
        response: { 200: appData.AppDataCollectionsResponse.describe("A page of collections"), ...reading },
      },
    },
    async ({ params, query }) =>
      appData.listCollections(params.lensKey, query, await getRuntimeStore(params.ontologyKey)),
  );

  app.post(
    "",
    {
      schema: {
        tags,
        summary: "Put and delete several records",
        description:
          "All operations take effect or none. Each record may appear once, so their order has no meaning, and the same " +
          "list may be sent again. Deleting a missing record is no error. Needs the Writer role on the lens.",
        params: Lens,
        body: appData.AppDataBatchBody,
        response: { 204: NoContent.describe("Every operation took effect"), ...withBody, ...writing },
      },
    },
    async ({ params, body }, reply) => {
      await appData.writeBatch(params.lensKey, body, await getRuntimeStore(params.ontologyKey));
      return reply.status(204).send();
    },
  );

  app.get(
    "/:collection",
    {
      schema: {
        tags,
        summary: "List a collection's records",
        description: "By key. A collection without records is an empty page, not a 404.",
        params: Collection,
        querystring: appData.AppDataPageQuery,
        response: { 200: appData.AppDataRecordsResponse.describe("A page of records"), ...reading },
      },
    },
    async ({ params, query }) =>
      appData.listRecords(params.lensKey, params.collection, query, await getRuntimeStore(params.ontologyKey)),
  );

  app.get(
    "/:collection/:key",
    {
      schema: {
        tags,
        summary: "Read a record",
        params: AppDataRecord,
        response: { 200: appData.AppDataRecordResponse.describe("The record"), ...reading, 404: refusal(NO_RECORD) },
      },
    },
    async ({ params }) =>
      appData.readRecord(params.lensKey, params.collection, params.key, await getRuntimeStore(params.ontologyKey)),
  );

  app.put(
    "/:collection/:key",
    {
      schema: {
        tags,
        summary: "Create or replace a record",
        description: "Replaces the whole value; the last writer wins. Needs the Writer role on the lens.",
        params: AppDataRecord,
        body: appData.AppDataWriteBody,
        response: {
          200: appData.AppDataRecordResponse.describe("The record was replaced"),
          201: appData.AppDataRecordResponse.describe("The record was created"),
          ...withBody,
          ...writing,
        },
      },
    },
    async ({ params, body }, reply) => {
      const { created, record } = await appData.putRecord(
        params.lensKey,
        params.collection,
        params.key,
        body.value,
        await getRuntimeStore(params.ontologyKey),
      );
      return reply.status(created ? 201 : 200).send(record);
    },
  );

  app.delete(
    "/:collection/:key",
    {
      schema: {
        tags,
        summary: "Delete a record",
        description: "Needs the Writer role on the lens.",
        params: AppDataRecord,
        response: { 204: NoContent.describe("The record is deleted"), ...writing, 404: refusal(NO_RECORD) },
      },
    },
    async ({ params }, reply) => {
      await appData.deleteRecord(
        params.lensKey,
        params.collection,
        params.key,
        await getRuntimeStore(params.ontologyKey),
      );
      return reply.status(204).send();
    },
  );
};
