/**
 * Agent configuration modeling endpoints over a mocked store, including
 * the allowlist assertions: an unknown tool name is rejected and the error
 * names the exact ten-name grantable set; a stored allowlist is read
 * without the tools agents no longer have.
 */

import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { VALID_AGENT_TOOLS } from "../../src/runtime/toolNames.js";
import { createMockRuntimeStore } from "../runtime/helpers.js";
import { createMockModelingStore, NOW, type MockModelingStore } from "./helpers.js";

const holder: { store: MockModelingStore } = { store: createMockModelingStore() };

vi.mock("../../src/core/ports.js", () => ({
  getModelingStore: async () => holder.store,
  getSearchIndexStore: async () => holder.store.searchIndices(),
  getRuntimeStore: async () => createMockRuntimeStore(),
}));

const MOCK_LENS = {
  lensId: "lens-1",
  key: "test_lens",
  name: "Test",
  description: null,
  createdAt: NOW,
  updatedAt: NOW,
};

const MOCK_AGENT = {
  agentConfigId: "ac-1",
  key: "my-agent",
  name: "My Agent",
  description: "test desc",
  systemPrompt: "You are helpful",
  tools: ["execute_query"],
  skills: ["find-people"],
  createdAt: NOW,
  updatedAt: NOW,
};

let app: FastifyInstance;

beforeAll(async () => {
  const { createApp } = await import("../../src/app.js");
  app = await createApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  holder.store = createMockModelingStore();
});

describe("list", () => {
  it("answers an empty list", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    holder.store.listAgents.mockResolvedValue([]);
    const res = await app.inject({ method: "GET", url: "/api/ontologies/onto/model/lenses/test_lens/assistants/agents" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });

  it("returns the full agent wire shape", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    holder.store.listAgents.mockResolvedValue([MOCK_AGENT]);
    const res = await app.inject({ method: "GET", url: "/api/ontologies/onto/model/lenses/test_lens/assistants/agents" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as Record<string, unknown>[];
    expect(body).toHaveLength(1);
    const agent = body[0]!;
    expect(agent.key).toBe("my-agent");
    expect(agent.name).toBe("My Agent");
    expect(agent.description).toBe("test desc");
    expect(agent.systemPrompt).toBe("You are helpful");
    expect(agent.tools).toEqual(["execute_query"]);
    expect(agent.skills).toEqual(["find-people"]);
    expect(agent).toHaveProperty("createdAt");
    expect(agent).toHaveProperty("updatedAt");
  });

  it("an unknown lens key answers 404", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/ontologies/onto/model/lenses/nonexistent/assistants/agents",
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("read one", () => {
  it("returns the agent's wire shape", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    holder.store.listAgents.mockResolvedValue([MOCK_AGENT]);
    const res = await app.inject({
      method: "GET",
      url: "/api/ontologies/onto/model/lenses/test_lens/assistants/agents/my-agent",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ key: "my-agent", name: "My Agent", tools: ["execute_query"] });
  });

  it("reads a stored allowlist without the tools agents no longer have", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    holder.store.listAgents.mockResolvedValue([
      { ...MOCK_AGENT, tools: ["get_schema", "execute_query", "list_relations", "get_entity"] },
    ]);
    const one = await app.inject({
      method: "GET",
      url: "/api/ontologies/onto/model/lenses/test_lens/assistants/agents/my-agent",
    });
    expect(one.statusCode).toBe(200);
    expect(one.json().tools).toEqual(["execute_query", "get_entity"]);
    const list = await app.inject({ method: "GET", url: "/api/ontologies/onto/model/lenses/test_lens/assistants/agents" });
    expect((list.json() as Record<string, unknown>[])[0]!.tools).toEqual(["execute_query", "get_entity"]);
  });

  it("an unknown agent key answers 404", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    holder.store.listAgents.mockResolvedValue([MOCK_AGENT]);
    const res = await app.inject({
      method: "GET",
      url: "/api/ontologies/onto/model/lenses/test_lens/assistants/agents/other",
    });
    expect(res.statusCode).toBe(404);
  });

  it("the built-in default is unknown to modeling", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    holder.store.listAgents.mockResolvedValue([]);
    const res = await app.inject({
      method: "GET",
      url: "/api/ontologies/onto/model/lenses/test_lens/assistants/agents/_default",
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("old paths", () => {
  it.each([
    ["GET", "/api/ontologies/onto/model/lenses/test_lens/ai-agents"],
    ["PUT", "/api/ontologies/onto/model/lenses/test_lens/ai-agents/my-agent"],
    ["DELETE", "/api/ontologies/onto/model/lenses/test_lens/ai-agents/my-agent"],
    ["GET", "/api/ontologies/onto/model/lenses/test_lens/retrievers"],
    ["GET", "/api/ontologies/onto/model/lenses/test_lens/retrievers/finder"],
  ] as const)("%s %s answers 404", async (method, url) => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    const res = await app.inject({ method, url, payload: method === "PUT" ? { name: "Test" } : undefined });
    expect(res.statusCode).toBe(404);
    expect(holder.store.upsertAgent).not.toHaveBeenCalled();
  });
});

describe("upsert", () => {
  it("create answers 201", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    holder.store.upsertAgent.mockResolvedValue([MOCK_AGENT, true]);
    const res = await app.inject({
      method: "PUT",
      url: "/api/ontologies/onto/model/lenses/test_lens/assistants/agents/my-agent",
      payload: {
        name: "My Agent",
        description: "test desc",
        systemPrompt: "You are helpful",
        tools: ["execute_query"],
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.key).toBe("my-agent");
    expect(body.name).toBe("My Agent");
  });

  it("replace answers 200", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    holder.store.upsertAgent.mockResolvedValue([MOCK_AGENT, false]);
    const res = await app.inject({
      method: "PUT",
      url: "/api/ontologies/onto/model/lenses/test_lens/assistants/agents/my-agent",
      payload: { name: "My Agent" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().key).toBe("my-agent");
  });

  it("an unknown lens key answers 404", async () => {
    const res = await app.inject({
      method: "PUT",
      url: "/api/ontologies/onto/model/lenses/nonexistent/assistants/agents/my-agent",
      payload: { name: "Test" },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("delete", () => {
  it("answers 204", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    holder.store.deleteAgent.mockResolvedValue(true);
    const res = await app.inject({
      method: "DELETE",
      url: "/api/ontologies/onto/model/lenses/test_lens/assistants/agents/my-agent",
    });
    expect(res.statusCode).toBe(204);
  });

  it("an unknown agent key answers 404", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    holder.store.deleteAgent.mockResolvedValue(false);
    const res = await app.inject({
      method: "DELETE",
      url: "/api/ontologies/onto/model/lenses/test_lens/assistants/agents/nonexistent",
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("key validation", () => {
  it("a key violating ^[a-z][a-z0-9_-]*$ is rejected 422", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    const res = await app.inject({
      method: "PUT",
      url: "/api/ontologies/onto/model/lenses/test_lens/assistants/agents/INVALID",
      payload: { name: "Test" },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.message).toContain("^[a-z][a-z0-9_-]*$");
  });

  it("hyphens ARE allowed, unlike type keys", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    holder.store.upsertAgent.mockResolvedValue([MOCK_AGENT, true]);
    const res = await app.inject({
      method: "PUT",
      url: "/api/ontologies/onto/model/lenses/test_lens/assistants/agents/my-agent",
      payload: { name: "Test" },
    });
    expect(res.statusCode).toBe(201);
  });

  // The cap is 64 characters, uniformly on every key kind.
  it("a key longer than 64 characters is rejected 422 naming the cap", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    const res = await app.inject({
      method: "PUT",
      url: `/api/ontologies/onto/model/lenses/test_lens/assistants/agents/${"k".repeat(65)}`,
      payload: { name: "Test" },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.message).toContain("64");
    expect(holder.store.upsertAgent).not.toHaveBeenCalled();
  });

  it("a key of exactly 64 characters is accepted", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    holder.store.upsertAgent.mockResolvedValue([
      { ...MOCK_AGENT, key: "k".repeat(64) },
      true,
    ]);
    const res = await app.inject({
      method: "PUT",
      url: `/api/ontologies/onto/model/lenses/test_lens/assistants/agents/${"k".repeat(64)}`,
      payload: { name: "Test" },
    });
    expect(res.statusCode).toBe(201);
  });

  it("the reserved '_default' key is rejected 422", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    const res = await app.inject({
      method: "PUT",
      url: "/api/ontologies/onto/model/lenses/test_lens/assistants/agents/_default",
      payload: { name: "Test" },
    });
    expect(res.statusCode).toBe(422);
  });
});

describe("tool allowlist validation", () => {
  it("an unknown tool name is rejected and the error names the valid set", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    const res = await app.inject({
      method: "PUT",
      url: "/api/ontologies/onto/model/lenses/test_lens/assistants/agents/my-agent",
      payload: { name: "Test", tools: ["nonexistent_tool"] },
    });
    expect(res.statusCode).toBe(422);
    const message = res.json().error.message as string;
    expect(message).toContain("Unknown tool(s): ['nonexistent_tool']");
    for (const tool of VALID_AGENT_TOOLS) {
      expect(message).toContain(`'${tool}'`);
    }
    expect(holder.store.upsertAgent).not.toHaveBeenCalled();
  });

  it("every write tool and the non-grantable read are OUTSIDE the set", () => {
    // The set is exactly ten names; being read-only is not sufficient.
    expect(VALID_AGENT_TOOLS.size).toBe(10);
    for (const excluded of [
      "get_schema",
      "list_relations",
      "get_relation",
      "create_entity",
      "update_entity",
      "delete_entity",
      "create_relation",
      "update_relation",
      "delete_relation",
      "edit_document",
      "write_document",
    ]) {
      expect(VALID_AGENT_TOOLS.has(excluded), excluded).toBe(false);
    }
  });

  it("the document reads ARE grantable", () => {
    expect(VALID_AGENT_TOOLS.has("get_document")).toBe(true);
    expect(VALID_AGENT_TOOLS.has("search_documents")).toBe(true);
  });

  it("a valid tool name is accepted", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    holder.store.upsertAgent.mockResolvedValue([MOCK_AGENT, true]);
    const res = await app.inject({
      method: "PUT",
      url: "/api/ontologies/onto/model/lenses/test_lens/assistants/agents/my-agent",
      payload: { name: "Test", tools: ["execute_query"] },
    });
    expect(res.statusCode).toBe(201);
  });

  it("an allowlist that names no tool is accepted and stays empty", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    holder.store.upsertAgent.mockResolvedValue([{ ...MOCK_AGENT, tools: [] }, false]);
    const res = await app.inject({
      method: "PUT",
      url: "/api/ontologies/onto/model/lenses/test_lens/assistants/agents/my-agent",
      payload: { name: "Renamed", tools: [] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().tools).toEqual([]);
    expect(holder.store.upsertAgent.mock.calls[0]![6]).toEqual([]);
  });

  it("tools=null means 'all available tools' and is accepted", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    holder.store.upsertAgent.mockResolvedValue([{ ...MOCK_AGENT, tools: null }, true]);
    const res = await app.inject({
      method: "PUT",
      url: "/api/ontologies/onto/model/lenses/test_lens/assistants/agents/my-agent",
      payload: { name: "Test", tools: null },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().tools).toBeNull();
  });
});

describe("skill allowlist", () => {
  const put = (payload: Record<string, unknown>) =>
    app.inject({ method: "PUT", url: "/api/ontologies/onto/model/lenses/test_lens/assistants/agents/my-agent", payload });

  it("absent stores an empty allowlist: a new agent reads no skill", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    holder.store.upsertAgent.mockResolvedValue([{ ...MOCK_AGENT, skills: [] }, true]);
    const res = await put({ name: "Test" });
    expect(res.statusCode).toBe(201);
    expect(holder.store.upsertAgent.mock.calls[0]![7]).toEqual([]);
    expect(res.json().skills).toEqual([]);
  });

  it("a list of keys is stored as it is, a key the lens holds no skill under included", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    holder.store.upsertAgent.mockResolvedValue([MOCK_AGENT, true]);
    const res = await put({ name: "Test", skills: ["find-people", "not-yet"] });
    expect(res.statusCode).toBe(201);
    expect(holder.store.upsertAgent.mock.calls[0]![7]).toEqual(["find-people", "not-yet"]);
  });

  it("null means every skill offered to the agent", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    holder.store.upsertAgent.mockResolvedValue([{ ...MOCK_AGENT, skills: null }, true]);
    const res = await put({ name: "Test", skills: null });
    expect(res.statusCode).toBe(201);
    expect(holder.store.upsertAgent.mock.calls[0]![7]).toBeNull();
    expect(res.json().skills).toBeNull();
  });

  it("a key no runtime skill could hold and a repeated key are refused together 422", async () => {
    holder.store.getLensByKey.mockResolvedValue(MOCK_LENS);
    const res = await put({ name: "Test", skills: ["Find_People", "a", "a"] });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.errors).toEqual([
      "skills names invalid runtime skill key(s): ['Find_People']",
      "skills names a key more than once: ['a']",
    ]);
    expect(holder.store.upsertAgent).not.toHaveBeenCalled();
  });
});

describe("cascading delete", () => {
  it("deleting the lens deletes its agents (handled by the store)", async () => {
    holder.store.deleteLens.mockResolvedValue(true);
    const res = await app.inject({ method: "DELETE", url: "/api/ontologies/onto/model/lenses/lens-1" });
    expect(res.statusCode).toBe(200);
  });
});
