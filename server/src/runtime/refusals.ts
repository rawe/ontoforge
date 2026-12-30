/** Refusals as the OpenAPI document describes them: the one error envelope
 * (`app.ts`), and per status the codes a route answers and when. */
import { z } from "zod";

export const refusal = (description: string) =>
  z
    .object({
      error: z.object({
        code: z.string(),
        message: z.string(),
        details: z.record(z.string(), z.unknown()).optional(),
      }),
    })
    .describe(description);

/** What a sign-in and a role decide, on every protected route. */
export const accessRefusals = (role: string) => ({
  401: refusal("UNAUTHENTICATED: authentication is on and the caller is not signed in"),
  403: refusal(`FORBIDDEN: ${role}`),
});

/** An unknown ontology or lens, one the caller has no role in included. */
export const LENS_NOT_FOUND = "RESOURCE_NOT_FOUND: no such ontology or lens, or not visible to the caller";

export const invalidRequest = {
  422: refusal("VALIDATION_ERROR: details.errors lists each problem as {path, message}"),
};
