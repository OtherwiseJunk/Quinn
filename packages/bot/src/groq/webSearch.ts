import Groq from "groq-sdk";
import { env } from "../env.js";
import { traceEvent } from "../trace/trace.js";
import { cachedTokenCount, type GroqUsage } from "./groqClient.js";

const groq = new Groq({ apiKey: env.groqApiKey });

// Groq's built-in browser_search only works on the gpt-oss models
const SEARCH_MODEL = "openai/gpt-oss-20b";
const MAX_RESULT_CHARS = 6_000;
const MAX_COMPLETION_TOKENS = 4096;
// Source markers like 【2†L6-L10】 point at pages only the search model saw
const SOURCE_MARKER_RE = /【[^】]*】/g;

export function isWebSearchEnabled(): boolean {
  return true; // same Groq API key; no extra secret needed
}

export function formatSearchResult(content: string | null): string {
  const text = content?.replace(SOURCE_MARKER_RE, "").trim();
  if (!text) return "(no results)";
  if (text.length <= MAX_RESULT_CHARS) return text;
  return text.slice(0, MAX_RESULT_CHARS) + "\n...(truncated)";
}

export async function webSearch(query: string): Promise<{ text: string; usage: GroqUsage }> {
  const start = Date.now();
  const completion = await groq.chat.completions.create({
    model: SEARCH_MODEL,
    messages: [
      {
        role: "user",
        content: `Search the web and answer concisely. Write out the full URL of each source: ${query}`,
      },
    ],
    max_tokens: MAX_COMPLETION_TOKENS,
    // The SDK doesn't type built-in tools or reasoning_effort yet; cast is deliberate.
    ...({ tools: [{ type: "browser_search" }], tool_choice: "required", reasoning_effort: "low" } as object),
  });
  console.log(`[Quinn] web_search "${query}" in ${Date.now() - start}ms`);

  traceEvent("web_search", { ms: Date.now() - start, query, response: completion.choices[0]?.message });

  const usage = completion.usage;
  return {
    text: formatSearchResult(completion.choices[0]?.message?.content ?? null),
    usage: {
      model: SEARCH_MODEL,
      promptTokens: usage?.prompt_tokens ?? 0,
      cachedTokens: cachedTokenCount(usage),
      completionTokens: usage?.completion_tokens ?? 0,
    },
  };
}
