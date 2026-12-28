import Groq from "groq-sdk";
import type { ChatCompletionMessageParam } from "groq-sdk/resources/chat/completions";
import type { ChatCompletionTool } from "groq-sdk/resources/chat/completions";
import { env } from "../env.js";
import { newMessages, traceEvent, traceFlag } from "../trace/trace.js";
import { getTemperature } from "./temperament.js";

export interface GroqUsage {
  model: string;
  /** Includes cachedTokens. */
  promptTokens: number;
  /** Prompt tokens Groq served from its cache, at a lower price. */
  cachedTokens?: number;
  completionTokens: number;
}

/** The SDK doesn't type prompt_tokens_details, which Groq only sends on a cache hit. */
export function cachedTokenCount(usage: unknown): number {
  const details = (usage as { prompt_tokens_details?: { cached_tokens?: number } } | undefined)?.prompt_tokens_details;
  return details?.cached_tokens ?? 0;
}

export interface RawCallResult {
  content: string | null;
  toolCalls: { id: string; name: string; arguments: string }[];
  usage: GroqUsage;
}

/** "auto" | "required" | force one specific function by name. */
export type ToolChoice =
  | "auto"
  | "required"
  | { type: "function"; function: { name: string } };

// Reasoning tokens count toward this. Too low and the model is cut off before it
// calls a tool, which looks like a decision to stay silent.
const MAX_COMPLETION_TOKENS = 4096;

const groq = new Groq({ apiKey: env.groqApiKey });

export async function callGroqRaw(
  model: string,
  messages: ChatCompletionMessageParam[],
  tools: ChatCompletionTool[],
  toolChoice: ToolChoice = "auto",
  maxTemperature?: number,
): Promise<RawCallResult> {
  const temperature = maxTemperature !== undefined
    ? Math.min(getTemperature(), maxTemperature)
    : getTemperature();
  const start = Date.now();
  const request = { model, temperature, toolChoice, tools: tools.map((t) => t.function.name), ...newMessages(messages) };
  const completion = await groq.chat.completions.create({
    model,
    messages,
    tools,
    tool_choice: toolChoice,
    temperature,
    max_tokens: MAX_COMPLETION_TOKENS,
  }).catch((err: unknown) => {
    const e = err as { status?: number; error?: { error?: { code?: string } } };
    traceFlag(e.error?.error?.code === "tool_use_failed" ? "rejected_call" : "model_error");
    // e.error holds the rejected generation, when there is one
    traceEvent("model_error", { ms: Date.now() - start, request, status: e.status, message: String(err), body: e.error });
    throw err;
  });
  const elapsed = Date.now() - start;
  traceEvent("model_call", {
    ms: elapsed,
    request,
    // The SDK doesn't type the message's `reasoning`, but Groq sends it for gpt-oss
    response: completion.choices[0]?.message,
    finishReason: completion.choices[0]?.finish_reason,
    usage: completion.usage,
  });
  const usage = completion.usage;
  const msg = completion.choices[0]?.message;

  console.log(
    `[Quinn] ${model} responded in ${elapsed}ms (${usage?.prompt_tokens ?? "?"}→${usage?.completion_tokens ?? "?"} tokens, ` +
    `${msg?.tool_calls?.length ?? 0} tool calls, temp=${temperature.toFixed(2)})`
  );

  if (completion.choices[0]?.finish_reason === "length") {
    traceFlag("cutoff");
    console.warn(
      `[Quinn] ${model} was CUT OFF at ${MAX_COMPLETION_TOKENS} tokens (${msg?.tool_calls?.length ?? 0} tool calls) — any silence that follows is not a choice`
    );
  }

  return {
    content: msg?.content ?? null,
    toolCalls: (msg?.tool_calls ?? []).map((tc) => ({
      id: tc.id,
      name: tc.function.name,
      arguments: tc.function.arguments,
    })),
    usage: {
      model,
      promptTokens: usage?.prompt_tokens ?? 0,
      cachedTokens: cachedTokenCount(usage),
      completionTokens: usage?.completion_tokens ?? 0,
    },
  };
}
