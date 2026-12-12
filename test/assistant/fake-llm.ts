import type { z } from "zod";
import type { GenerateOptions, LlmClient } from "../../src/server/ai/llm";

/** Returns canned outputs per task, validated with the real schema. Records prompts. */
export class FakeLlm implements LlmClient {
  calls: GenerateOptions[] = [];
  constructor(private readonly outputs: Partial<Record<string, unknown | ((o: GenerateOptions) => unknown)>>) {}
  async generateJson<S extends z.ZodType>(opts: GenerateOptions & { schema: S }): Promise<z.infer<S>> {
    this.calls.push(opts);
    const out = this.outputs[opts.task ?? "suggestions"];
    const value = typeof out === "function" ? (out as (o: GenerateOptions) => unknown)(opts) : out;
    return opts.schema.parse(value);
  }
  async generateText(opts: GenerateOptions): Promise<string> {
    this.calls.push(opts);
    return String(this.outputs[opts.task ?? "suggestions"] ?? "");
  }
}
