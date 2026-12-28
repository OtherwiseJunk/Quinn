import { PROFIT_MARGIN, PLATFORM_FEE_MULTIPLIER } from "@quinn/shared";
import type { GroqUsage } from "../groq/groqClient.js";

// Groq per-token pricing, checked 2026-12-27 on console.groq.com/docs/model/<model>.
// cached is the rate for prompt tokens Groq served from its prompt cache.
const RATES: Record<string, { input: number; cached?: number; output: number }> = {
  // Decommissioned by Groq, kept so historical usage rows still price.
  "meta-llama/llama-4-scout-17b-16e-instruct": { input: 0.11 / 1e6, output: 0.34 / 1e6 },
  "openai/gpt-oss-120b": { input: 0.33 / 1e6, cached: 0.17 / 1e6, output: 0.71 / 1e6 },
  // Used for web search. The page text it reads counts as input.
  "openai/gpt-oss-20b": { input: 0.17 / 1e6, cached: 0.09 / 1e6, output: 0.36 / 1e6 },
  // Shut down by Groq on 2026-09-21, estimated rates.
  "groq/compound-mini": { input: 0.59 / 1e6, output: 0.79 / 1e6 },
};
const DEFAULT_RATE = RATES["openai/gpt-oss-120b"];

// Built-in search fee: an ESTIMATE from the old search model, check it against an invoice.
const WEB_SEARCH_FLAT = 0.008;

// E2B pricing: default sandbox (2vCPU + 2GB)
const E2B_RATE_PER_MS = 0.000118 / 1000;

/** The nightly memory cleanup is billed to the server whose memories it cleans up. */
export function memoryCleanupUsage(guildId: string, usage: GroqUsage) {
  return {
    guildId,
    // Not caused by any one message, so there is no real channel or user
    channelId: "memory-cleanup",
    userId: "memory-cleanup",
    groqPromptTokens: usage.promptTokens,
    groqCompletionTokens: usage.completionTokens,
    groqCalls: 1,
    estimatedCostUsd: estimateCost([usage]),
  };
}

export function estimateCost(
  groqUsages: GroqUsage[],
  e2bDurationMs?: number,
  searchCount?: number,
): number {
  let rawCost = 0;

  for (const usage of groqUsages) {
    const rate = RATES[usage.model] ?? DEFAULT_RATE;
    const cachedTokens = Math.min(usage.cachedTokens ?? 0, usage.promptTokens);
    rawCost += (usage.promptTokens - cachedTokens) * rate.input;
    rawCost += cachedTokens * (rate.cached ?? rate.input);
    rawCost += usage.completionTokens * rate.output;
  }

  if (e2bDurationMs !== undefined && e2bDurationMs > 0) {
    rawCost += e2bDurationMs * E2B_RATE_PER_MS;
  }

  if (searchCount !== undefined && searchCount > 0) {
    rawCost += searchCount * WEB_SEARCH_FLAT;
  }

  return rawCost * PROFIT_MARGIN * PLATFORM_FEE_MULTIPLIER;
}
