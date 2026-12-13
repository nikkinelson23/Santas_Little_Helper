/**
 * Shared LLM layer for The Merry Little Ledger.
 *
 * Every AI feature (voice-note extraction, pre-visit briefings, search,
 * gesture ideas, daily briefings) talks to Claude only through `LlmClient`.
 * Features can then be unit-tested with a fake client, and the model can
 * change in one place.
 *
 * Server only: never import this from client components.
 */
import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

/** Which job a call is for. Each maps to a model + effort in `ModelConfig`. */
export type AiTask = "extraction" | "briefing" | "search" | "suggestions";

export interface GenerateOptions {
  system: string;
  prompt: string;
  /** Picks the model and effort from config. Defaults to "suggestions". */
  task?: AiTask;
  /** Overrides the configured model for this call. Prefer leaving it unset. */
  model?: string;
  effort?: Effort;
  maxTokens?: number;
  /** For usage logging and rate limits (infra's client.ts hooks). */
  accountId?: string;
}

export interface LlmClient {
  /** Returns output validated against `schema` (Claude structured outputs). */
  generateJson<S extends z.ZodType>(opts: GenerateOptions & { schema: S }): Promise<z.infer<S>>;
  generateText(opts: GenerateOptions): Promise<string>;
}

export interface ModelChoice {
  model: string;
  effort: Effort;
}
export type ModelConfig = Record<AiTask, ModelChoice>;

/**
 * Defaults to Claude Opus 5.5 everywhere. The architecture plan suggests a
 * cheaper model for extraction; to try that, set SLH_MODEL_EXTRACTION
 * (e.g. claude-sonnet-5-5 or claude-haiku-5-5) and compare on the eval set.
 */
export function defaultModelConfig(env: Record<string, string | undefined> = process.env): ModelConfig {
  const base = env.SLH_MODEL ?? "claude-opus-5-5";
  return {
    extraction: { model: env.SLH_MODEL_EXTRACTION ?? base, effort: "medium" },
    briefing: { model: env.SLH_MODEL_BRIEFING ?? base, effort: "medium" },
    search: { model: env.SLH_MODEL_SEARCH ?? base, effort: "low" },
    suggestions: { model: env.SLH_MODEL_SUGGESTIONS ?? base, effort: "medium" },
  };
}

export class LlmRefusalError extends Error {}
export class LlmOutputError extends Error {}

export interface UsageRecord {
  accountId?: string;
  task: AiTask;
  model: string;
  usage: {
    input_tokens?: number | null;
    output_tokens?: number | null;
    cache_creation_input_tokens?: number | null;
    cache_read_input_tokens?: number | null;
  };
}

export interface ClaudeLlmClientOptions {
  /** Pass infra's getAnthropic() here. Defaults to a zero-arg client (ANTHROPIC_API_KEY). */
  client?: Anthropic;
  config?: ModelConfig;
  /** Called before each request, e.g. a per-account rate-limit check that throws. */
  beforeCall?: (info: { accountId?: string; task: AiTask }) => Promise<void> | void;
  /** Called after each request, e.g. to write app.ai_usage. */
  onUsage?: (usage: UsageRecord) => Promise<void> | void;
}

/** Models that accept server-side refusal fallbacks (`fallbacks: "default"`). */
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-sonnet-5-5", "claude-opus-5", "claude-fable-5-2", "claude-fable-5-1"]);

export class ClaudeLlmClient implements LlmClient {
  private readonly client: Anthropic;
  private readonly config: ModelConfig;
  private readonly opts: ClaudeLlmClientOptions;

  constructor(opts: ClaudeLlmClientOptions = {}) {
    this.client = opts.client ?? new Anthropic();
    this.config = opts.config ?? defaultModelConfig();
    this.opts = opts;
  }

  private async prepare(opts: GenerateOptions) {
    const task = opts.task ?? "suggestions";
    await this.opts.beforeCall?.({ accountId: opts.accountId, task });
    const choice = this.config[task];
    const model = opts.model ?? choice.model;
    const body = {
      model,
      max_tokens: opts.maxTokens ?? 16000,
      system: opts.system,
      thinking: { type: "adaptive" as const },
      messages: [{ role: "user" as const, content: opts.prompt }],
      // On a safety decline, the API re-runs the request on a fallback model.
      ...(FALLBACK_MODELS.has(model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
    };
    return { task, model, effort: opts.effort ?? choice.effort, body };
  }

  private async finish(task: AiTask, model: string, accountId: string | undefined, response: Anthropic.Beta.BetaMessage) {
    await this.opts.onUsage?.({
      accountId,
      task,
      model: response.model ?? model,
      usage: response.usage,
    });
    if (response.stop_reason === "refusal") {
      throw new LlmRefusalError(response.stop_details?.explanation ?? "Request declined");
    }
    if (response.stop_reason === "max_tokens") throw new LlmOutputError("Output hit max_tokens");
  }

  async generateJson<S extends z.ZodType>(opts: GenerateOptions & { schema: S }): Promise<z.infer<S>> {
    const { task, model, effort, body } = await this.prepare(opts);
    const response = await this.client.beta.messages.parse({
      ...body,
      output_config: { effort, format: betaZodOutputFormat(opts.schema) },
    } as Parameters<Anthropic["beta"]["messages"]["parse"]>[0]);
    await this.finish(task, model, opts.accountId, response);
    const parsed = (response as { parsed_output?: unknown }).parsed_output;
    if (parsed == null) throw new LlmOutputError("Model output did not match the schema");
    return parsed as z.infer<S>;
  }

  async generateText(opts: GenerateOptions): Promise<string> {
    const { task, model, effort, body } = await this.prepare(opts);
    const response = (await this.client.beta.messages.create({
      ...body,
      output_config: { effort },
    } as Parameters<Anthropic["beta"]["messages"]["create"]>[0])) as Anthropic.Beta.BetaMessage;
    await this.finish(task, model, opts.accountId, response);
    return response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
  }
}
