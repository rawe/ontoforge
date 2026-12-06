/**
 * The affordances a consumer of runtime skills has, and the runtime skills
 * it is offered (`docs/capabilities/runtime-skills.md#affordances`).
 *
 * One table serves every consumer, because the runtime MCP connection and
 * the agents share their tool names (`toolNames.ts`): a read affordance is
 * there when every one of its core tools is among the consumer's tools.
 * The write affordances follow the consumer's effective write access, one
 * per operation of its level beyond reading (`writeAccess.ts`): an
 * agent's is `none`, an MCP connection's the lower of its ruleset's and
 * the caller's role.
 *
 * One rule decides visibility for every consumer: a skill is offered when
 * everything it requires is among the consumer's affordances. An agent's
 * skill allowlist narrows that further, never widens it.
 */

import { WRITE_AFFORDANCES, satisfies, type Affordance, type ReadAffordance } from "../core/affordance.js";
import type { WriteAccess } from "../core/ports.js";
import type { RuntimeSkill } from "../core/runtimeSkill.js";
import {
  TOOL_EXECUTE_QUERY,
  TOOL_GET_DOCUMENT,
  TOOL_GET_ENTITY,
  TOOL_GET_NEIGHBORS,
  TOOL_LIST_ENTITIES,
  TOOL_LIST_SAVED_QUERIES,
  TOOL_RUN_SAVED_QUERY,
  TOOL_SEARCH,
  TOOL_SEARCH_DOCUMENTS,
} from "./toolNames.js";
import { LEVELS, type Operation } from "./writeAccess.js";

/** The core tools of each read affordance. A consumer may have more of a
 * family (an MCP connection has `get_path`, `list_relations`,
 * `search_saved_queries`, …); only these decide. */
export const CORE_TOOLS: Readonly<Record<ReadAffordance, readonly string[]>> = {
  entities: [TOOL_LIST_ENTITIES, TOOL_GET_ENTITY, TOOL_GET_NEIGHBORS],
  documents: [TOOL_GET_DOCUMENT],
  search: [TOOL_SEARCH, TOOL_SEARCH_DOCUMENTS],
  query: [TOOL_EXECUTE_QUERY],
  savedQueries: [TOOL_LIST_SAVED_QUERIES, TOOL_RUN_SAVED_QUERY],
  searchProfiles: ["list_search_profiles", "run_search_profile"],
};

// The write affordances are operations of write access, name for name.
const WRITE_OPERATIONS: readonly Operation[] = WRITE_AFFORDANCES;

/** The affordances of a consumer with these tools and this write access. */
export function affordancesOf(tools: Iterable<string>, level: WriteAccess): Set<Affordance> {
  const have = new Set(tools);
  const affordances = new Set<Affordance>();
  for (const [affordance, core] of Object.entries(CORE_TOOLS) as [ReadAffordance, readonly string[]][]) {
    if (core.every((tool) => have.has(tool))) affordances.add(affordance);
  }
  for (const operation of WRITE_OPERATIONS) {
    if (LEVELS[level].has(operation)) affordances.add(operation as Affordance);
  }
  return affordances;
}

/** The skills offered to a consumer with these affordances, narrowed to
 * `allow` when it is a list; in key order. */
export function offeredSkills(
  skills: Record<string, RuntimeSkill>,
  affordances: ReadonlySet<string>,
  allow: readonly string[] | null = null,
): RuntimeSkill[] {
  return Object.values(skills)
    .filter((skill) => allow === null || allow.includes(skill.key))
    .filter((skill) => satisfies(skill.requires, affordances))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
