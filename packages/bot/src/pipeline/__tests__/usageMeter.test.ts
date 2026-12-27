import { describe, it, expect } from "bun:test";
import { PROFIT_MARGIN, PLATFORM_FEE_MULTIPLIER } from "@quinn/shared";
import { estimateCost, memoryCleanupUsage } from "../usageMeter.js";

const GROQ_INPUT_RATE = 0.11 / 1_000_000;
const GROQ_OUTPUT_RATE = 0.34 / 1_000_000;
const E2B_RATE_PER_MS = 0.000118 / 1000;
const MULTIPLIER = PROFIT_MARGIN * PLATFORM_FEE_MULTIPLIER;

describe("estimateCost", () => {
  it("returns 0 for no usage", () => {
    expect(estimateCost([])).toBe(0);
  });

  it("calculates cost for a single Groq call", () => {
    const usage = [{ model: "meta-llama/llama-4-scout-17b-16e-instruct", promptTokens: 1000, completionTokens: 500 }];
    const rawCost = 1000 * GROQ_INPUT_RATE + 500 * GROQ_OUTPUT_RATE;
    const expected = rawCost * MULTIPLIER;
    expect(estimateCost(usage)).toBeCloseTo(expected, 10);
  });

  it("accumulates multiple Groq calls", () => {
    const usages = [
      { model: "meta-llama/llama-4-scout-17b-16e-instruct", promptTokens: 1000, completionTokens: 200 },
      { model: "meta-llama/llama-4-scout-17b-16e-instruct", promptTokens: 1500, completionTokens: 300 },
    ];
    const rawCost =
      (1000 + 1500) * GROQ_INPUT_RATE + (200 + 300) * GROQ_OUTPUT_RATE;
    const expected = rawCost * MULTIPLIER;
    expect(estimateCost(usages)).toBeCloseTo(expected, 10);
  });

  it("includes E2B cost when durationMs is provided", () => {
    const usage = [{ model: "meta-llama/llama-4-scout-17b-16e-instruct", promptTokens: 500, completionTokens: 100 }];
    const e2bMs = 5000;
    const rawCost =
      500 * GROQ_INPUT_RATE + 100 * GROQ_OUTPUT_RATE + e2bMs * E2B_RATE_PER_MS;
    const expected = rawCost * MULTIPLIER;
    expect(estimateCost(usage, e2bMs)).toBeCloseTo(expected, 10);
  });

  it("ignores E2B when durationMs is 0", () => {
    const usage = [{ model: "meta-llama/llama-4-scout-17b-16e-instruct", promptTokens: 100, completionTokens: 50 }];
    expect(estimateCost(usage, 0)).toBe(estimateCost(usage));
  });

  it("applies profit margin and platform fee correctly", () => {
    // 1M input tokens + 1M output tokens
    const usage = [{ model: "meta-llama/llama-4-scout-17b-16e-instruct", promptTokens: 1_000_000, completionTokens: 1_000_000 }];
    const rawCost = 0.11 + 0.34; // $0.45
    const expected = rawCost * 1.15 * (1 / 0.70);
    expect(estimateCost(usage)).toBeCloseTo(expected, 8);
  });

  it("prices gpt-oss-120b tokens at its own rate", () => {
    const scout = estimateCost([{ model: "meta-llama/llama-4-scout-17b-16e-instruct", promptTokens: 1_000_000, completionTokens: 0 }]);
    const oss = estimateCost([{ model: "openai/gpt-oss-120b", promptTokens: 1_000_000, completionTokens: 0 }]);
    expect(oss).toBeGreaterThan(scout);
    expect(oss).toBeCloseTo(0.33 * MULTIPLIER, 8);
  });

  it("charges cached prompt tokens at the cached rate", () => {
    const usage = [{ model: "openai/gpt-oss-120b", promptTokens: 1_000_000, cachedTokens: 400_000, completionTokens: 0 }];
    expect(estimateCost(usage)).toBeCloseTo((0.6 * 0.33 + 0.4 * 0.17) * MULTIPLIER, 8);
  });

  it("bills memory cleanup to its server, with the usual markup", () => {
    const usage = { model: "openai/gpt-oss-120b", promptTokens: 2000, completionTokens: 500 };
    expect(memoryCleanupUsage("guild1", usage)).toMatchObject({
      guildId: "guild1", groqCalls: 1, groqPromptTokens: 2000, estimatedCostUsd: estimateCost([usage]),
    });
  });

  it("prices unknown models at the default model's rate", () => {
    const known = estimateCost([{ model: "openai/gpt-oss-120b", promptTokens: 500, completionTokens: 100 }]);
    const unknown = estimateCost([{ model: "who/knows", promptTokens: 500, completionTokens: 100 }]);
    expect(unknown).toBe(known);
  });

  it("adds a flat fee per web search", () => {
    const withoutSearch = estimateCost([], undefined, 0);
    const withSearch = estimateCost([], undefined, 2);
    expect(withoutSearch).toBe(0);
    expect(withSearch).toBeGreaterThan(0);
  });
});
