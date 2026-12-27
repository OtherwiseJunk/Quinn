import Groq from "groq-sdk";
import type { ChatCompletionMessageParam } from "groq-sdk/resources/chat/completions";
import { env } from "../env.js";
import { cachedTokenCount, type GroqUsage } from "./groqClient.js";

export interface ConsolidationResult {
  content: string;
  usage: GroqUsage;
}

const groq = new Groq({ apiKey: env.groqApiKey });

export async function callConsolidation(
  messages: ChatCompletionMessageParam[],
): Promise<ConsolidationResult> {
  const start = Date.now();
  const completion = await groq.chat.completions.create({
    model: env.groqConsolidationModel,
    messages,
    response_format: { type: "json_object" },
    temperature: 0.3,
    max_tokens: 4096,
  });
  const elapsed = Date.now() - start;

  const raw = completion.choices[0]?.message?.content;
  if (!raw) {
    throw new Error("Empty response from Groq (consolidation)");
  }

  const usage = completion.usage;
  console.log(
    `[Consolidation] Groq response in ${elapsed}ms (${usage?.prompt_tokens ?? "?"}→${usage?.completion_tokens ?? "?"} tokens)`
  );

  return {
    content: raw,
    usage: {
      model: env.groqConsolidationModel,
      promptTokens: usage?.prompt_tokens ?? 0,
      cachedTokens: cachedTokenCount(usage),
      completionTokens: usage?.completion_tokens ?? 0,
    },
  };
}
