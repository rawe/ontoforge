/**
 * Affordances (`core/affordance.ts`, `runtime/affordances.ts`): the
 * vocabulary's rules, the affordances a consumer's tools and write access
 * give it, and the one visibility rule — a skill is offered when everything
 * it requires is there, an allowlist only narrowing that.
 */

import { describe, expect, it } from "vitest";

import { AFFORDANCES, requiresErrors, satisfies } from "../../src/core/affordance.js";
import type { RuntimeSkill } from "../../src/core/runtimeSkill.js";
import { affordancesOf, CORE_TOOLS, offeredSkills } from "../../src/runtime/affordances.js";
import { CHAT_TOOLS } from "../../src/runtime/assistants/agents/tools.js";
import { VALID_AGENT_TOOLS } from "../../src/runtime/toolNames.js";
import { LEVELS, listsTool, TOOLS } from "../../src/runtime/writeAccess.js";
import type { WriteAccess } from "../../src/core/ports.js";

/** The tools a runtime MCP connection lists at a level. */
const mcpTools = (level: WriteAccess) => Object.keys(TOOLS).filter((name) => listsTool(level, name));

const skill = (key: string, requires: RuntimeSkill["requires"]): RuntimeSkill => ({
  key, description: key, requires, content: key,
});

describe("the vocabulary", () => {
  it("reads by tool family, writes by the operations of write access beyond reading", () => {
    expect(AFFORDANCES).toEqual([
      "entities", "documents", "search", "query", "savedQueries", "searchProfiles",
      "stage", "commit", "write",
    ]);
    const operations = new Set([...LEVELS.full].filter((operation) => operation !== "read"));
    expect(new Set(AFFORDANCES.slice(6))).toEqual(operations);
  });

  it("names every core tool among the runtime MCP connection's tools", () => {
    for (const core of Object.values(CORE_TOOLS)) {
      for (const tool of core) expect(Object.keys(TOOLS)).toContain(tool);
    }
  });

  it("refuses an unknown name and a name twice, naming the valid set", () => {
    expect(requiresErrors(["entities", "stage"])).toEqual([]);
    expect(requiresErrors([])).toEqual([]);
    expect(requiresErrors(["read", "entities", "entities", "write"])).toEqual([
      "requires names unknown affordance(s): 'read'. Valid affordances: " + AFFORDANCES.join(", "),
      "requires names an affordance more than once: 'entities'",
    ]);
  });

  it("is satisfied by a superset, and an empty list by anything", () => {
    expect(satisfies([], new Set())).toBe(true);
    expect(satisfies(["entities"], new Set(["entities", "query"]))).toBe(true);
    expect(satisfies(["entities", "stage"], new Set(["entities"]))).toBe(false);
  });
});

describe("a runtime MCP connection's affordances", () => {
  it.each<[WriteAccess, string[]]>([
    ["full", [...AFFORDANCES]],
    ["propose", ["entities", "documents", "search", "query", "savedQueries", "searchProfiles", "stage"]],
    ["none", ["entities", "documents", "search", "query", "savedQueries", "searchProfiles"]],
  ])("at %s: every read, and the writes its level allows", (level, expected) => {
    expect([...affordancesOf(mcpTools(level), level)].sort()).toEqual([...expected].sort());
  });
});

describe("an agent's affordances", () => {
  it("every grantable tool: every read but search profiles, which agents never have, and no write", () => {
    expect([...affordancesOf(VALID_AGENT_TOOLS, "none")].sort()).toEqual(
      ["documents", "entities", "query", "savedQueries", "search"],
    );
    expect([...affordancesOf(CHAT_TOOLS, "none")]).not.toContain("searchProfiles");
  });

  it("a family counts only with all its core tools; an extra tool of it is not needed", () => {
    expect(affordancesOf(["list_entities", "get_entity"], "none").has("entities")).toBe(false);
    expect(affordancesOf(["list_entities", "get_entity", "get_neighbors"], "none").has("entities")).toBe(true);
    expect(affordancesOf(["search"], "none").has("search")).toBe(false);
    // search_saved_queries needs an embedding provider; listing and running suffice.
    expect(affordancesOf(["list_saved_queries", "run_saved_query"], "none").has("savedQueries")).toBe(true);
  });
});

describe("the skills offered", () => {
  const SKILLS = Object.fromEntries(
    [
      skill("zeta-knowledge", []),
      skill("browse", ["entities"]),
      skill("propose", ["entities", "stage"]),
      skill("profiles", ["searchProfiles"]),
    ].map((s) => [s.key, s]),
  );

  it("are those whose requires the consumer has, in key order", () => {
    const agent = affordancesOf(CHAT_TOOLS, "none");
    expect(offeredSkills(SKILLS, agent).map((s) => s.key)).toEqual(["browse", "zeta-knowledge"]);
    const mcp = affordancesOf(mcpTools("full"), "full");
    expect(offeredSkills(SKILLS, mcp).map((s) => s.key)).toEqual(["browse", "profiles", "propose", "zeta-knowledge"]);
  });

  it("an allowlist narrows them and never offers a skill the consumer lacks the affordances for", () => {
    const agent = affordancesOf(CHAT_TOOLS, "none");
    expect(offeredSkills(SKILLS, agent, ["browse", "propose", "ghost"]).map((s) => s.key)).toEqual(["browse"]);
    expect(offeredSkills(SKILLS, agent, [])).toEqual([]);
  });
});
