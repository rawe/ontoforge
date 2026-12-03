/**
 * Affordances: the fixed, coarse vocabulary a runtime skill states what it
 * needs in (`docs/capabilities/runtime-skills.md#affordances`, ADR 0038).
 * A consumer of runtime skills — a runtime MCP connection, an agent — has
 * a set of affordances; a skill is offered to it only when everything the
 * skill requires is in that set.
 *
 * Reading is cut by tool family; writing is the operation ladder of write
 * access (`runtime/writeAccess.ts`), one affordance per operation beyond
 * reading. Which tools give which read affordance is the runtime's
 * (`runtime/affordances.ts`).
 *
 * The vocabulary only grows: a new family of tools is a new affordance,
 * and an existing affordance never gains or splits its tools — that would
 * withdraw skills from consumers that had them.
 *
 * Pure — no storage, no I/O.
 */

/** The read affordances, one per family of read tools. */
export const READ_AFFORDANCES = ["entities", "documents", "search", "query", "savedQueries", "searchProfiles"] as const;

/** The write affordances: the operations of write access beyond reading. */
export const WRITE_AFFORDANCES = ["stage", "commit", "write"] as const;

export type ReadAffordance = (typeof READ_AFFORDANCES)[number];
export type WriteAffordance = (typeof WRITE_AFFORDANCES)[number];
export type Affordance = ReadAffordance | WriteAffordance;

/** Every affordance, read first. */
export const AFFORDANCES: readonly Affordance[] = [...READ_AFFORDANCES, ...WRITE_AFFORDANCES];

const KNOWN: ReadonlySet<string> = new Set(AFFORDANCES);

/** Every rule a `requires` list breaks: an unknown name, a name twice. */
export function requiresErrors(requires: readonly string[]): string[] {
  const errors: string[] = [];
  const unknown = requires.filter((name) => !KNOWN.has(name));
  if (unknown.length > 0) {
    errors.push(
      `requires names unknown affordance(s): ${unknown.map((n) => `'${n}'`).join(", ")}. ` +
        `Valid affordances: ${AFFORDANCES.join(", ")}`,
    );
  }
  const twice = requires.filter((name, i) => requires.indexOf(name) !== i);
  if (twice.length > 0) {
    errors.push(`requires names an affordance more than once: ${[...new Set(twice)].map((n) => `'${n}'`).join(", ")}`);
  }
  return errors;
}

/** Whether a consumer with `available` can use what `requires` names. */
export function satisfies(requires: readonly string[], available: ReadonlySet<string>): boolean {
  return requires.every((name) => available.has(name));
}
