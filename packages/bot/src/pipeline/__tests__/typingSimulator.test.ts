import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { calculateTypingDelay } from "../typingSimulator.js";

describe("calculateTypingDelay", () => {
  const originalRandom = Math.random;

  beforeEach(() => {
    Math.random = () => 0.5; // variance = (0.5 - 0.5) * 1000 = 0
  });

  afterEach(() => {
    Math.random = originalRandom;
  });

  it("returns >= 500ms for empty content", () => {
    const result = calculateTypingDelay(0);
    expect(result).toBeGreaterThanOrEqual(500);
  });

  it("takes 50ms per character up to 8 seconds", () => {
    expect(calculateTypingDelay(100)).toBe(5_000);
    expect(calculateTypingDelay(160)).toBe(8_000);
  });

  it("approaches 9 seconds without ever reaching it", () => {
    Math.random = () => 1; // the most variance
    const delays = [170, 200, 450, 1230, 4_000, 100_000].map(calculateTypingDelay);
    expect(delays).toEqual(delays.toSorted((a, b) => a - b));
    expect(new Set(delays).size).toBe(delays.length);
    expect(delays[0]).toBeGreaterThan(8_000);
    expect(delays.at(-1)).toBeLessThan(9_000);
  });

  it("scales with content length", () => {
    const short = calculateTypingDelay(5);
    const long = calculateTypingDelay(100);
    expect(long).toBeGreaterThan(short);
  });
});
