/** App data, REST, mounted at `…/runtime/lenses/:lensKey/app-data`; not part
 * of the ruleset mirror. Every rule lives in `appData.ts`. */
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";

import { getRuntimeStore } from "../core/ports.js";
import * as appData from "./appData.js";

const Lens = z.object({ ontologyKey: z.string(), lensKey: z.string() });
const Collection = Lens.extend({ collection: appData.CollectionName });
const AppDataRecord = Collection.extend({ key: appData.RecordKey });

export const appDataRouter: FastifyPluginAsyncZod = async (app) => {
  const tags = ["app-data"];

  app.get(
    "",
    {
      schema: {
        tags,
        params: Lens,
        querystring: appData.AppDataPageQuery,
        response: { 200: appData.AppDataCollectionsResponse },
      },
    },
    async ({ params, query }) =>
      appData.listCollections(params.lensKey, query, await getRuntimeStore(params.ontologyKey)),
  );

  app.post(
    "",
    { schema: { tags, params: Lens, body: appData.AppDataBatchBody } },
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
        params: Collection,
        querystring: appData.AppDataPageQuery,
        response: { 200: appData.AppDataRecordsResponse },
      },
    },
    async ({ params, query }) =>
      appData.listRecords(params.lensKey, params.collection, query, await getRuntimeStore(params.ontologyKey)),
  );

  app.get(
    "/:collection/:key",
    { schema: { tags, params: AppDataRecord, response: { 200: appData.AppDataRecordResponse } } },
    async ({ params }) =>
      appData.readRecord(params.lensKey, params.collection, params.key, await getRuntimeStore(params.ontologyKey)),
  );

  app.put(
    "/:collection/:key",
    {
      schema: {
        tags,
        params: AppDataRecord,
        body: appData.AppDataWriteBody,
        response: { 200: appData.AppDataRecordResponse, 201: appData.AppDataRecordResponse },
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
    { schema: { tags, params: AppDataRecord } },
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
