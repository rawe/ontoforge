/**
 * AI configuration value types shared by modeling and runtime — agent
 * configurations and saved-query pipelines — plus the language-model
 * provider seam.
 *
 * Three providers. Two speak the OpenAI-compatible chat protocol through
 * LangChain's `ChatOpenAI`: `ollama`, whose `AI_BASE_URL` is the Ollama host
 * (the client appends `/v1`), and `openai`. The value `openai` names the wire
 * protocol, not the vendor — any endpoint speaking it is reachable through it
 * (OpenAI itself, OpenRouter, OVHcloud, vLLM, LM Studio, …) by setting
 * `AI_BASE_URL` to the API base the provider documents, version included
 * (`https://openrouter.ai/api/v1`). The third, `anthropic`, speaks
 * Anthropic's own Messages API through `ChatAnthropic`; its `AI_BASE_URL` is
 * the API host. `openai` and `anthropic` require `AI_API_KEY`; `config.ts`
 * validates every base URL (approved stack: LangChain.js / LangGraph.js).
 * With no `AI_PROVIDER` configured, no model is installed and every
 * model-running route answers `422 VALIDATION_ERROR` with
 * `details.code: "FEATURE_DISABLED"`; listing agents keeps
 * working. Tests inject a fake model via `setAiModel`.
 *
 * `AI_REASONING_EFFORT` optionally fixes how hard the model thinks — `none`,
 * `low`, `medium` or `high`, validated at config load. The OpenAI-compatible
 * providers receive it verbatim; `anthropic` receives it as Anthropic's
 * thinking mode and effort (`anthropicReasoning`). Unset sends nothing and
 * leaves the model at its own default.
 */

import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { ContextOverflowError } from "@langchain/core/errors";
import { ChatAnthropic } from "@langchain/anthropic";
import { ChatOpenAI } from "@langchain/openai";

import { settings } from "../config.js";
import { ProviderCallMetrics } from "../metrics.js";
import { ModelError, type ModelFailure } from "./exceptions.js";

/** A named language-model configuration belonging to one lens. */
export interface AgentConfig {
  key: string;
  name: string;
  description: string | null;
  systemPrompt: string | null;
  /** Allowlist of grantable tool names; `null` = all available. */
  tools: string[] | null;
  /** Allowlist of runtime skill keys, a filter on the skills offered to
   * the agent (`runtime/affordances.ts`); `null` = every one offered. */
  skills: string[] | null;
}

/** One declared saved-query parameter (always a scalar). */
export interface SavedQueryParameter {
  name: string;
  description: string;
  dataType: string;
}

/** One pipeline step: `oql` carries its query in `oql`; `search`
 * carries the entity search's request fields under their names, its
 * search text in `query`. */
export interface StepConfig {
  name: string;
  /** "oql" or "search". */
  type: string;
  oql?: string | null;
  query?: string | null;
  types?: string[] | null;
  indices?: string[] | null;
  keyword?: { match?: string } | null;
  semantic?: { minSimilarity?: number } | null;
  filter?: Record<string, string> | null;
  limit?: number | null;
  bindings?: Record<string, string> | null;
}

/** The fields a later step may bind from a `search` step's rows: the
 * found entities' references. */
export const SEARCH_STEP_FIELDS: readonly string[] = ["_id", "_entityTypeKey", "name"];

/** A stored, named, parameterized pipeline belonging to one lens. */
export interface SavedQueryConfig {
  key: string;
  name: string;
  description: string;
  steps: StepConfig[];
  parameters: SavedQueryParameter[];
}

/** The implicit default agent: `_default`-keyed (no configurable key may
 * begin with an underscore, so it can never be shadowed), undeletable,
 * no prompt of its own, unrestricted tools and skills; its description is
 * fixed. */
export const DEFAULT_AGENT_CONFIG: AgentConfig = {
  key: "_default",
  name: "Default",
  description: "Uses every read-only tool on this lens to answer.",
  systemPrompt: null,
  tools: null,
  skills: null,
};

/** The API base the chat client sends to: an Ollama host with `/v1`
 * appended, any other base URL as configured. */
export function aiEndpoint(provider: string, baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return provider === "ollama" ? `${base}/v1` : base;
}

/** Build a chat model from its provider name; throws on unknown names and
 * missing credentials — startup fails loudly rather than serving degraded. */
export function createAiModel(
  provider: string,
  modelName: string,
  baseUrl: string,
  options: { maxRetries?: number; maxTokens?: number } = {},
): BaseChatModel {
  const endpoint = aiEndpoint(provider, baseUrl);
  const retries = options.maxRetries === undefined ? {} : { maxRetries: options.maxRetries };
  const tokenLimit = options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens };
  // `reasoning_effort` rides in `modelKwargs`, which is spread verbatim into
  // the request body. This is the only path that reaches every endpoint:
  // LangChain gates its typed `reasoning` field behind a model-name test
  // (`o<digit>*` or `gpt-5*`) and silently drops the field for anything else
  // — local Ollama names, and every OpenRouter slug too, since those are
  // prefixed (`openai/gpt-5.6-luna`) and so never match. `reasoning_effort`
  // is the OpenAI-compatible spelling and OpenRouter accepts it directly,
  // normalizing it onto its own `reasoning.effort`; endpoints and models
  // that do not support it ignore the field.
  // Every call is timed as a provider request (`metrics.ts`).
  const callbacks = [new ProviderCallMetrics("ai")];
  const effort = settings.AI_REASONING_EFFORT;
  const reasoning =
    effort === null ? {} : { modelKwargs: { reasoning_effort: effort } };
  if (provider === "ollama") {
    // Ollama's OpenAI-compatible endpoint ignores the API key, but the
    // client requires one to be present.
    return new ChatOpenAI({
      model: modelName,
      apiKey: "ollama",
      configuration: { baseURL: endpoint, ...retries },
      ...retries,
      ...tokenLimit,
      ...reasoning,
      callbacks,
    });
  }
  if (provider === "openai") {
    const apiKey = settings.AI_API_KEY;
    if (!apiKey) {
      throw new Error("AI_API_KEY is required for the openai provider");
    }
    return new ChatOpenAI({
      model: modelName,
      apiKey,
      configuration: { baseURL: endpoint, ...retries },
      ...retries,
      ...tokenLimit,
      ...reasoning,
      callbacks,
    });
  }
  if (provider === "anthropic") {
    const apiKey = settings.AI_API_KEY;
    if (!apiKey) {
      throw new Error("AI_API_KEY is required for the anthropic provider");
    }
    return new ChatAnthropic({
      model: modelName,
      apiKey,
      anthropicApiUrl: endpoint,
      maxTokens: options.maxTokens ?? ANTHROPIC_MAX_TOKENS,
      ...retries,
      ...anthropicReasoning(modelName, effort),
      callbacks,
    });
  }
  throw new Error(`Unknown AI provider: '${provider}'`);
}

/** The Messages API requires an output limit. LangChain's own per-model
 * table falls back to 4,096 for a model it does not list — too tight once
 * the model thinks — so every Claude model gets the limit that table gives
 * the current ones. */
const ANTHROPIC_MAX_TOKENS = 16_384;

/** Current Claude models that reject `disabled`: thinking stays on. */
const KEEPS_THINKING = new Set([
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-fable-5-1",
  "claude-mythos-5-1",
]);

/** Whether the model keeps thinking even for `AI_REASONING_EFFORT=none`. */
export function anthropicKeepsThinking(modelName: string): boolean {
  return KEEPS_THINKING.has(modelName);
}

/** `AI_REASONING_EFFORT` in Anthropic's terms: a graded level is adaptive
 * thinking at that effort, unset sends nothing, and `none` switches thinking
 * off — or, on a model that keeps thinking, runs it at the lowest effort
 * instead (startup warns). */
export function anthropicReasoning(
  modelName: string,
  effort: string | null,
): {
  thinking?: { type: "adaptive" } | { type: "disabled" };
  outputConfig?: { effort: "low" | "medium" | "high" };
} {
  if (effort === null) return {};
  if (effort === "none") {
    if (anthropicKeepsThinking(modelName)) return { thinking: { type: "adaptive" }, outputConfig: { effort: "low" } };
    return { thinking: { type: "disabled" } };
  }
  return { thinking: { type: "adaptive" }, outputConfig: { effort: effort as "low" | "medium" | "high" } };
}

let model: BaseChatModel | null = null;

/** Startup step 4: install the configured language model, or none. */
export function initAiModel(): void {
  if (!settings.AI_PROVIDER) {
    console.info("AI_PROVIDER not set — AI endpoints disabled");
    return;
  }
  model = createAiModel(settings.AI_PROVIDER, settings.AI_MODEL, settings.AI_BASE_URL);
  const effort = settings.AI_REASONING_EFFORT;
  console.info(
    `AI model initialized: ${settings.AI_MODEL} ` +
      `(${settings.AI_PROVIDER} via ${aiEndpoint(settings.AI_PROVIDER, settings.AI_BASE_URL)}` +
      `${effort === null ? "" : `, reasoning effort ${effort}`})`,
  );
  if (settings.AI_PROVIDER === "anthropic" && effort === "none" && anthropicKeepsThinking(settings.AI_MODEL)) {
    console.warn(
      `AI_REASONING_EFFORT=none: ${settings.AI_MODEL} does not run without thinking, ` +
        "so it thinks at effort low instead",
    );
  }
}

export function closeAiModel(): void {
  model = null;
}

/** The active model, or `null` when AI is disabled. */
export function getAiModel(): BaseChatModel | null {
  return model;
}

/** Install (or clear) the active model. Startup and tests only. */
export function setAiModel(next: BaseChatModel | null): void {
  model = next;
}

/** A provider's own words for a prompt over its context window, where it
 * sends no structured code: llama.cpp, vLLM and others behind the
 * OpenAI-compatible protocol. Narrow on purpose — a plain 400 is not one. */
const CONTEXT_FULL = /context_length_exceeded|maximum context length|exceeds? the (available )?context (size|window)|prompt is too long|input tokens exceed/i;

/** Network failures that mean the provider was not reached. */
const UNREACHED = new Set([
  "ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "ETIMEDOUT", "EAI_AGAIN", "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_SOCKET",
]);

const UNREACHED_ERRORS = new Set(["TimeoutError", "APIConnectionError", "APIConnectionTimeoutError"]);

/** The reasons a provider's own error type or code names. An error sent
 * after an answer stream has started has no HTTP status: these are then
 * all that tells the reason. Anthropic's error types, then the OpenAI
 * protocol's. */
const NAMED: Record<string, ModelFailure> = {
  overloaded_error: "unavailable",
  api_error: "unavailable",
  timeout_error: "unavailable",
  rate_limit_error: "rate_limited",
  authentication_error: "misconfigured",
  permission_error: "misconfigured",
  not_found_error: "misconfigured",
  server_error: "unavailable",
  rate_limit_exceeded: "rate_limited",
};

function failureOf(error: unknown): ModelFailure {
  // A provider's failure may arrive wrapped: the reason is read from the
  // first error of the chain that tells one.
  for (let e = error, depth = 0; e !== null && typeof e === "object" && depth < 6; depth += 1) {
    const { status, code, type, name, message, lc_error_code: tag, cause } = e as Record<string, unknown>;
    if (
      ContextOverflowError.isInstance(e) || tag === "CONTEXT_OVERFLOW" || code === "context_length_exceeded" ||
      (typeof message === "string" && CONTEXT_FULL.test(message))
    ) return "context_full";
    if (status === 429 || tag === "MODEL_RATE_LIMIT") return "rate_limited";
    if (status === 401 || status === 403 || status === 404 || tag === "MODEL_AUTHENTICATION" || tag === "MODEL_NOT_FOUND") {
      return "misconfigured";
    }
    if (
      (typeof status === "number" && status >= 500) ||
      UNREACHED_ERRORS.has(String(name)) || UNREACHED_ERRORS.has(e.constructor?.name ?? "") ||
      UNREACHED.has(String(code)) || message === "fetch failed"
    ) return "unavailable";
    const named = NAMED[String(type)] ?? NAMED[String(code)];
    if (named !== undefined) return named;
    e = cause;
  }
  return "failed";
}

/**
 * What a failed model call becomes for a client: a `ModelError` naming the
 * reason the provider gave, for every provider alike. Callers check their
 * abort signal first — a cancelled call is not a model failure.
 */
export function modelFailure(error: unknown): ModelError {
  return error instanceof ModelError ? error : new ModelError(failureOf(error), error);
}

/** The reasons a model names for ending its output early, by provider:
 * the output limit, and (Anthropic) a context window filled while answering. */
const CUT_OFF: Record<string, ModelFailure> = {
  length: "answer_cut_off",
  max_tokens: "answer_cut_off",
  model_context_window_exceeded: "context_full",
};

/** The reason a model gave for ending its answer, as it gave it, if it
 * did. `fields` is where the client put the reason: a whole answer's
 * response metadata, or the fields of one chunk of a streamed one — the
 * OpenAI protocol's `finish_reason`, Anthropic's `stop_reason`. */
export function finishReason(fields: Record<string, unknown> | undefined): string | undefined {
  const reason = fields?.finish_reason ?? fields?.stop_reason;
  return typeof reason === "string" ? reason : undefined;
}

/** The failure a model's answer ended with, if it named one: the answer is
 * incomplete, and a tool call in it may be too. `fields` as for
 * `finishReason`. */
export function cutOff(fields: Record<string, unknown> | undefined): ModelError | undefined {
  const reason = CUT_OFF[finishReason(fields) ?? ""];
  return reason === undefined ? undefined : new ModelError(reason);
}

/**
 * The call options that make the provider cache a conversation that only
 * grows. Anthropic caches only on request: the top-level `cache_control`
 * puts the cache boundary on the last block and moves it on as the
 * conversation grows. OpenAI-compatible endpoints cache an unchanged
 * beginning on their own, or not at all — there is nothing to send.
 */
export function conversationCaching(model: BaseChatModel): Record<string, unknown> {
  return model instanceof ChatAnthropic ? { cache_control: { type: "ephemeral" } } : {};
}
