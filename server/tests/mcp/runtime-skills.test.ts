/**
 * Runtime skills on the runtime MCP server (`mcp/runtimeSkills.ts`): the
 * lens's records listed, fetched by URI and read back with the digest and
 * size of their entry, the SKILL.md generated from key, description and
 * content. Only the mount's own lens is reachable: a key another lens holds
 * is not served, nor a built-in skill. A lens without skills lists none,
 * every role level reads them, and a ruleset mount serves the same skills
 * once its ruleset exists. A skill is served only where the connection has
 * every affordance it requires: the writing ones follow the lower of the
 * ruleset's level and the caller's role.
 */

import { createHash } from "node:crypto";

import type { Client } from "@modelcontextprotocol/client";
import { SKILLS_EXTENSION_ID, SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { connectServer } from "../mcpClient.js";
import type { WriteAccess } from "../../src/core/ports.js";
import type { RuntimeSkill } from "../../src/core/runtimeSkill.js";
import { invalidateLoadedSchemaCache } from "../../src/runtime/schemaCache.js";
import type { Binding } from "../../src/runtime/writeAccess.js";
import { createMockRuntimeStore, makeFullSchema, type MockRuntimeStore } from "../runtime/helpers.js";

const holder: { store: MockRuntimeStore } = { store: createMockRuntimeStore() };

vi.mock("../../src/core/ports.js", () => ({
  getModelingStore: async () => ({}),
  getRuntimeStore: async () => holder.store,
  getSearchIndexStore: async () => holder.store.indices,
}));

const { createRuntimeMcpServer } = await import("../../src/mcp/runtime.js");
const { runtimeSkillMarkdown } = await import("../../src/mcp/runtimeSkills.js");

const GUIDE: RuntimeSkill = {
  key: "find-people",
  description: 'Find people: by "name" or role.\nUse it before list_entities.',
  requires: ["entities", "search"],
  content: "# Find people\n\nSearch first, then read.\n",
};
const NUMBER: RuntimeSkill = { key: "123", description: "true", requires: [], content: "Numbers stay text." };
const ELSEWHERE: RuntimeSkill = { key: "only-elsewhere", description: "Another lens's skill.", requires: [], content: "Not here." };

/** One skill per rung of write access, and one that only reads. */
const writing = (key: string, requires: RuntimeSkill["requires"]): RuntimeSkill => ({
  key, description: `Needs ${requires.join(", ")}.`, requires, content: key,
});
const READS = writing("read-people", ["entities", "query", "savedQueries", "searchProfiles", "documents"]);
const PROPOSES = writing("propose-change", ["entities", "stage"]);
const COMMITS = writing("commit-change", ["stage", "commit"]);
const WRITES = writing("write-directly", ["write"]);

/** Lens `all` holds GUIDE and NUMBER, lens `other` a namesake of GUIDE and
 * ELSEWHERE, lens `empty` nothing. */
const SKILLS: Record<string, RuntimeSkill[]> = {
  all: [NUMBER, GUIDE],
  other: [{ ...GUIDE, description: "The other lens's namesake.", content: "Other body." }, ELSEWHERE],
  empty: [],
  writes: [READS, PROPOSES, COMMITS, WRITES],
};

const RULESETS: Record<string, WriteAccess> = { "agent-a": "none", proposer: "propose", trusted: "full" };

let client: Client | undefined;

async function connect(lensKey: string, binding?: Binding, role: WriteAccess = "full"): Promise<SkillsClient> {
  client = await connectServer("runtime-skills-tests", () => createRuntimeMcpServer("test_ont", lensKey, binding, role));
  return new SkillsClient(client);
}

beforeEach(() => {
  holder.store = createMockRuntimeStore();
  invalidateLoadedSchemaCache();
  holder.store.getFullSchemaWithLensInclusions.mockImplementation(async (lensKey: string) =>
    lensKey in SKILLS ? makeFullSchema({ lensKey }) : null,
  );
  holder.store.getRuntimeSkills.mockImplementation(async (lensKey: string) =>
    (SKILLS[lensKey] ?? []).map((skill) => ({ ...skill })),
  );
  holder.store.rulesetStore.get.mockImplementation(async (key: string) =>
    key in RULESETS ? { key, anchor: null, anchorFound: false, writeAccess: RULESETS[key] } : null,
  );
});

afterEach(async () => {
  await client?.close();
  client = undefined;
});

describe("the SKILL.md of a runtime skill", () => {
  it("carries the key as name, the description, and the content as its body", () => {
    expect(runtimeSkillMarkdown(GUIDE)).toBe(
      '---\nname: "find-people"\ndescription: "Find people: by \\"name\\" or role.\\nUse it before list_entities."\n---\n' +
        "# Find people\n\nSearch first, then read.\n",
    );
  });

  it("keeps a description with Unicode line separators on its frontmatter line", () => {
    const text = runtimeSkillMarkdown({ ...GUIDE, description: "One --- two" });
    expect(text.split("\n")[2]).toBe('description: "One\\u2028---\\u2029two"');
  });
});

describe("a runtime server", () => {
  it("declares the skills extension, advertises no list changes and lists the lens's skills", async () => {
    const skills = await connect("all");
    expect(skills.supported).toBe(true);
    const capabilities = client!.getServerCapabilities()!;
    expect(capabilities.extensions?.[SKILLS_EXTENSION_ID]).toBeDefined();
    expect(capabilities.resources?.listChanged).toBe(false);
    expect(capabilities.tools?.listChanged).toBe(false);
    const { skills: listed } = await skills.list();
    expect(listed.map((skill) => skill.uri)).toEqual(["skill://123/SKILL.md", "skill://find-people/SKILL.md"]);
    // The frontmatter reads back exactly as stored: quotes, newline, a numeric key.
    expect(listed.map((skill) => skill.frontmatter)).toEqual([
      { name: "123", description: "true" },
      { name: "find-people", description: GUIDE.description },
    ]);
  });

  it("gets a skill by its SKILL.md URI and reads the file its entry describes", async () => {
    const skills = await connect("all");
    const uri = "skill://find-people/SKILL.md";
    const { skill } = await skills.get(uri);
    expect(skill.uri).toBe(uri);
    const file = await skills.read(skill);
    expect(file.verified).toBe(true);
    expect(file.body).toBe(GUIDE.content);
    const resource = skill.resources.find((entry) => entry.uri === uri)!;
    expect(file.bytes.byteLength).toBe(resource.size);
    expect(`sha256:${createHash("sha256").update(file.bytes).digest("hex")}`).toBe(resource.digest);
    const read = await client!.readResource({ uri });
    expect(read.contents[0]).toMatchObject({ uri, mimeType: "text/markdown", text: runtimeSkillMarkdown(GUIDE) });
  });

  it("serves its own namesake of another lens's skill and never another lens's skill", async () => {
    const skills = await connect("other");
    const { skill } = await skills.get("skill://find-people/SKILL.md");
    expect(skill.frontmatter.description).toBe("The other lens's namesake.");
    expect((await skills.read(skill)).body).toBe("Other body.");

    const own = await connect("all");
    await expect(own.get("skill://only-elsewhere/SKILL.md")).rejects.toThrow(/No skill is served/);
    await expect(client!.readResource({ uri: "skill://only-elsewhere/SKILL.md" })).rejects.toThrow(/not found/i);
    // Nor a built-in skill of the modeling mount.
    await expect(own.get("skill://property-or-relation/SKILL.md")).rejects.toThrow(/No skill is served/);
    await expect(client!.readResource({ uri: "skill://property-or-relation/SKILL.md" })).rejects.toThrow(/not found/i);
  });

  it("lists no skills for a lens without any", async () => {
    const skills = await connect("empty");
    expect(skills.supported).toBe(true);
    expect((await skills.list()).skills).toEqual([]);
  });

  it("serves the skills at the Reader level", async () => {
    const skills = await connect("all", undefined, "none");
    expect((await skills.list()).skills).toHaveLength(2);
    expect((await skills.read((await skills.get("skill://123/SKILL.md")).skill)).body).toBe(NUMBER.content);
  });

  it("serves the same skills on a ruleset mount of the lens", async () => {
    const skills = await connect("all", { rulesetKey: "agent-a", writeAccess: "none" }, "none");
    expect((await skills.list()).skills.map((skill) => skill.frontmatter.name)).toEqual(["123", "find-people"]);
    expect(holder.store.rulesetStore.get).toHaveBeenCalledWith("agent-a");
  });

  it("serves nothing on a ruleset mount whose ruleset does not exist, nor for an unknown lens", async () => {
    const skills = await connect("all", { rulesetKey: "ghost", writeAccess: "full" });
    await expect(skills.list()).rejects.toThrow(/Ruleset 'ghost' not found/);
    const unknown = await connect("ghost");
    await expect(unknown.list()).rejects.toThrow(/Lens 'ghost' not found/);
  });
});

describe("the affordances a connection has", () => {
  const names = async (skills: SkillsClient) => (await skills.list()).skills.map((skill) => skill.frontmatter.name);

  it("the plain lens at full write access is offered every skill: it reads, stages, commits and writes", async () => {
    expect(await names(await connect("writes"))).toEqual(
      ["commit-change", "propose-change", "read-people", "write-directly"],
    );
  });

  it.each<[string, WriteAccess, string[]]>([
    ["a Reader", "none", ["read-people"]],
    ["a Proposer", "propose", ["propose-change", "read-people"]],
  ])("the plain lens offers %s only what its role can do", async (_label, role, offered) => {
    expect(await names(await connect("writes", undefined, role))).toEqual(offered);
  });

  it.each<[string, WriteAccess, string[]]>([
    ["agent-a", "full", ["read-people"]],
    ["proposer", "full", ["propose-change", "read-people"]],
    ["trusted", "full", ["commit-change", "propose-change", "read-people", "write-directly"]],
    // The lower of the ruleset's level and the role decides.
    ["trusted", "propose", ["propose-change", "read-people"]],
  ])("a ruleset mount with ruleset '%s' and role level %s offers what both allow", async (ruleset, role, offered) => {
    const binding: Binding = { rulesetKey: ruleset, writeAccess: RULESETS[ruleset]! };
    expect(await names(await connect("writes", binding, role))).toEqual(offered);
  });

  it("a skill not offered is not served by its URI either", async () => {
    const skills = await connect("writes", { rulesetKey: "proposer", writeAccess: "propose" });
    await expect(skills.get("skill://commit-change/SKILL.md")).rejects.toThrow(/No skill is served/);
    await expect(client!.readResource({ uri: "skill://write-directly/SKILL.md" })).rejects.toThrow(/not found/i);
  });

  it("reads the ruleset's level afresh: a ruleset lowered later offers less", async () => {
    const skills = await connect("writes", { rulesetKey: "trusted", writeAccess: "full" });
    expect(await names(skills)).toHaveLength(4);
    holder.store.rulesetStore.get.mockResolvedValue({ key: "trusted", anchor: null, anchorFound: false, writeAccess: "none" });
    expect(await names(skills)).toEqual(["read-people"]);
  });
});
