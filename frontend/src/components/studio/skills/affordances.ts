/**
 * The affordances a runtime skill requires, as the server defines them
 * (`docs/capabilities/runtime-skills.md#affordances`): their labels, and
 * which of them an agent with given tools has. No React, no I/O —
 * unit-tested with `node --test`.
 */

import type { Affordance } from '@/api/types'

export interface AffordanceInfo {
  key: Affordance
  label: string
  /** What a skill requiring it does. */
  hint: string
}

export const READ_AFFORDANCES: readonly AffordanceInfo[] = [
  { key: 'entities', label: 'Entities', hint: 'lists, reads and traverses entities' },
  { key: 'documents', label: 'Documents', hint: 'reads the text of document properties' },
  { key: 'search', label: 'Search', hint: 'runs entity and passage searches' },
  { key: 'query', label: 'Query', hint: 'runs OQL queries' },
  { key: 'savedQueries', label: 'Saved queries', hint: 'lists and runs saved queries' },
  { key: 'searchProfiles', label: 'Search profiles', hint: 'lists and runs search profiles' },
]

export const WRITE_AFFORDANCES: readonly AffordanceInfo[] = [
  { key: 'stage', label: 'Stage', hint: 'works in a changeset' },
  { key: 'commit', label: 'Commit', hint: 'commits a changeset' },
  { key: 'write', label: 'Write', hint: 'writes without a changeset' },
]

export const AFFORDANCES: readonly AffordanceInfo[] = [...READ_AFFORDANCES, ...WRITE_AFFORDANCES]

/** The tools that must all be granted for an agent to have a read affordance; agents never have the others. */
const AGENT_CORE_TOOLS: Partial<Record<Affordance, readonly string[]>> = {
  entities: ['list_entities', 'get_entity', 'get_neighbors'],
  documents: ['get_document'],
  search: ['search', 'search_documents'],
  query: ['execute_query'],
  savedQueries: ['list_saved_queries', 'run_saved_query'],
}

/** The affordances an agent granted `tools` (null: every tool) has, as far as its allowlist decides. */
export function agentAffordances(tools: readonly string[] | null): Set<Affordance> {
  const has = (tool: string) => tools === null || tools.includes(tool)
  const affordances = new Set<Affordance>()
  for (const [affordance, core] of Object.entries(AGENT_CORE_TOOLS)) {
    if (core!.every(has)) affordances.add(affordance as Affordance)
  }
  return affordances
}

/** What a skill requires that an agent with `affordances` lacks; empty when it is offered to the agent. */
export const missingAffordances = (requires: readonly Affordance[], affordances: ReadonlySet<Affordance>): Affordance[] =>
  requires.filter((a) => !affordances.has(a))

export const affordanceLabel = (key: Affordance): string => AFFORDANCES.find((a) => a.key === key)?.label ?? key
