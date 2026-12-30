/** The journal, REST, mounted at `…/runtime/lenses/:lensKey/journal` and
 * below the ruleset mirror (`rulesetRouter.ts`). Every rule lives in
 * `journal.ts`; the settings are a modeling route. */
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";

import { getRuntimeStore } from "../core/ports.js";
import * as journal from "./journal.js";
import { accessRefusals, invalidRequest, LENS_NOT_FOUND, refusal } from "./refusals.js";
import { LensParams } from "./router.js";

const Entry = LensParams.extend({ seq: journal.JournalSeq });
const EntryObject = Entry.extend({ objectId: z.string().describe("The id of the entity or relation") });

const NOT_SHOWN = "never there, no longer kept or not shown by the lens";
const reading = {
  ...accessRefusals("the caller has no Reader, Proposer or Writer role on the lens"),
  404: refusal(LENS_NOT_FOUND),
  409: refusal("RESOURCE_CONFLICT with details.code JOURNAL_OFF: the journal of the ontology is off"),
  ...invalidRequest,
};

export const journalRouter: FastifyPluginAsyncZod = async (app) => {
  const tags = ["journal"];

  app.get(
    "",
    {
      schema: {
        tags,
        summary: "List journal entries",
        description:
          "With after, the entries that followed it, ascending; otherwise the newest, or those before before, descending. " +
          "The lens and objectId apply before limit: fewer entries than limit mean there are no more in that direction, " +
          "and a missing journal sequence number means that the lens shows nothing of that entry. To follow the journal, " +
          "ask with the last number remembered; after a page that is not full remember head. after below oldest - 1 means " +
          "that entries have been deleted: read the data again.",
        params: LensParams,
        querystring: journal.JournalQuery,
        response: {
          200: journal.JournalResponse.describe("The entries, without values"),
          ...reading,
          422: refusal(
            "VALIDATION_ERROR: a parameter breaks its rule (details.errors), or after is greater than head (details.fields.after)",
          ),
        },
      },
    },
    async ({ params, query }) =>
      journal.listEntries(params.lensKey, query, await getRuntimeStore(params.ontologyKey)),
  );

  app.get(
    "/:seq",
    {
      schema: {
        tags,
        summary: "Read a journal entry's objects",
        description:
          "A page of the entry's objects, without values. A stored entry never changes. With an objectId that matches " +
          "nothing in it, objects is empty.",
        params: Entry,
        querystring: journal.JournalEntryQuery,
        response: {
          200: journal.JournalEntryResponse.describe("The entry and a page of its objects"),
          ...reading,
          404: refusal(`${LENS_NOT_FOUND}; or the entry was ${NOT_SHOWN}`),
        },
      },
    },
    async ({ params, query }) =>
      journal.readEntry(params.lensKey, params.seq, query, await getRuntimeStore(params.ontologyKey)),
  );

  app.get(
    "/:seq/objects/:objectId",
    {
      schema: {
        tags,
        summary: "Read an object's values in a journal entry",
        description: "The values before and after the entry, documents in full text.",
        params: EntryObject,
        response: {
          200: journal.JournalObjectResponse.describe("The object with its values"),
          ...reading,
          404: refusal(`${LENS_NOT_FOUND}; or the entry or the object in it was ${NOT_SHOWN}`),
        },
      },
    },
    async ({ params }) =>
      journal.readObject(params.lensKey, params.seq, params.objectId, await getRuntimeStore(params.ontologyKey)),
  );
};
