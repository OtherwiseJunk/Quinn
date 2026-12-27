import Groq from "groq-sdk";
import { env } from "../env.js";
import { traceEvent, traceFlag } from "../trace/trace.js";
import { cachedTokenCount, type GroqUsage } from "./groqClient.js";

const groq = new Groq({ apiKey: env.groqApiKey });

// Groq's built-in browser_search only works on the gpt-oss models
const SEARCH_MODEL = "openai/gpt-oss-20b";
const MAX_RESULT_CHARS = 6_000;
const MAX_COMPLETION_TOKENS = 4096;
// Source markers like 【2†L6-L10】 point at pages only the search model saw
const SOURCE_MARKER_RE = /【[^】]*】/g;

const RECENCY_RE = /\b(?:latest|newest|current(?:ly)?|recent(?:ly)?|now|today|this (?:week|month|year))\b/i;
const YEAR_RE = /\b20\d\d\b/g;
const URL_RE = /https?:\/\/[^\s<>"'|\]【】]+/g;

/**
 * The model thinks it's still the year its training data ends, and searches for things like
 * "latest AI models 2024". Drops past years from such queries unless a user mentioned them.
 */
export function dropStaleYears(query: string, userText: string, now: Date = new Date()): string {
  if (!RECENCY_RE.test(query)) return query;
  const cleaned = query.replace(YEAR_RE, (year) =>
    Number(year) < now.getUTCFullYear() && !userText.includes(year) ? "" : year
  );
  return cleaned.replace(/\s+/g, " ").trim();
}

/** Groq's record of what the search model really did. */
export interface ExecutedTool {
  type?: string;
  search_results?: { results?: Array<{ title?: string; url?: string }> };
}

function urlKey(url: string): string {
  return url.replace(/[).,;:!?*_`]+$/, "").replace(/[?#].*$/, "").replace(/^https?:\/\/(?:www\.)?/, "").replace(/\/+$/, "").toLowerCase();
}

/**
 * The search model makes up plausible links. Removes any it never came across, and lists
 * the pages it really found, so the main model has working links to fetch.
 */
export function checkSources(text: string, tools: ExecutedTool[]): { text: string; invented: number } {
  const found = new Map<string, { title: string; url: string; opened: boolean }>();
  for (const tool of tools) {
    const opened = tool.type === "browser.open";
    for (const { title, url } of tool.search_results?.results ?? []) {
      if (!url) continue;
      const known = found.get(urlKey(url));
      if (known) known.opened ||= opened;
      else found.set(urlKey(url), { title: title ?? url, url, opened });
    }
  }
  if (found.size === 0) return { text, invented: 0 };

  let invented = 0;
  const checked = text.replace(URL_RE, (url) => {
    if (found.has(urlKey(url))) return url;
    invented++;
    return "[made-up link removed]";
  });
  const list = [...found.values()].map((p) => `- ${p.title}: ${p.url}${p.opened ? "" : " (not opened, only the title was seen)"}`);
  const warning = invented > 0
    ? "\n\nWARNING: this answer contained made-up links. Don't trust or mention the articles they belonged to."
    : "";
  return { text: `${checked}${warning}\n\nPages the search really found:\n${list.join("\n")}`, invented };
}

export function isWebSearchEnabled(): boolean {
  return true; // same Groq API key; no extra secret needed
}

export function formatSearchResult(content: string | null): string {
  const text = content?.replace(SOURCE_MARKER_RE, "").trim();
  if (!text) return "(no results)";
  if (text.length <= MAX_RESULT_CHARS) return text;
  return text.slice(0, MAX_RESULT_CHARS) + "\n...(truncated)";
}

/** @param userText what users said in the conversation, to tell years they asked about from stale ones */
export async function webSearch(rawQuery: string, userText: string): Promise<{ text: string; usage: GroqUsage }> {
  const query = dropStaleYears(rawQuery, userText);
  const start = Date.now();
  const completion = await groq.chat.completions.create({
    model: SEARCH_MODEL,
    messages: [
      {
        role: "user",
        content:
          `Today is ${new Date().toUTCString().slice(0, 16)}. Search the web, open the most useful pages, and write a short answer with the facts they state: names, numbers and dates. Never answer with only links. Say how old your sources are. ` +
          `Prefer recent ones unless asked about the past. Write out the full URL of each source, copied exactly from the search results: ${query}`,
      },
    ],
    max_tokens: MAX_COMPLETION_TOKENS,
    // The SDK doesn't type built-in tools or reasoning_effort yet; cast is deliberate.
    ...({ tools: [{ type: "browser_search" }], tool_choice: "required", reasoning_effort: "medium" } as object),
  });
  console.log(`[Quinn] web_search "${query}" in ${Date.now() - start}ms`);

  traceEvent("web_search", { ms: Date.now() - start, query, response: completion.choices[0]?.message });

  const message = completion.choices[0]?.message as { content?: string | null; executed_tools?: ExecutedTool[] } | undefined;
  const { text, invented } = checkSources(formatSearchResult(message?.content ?? null), message?.executed_tools ?? []);
  if (invented > 0) {
    traceFlag("invented_link");
    console.warn(`[Quinn] web_search: removed ${invented} made-up link(s)`);
  }

  const usage = completion.usage;
  return {
    text,
    usage: {
      model: SEARCH_MODEL,
      promptTokens: usage?.prompt_tokens ?? 0,
      cachedTokens: cachedTokenCount(usage),
      completionTokens: usage?.completion_tokens ?? 0,
    },
  };
}
