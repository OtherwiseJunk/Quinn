import { describe, it, expect } from "bun:test";
import { formatSearchResult, dropStaleYears, checkSources } from "../webSearch.js";

describe("formatSearchResult", () => {
  it("returns content as-is", () => {
    expect(formatSearchResult("Bun 1.3 shipped in June.")).toBe("Bun 1.3 shipped in June.");
  });
  it("strips source markers", () => {
    expect(formatSearchResult("It shipped in June【2†L6-L10】.")).toBe("It shipped in June.");
    expect(formatSearchResult("【1†L1】")).toBe("(no results)");
  });
  it("handles null content", () => {
    expect(formatSearchResult(null)).toBe("(no results)");
  });
  it("truncates very long results", () => {
    const long = "x".repeat(10_000);
    expect(formatSearchResult(long).length).toBeLessThanOrEqual(6_100);
  });
});

describe("dropStaleYears", () => {
  const now = new Date("2026-12-27");
  it("drops a past year nobody mentioned from a query about the present", () => {
    expect(dropStaleYears("latest AI company winning AI race 2024 articles", "GPT-4 is ancient", now))
      .toBe("latest AI company winning AI race articles");
  });
  it("keeps years a user mentioned, the current year, and queries about the past", () => {
    expect(dropStaleYears("latest news on the 2024 election", "what happened with the 2024 election", now)).toContain("2024");
    expect(dropStaleYears("latest AI models 2026", "", now)).toContain("2026");
    expect(dropStaleYears("Eurovision 2024 winner", "", now)).toContain("2024");
  });
});

describe("checkSources", () => {
  const tools = [
    { type: "browser_search", search_results: { results: [
      { title: "Triathlon", url: "https://www.axios.com/2024/11/27/ai-race" },
      { title: "Lead vanishes", url: "https://fortune.com/lead/" },
    ] } },
    { type: "browser.open", search_results: { results: [{ title: "x", url: "https://www.axios.com/2024/11/27/ai-race" }] } },
  ];
  it("removes made-up links and lists the real pages", () => {
    const { text, invented } = checkSources("| Axios | https://www.axios.com/2024/11/27/ai-race | (https://theverge.com/fake).", tools);
    expect(invented).toBe(1);
    expect(text).not.toContain("theverge.com");
    expect(text).toContain("WARNING: this answer contained made-up links");
    expect(text).toContain("- Triathlon: https://www.axios.com/2024/11/27/ai-race\n");
    expect(text).toContain("https://fortune.com/lead/ (not opened");
  });
  it("accepts real links despite punctuation, markdown or tracking parameters", () => {
    expect(checkSources("See **https://fortune.com/lead** and [a](https://fortune.com/lead/?utm=1).", tools).invented).toBe(0);
  });
  it("leaves the text alone when there is no record of the search", () => {
    expect(checkSources("https://a.com", [])).toEqual({ text: "https://a.com", invented: 0 });
  });
});
