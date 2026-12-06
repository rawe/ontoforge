/**
 * An agent's runtime skills (`docs/capabilities/agents.md#skills`): the
 * lens's skills offered to the agent — those whose required affordances
 * its tools give (`runtime/affordances.ts`), an agent's write access being
 * `none` — narrowed to its skill allowlist.
 *
 * The agent reads them the way a skill is meant to be read: their keys,
 * descriptions and versions as a catalog in its state, and the content of
 * one only when it asks for it, with `read_skill`. The catalog is state, so
 * a later turn whose catalog changed is told so (`assistants/loop.ts`): a
 * skill whose content changed shows a new version, and an agent offered no
 * skill still has the catalog, saying there is none, so a skill withdrawn
 * mid-thread is withdrawn in the conversation too. `read_skill` exists only
 * while a skill is offered.
 */

import { createHash } from "node:crypto";

import { z } from "zod";

import type { ContextBlock, Tool } from "../../../assistants/index.js";
import type { AgentConfig } from "../../../core/ai.js";
import { NotFoundError, ValidationError } from "../../../core/exceptions.js";
import type { RuntimeSkill } from "../../../core/runtimeSkill.js";
import { affordancesOf, offeredSkills } from "../../affordances.js";
import type { TurnEntities } from "./entities.js";
import { fitValue, RESULT_CHARACTERS } from "./resultSize.js";

/** The agent tool that reads one skill's content. It is not grantable:
 * an agent has it exactly when it is offered a skill. */
export const TOOL_READ_SKILL = "read_skill";

/** The skills offered to an agent with these tools, in key order. */
export function agentSkills(
  agentConfig: AgentConfig,
  toolNames: readonly string[],
  runtimeSkills: Record<string, RuntimeSkill>,
): RuntimeSkill[] {
  return offeredSkills(runtimeSkills, affordancesOf(toolNames, "none"), agentConfig.skills);
}

/** A short digest of a skill's content: it changes whenever the content does. */
export const skillVersion = (skill: RuntimeSkill): string =>
  createHash("sha256").update(skill.content).digest("hex").slice(0, 8);

/** The catalog the agent chooses a skill from: each key with its
 * description and version, or that there is none. */
export function skillCatalog(skills: readonly RuntimeSkill[]): ContextBlock {
  if (skills.length === 0) {
    return { label: "Skills", source: "the guides the lens's designers wrote", text: "None: no skill is offered." };
  }
  return {
    label: "Skills",
    source: "the guides the lens's designers wrote, which read_skill reads; a skill read at another version is outdated",
    text: skills.map((skill) => `- ${skill.key}: ${skill.description} [version ${skillVersion(skill)}]`).join("\n"),
  };
}

/** `read_skill`, reading only the offered skills; null when there are none. */
export function readSkillTool(skills: readonly RuntimeSkill[]): Tool<TurnEntities> | null {
  if (skills.length === 0) return null;
  const byKey = new Map(skills.map((skill) => [skill.key, skill]));
  const keys = [...byKey.keys()] as [string, ...string[]];
  return {
    name: TOOL_READ_SKILL,
    description:
      "Read a skill: a guide the designers of this lens wrote for working with its data — where to start, " +
      "which search or query to run, how to read the results. The Skills block lists the skills you may " +
      "read, each key with what it helps with and when to use it. Read one when it fits the question, " +
      "before your other calls, and follow it with the tools you have. Read it again when the Skills block " +
      "shows a new version. Answers {key, version, content}, the content as Markdown.",
    input: z.strictObject({
      key: z.enum(keys).describe("The key of a skill the Skills block lists."),
    }),
    run: async (args) => {
      const skill = byKey.get(args.key as string);
      if (skill === undefined) throw new NotFoundError(`Skill '${String(args.key)}' not found. Skills: ${keys.join(", ")}`);
      return fitValue({ key: skill.key, version: skillVersion(skill), content: skill.content }, RESULT_CHARACTERS).value;
    },
    expected: (error) =>
      error instanceof NotFoundError || error instanceof ValidationError ? { error: error.message } : undefined,
  };
}
