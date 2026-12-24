import type { Journal } from "./journal.js";

/** The system-level prompt context passed to Groq on every request */
export interface GroqRequestContext {
  systemPrompt: string;
  serverPrompt: string | null;
  userContext: string | null;
  adminUserContext: string | null;
  contextMessageLimit: number;
  /** Known pronouns of people in the conversation, by user ID. Filled in by the bot. */
  pronouns?: Map<string, string>;
  /** Names of the guild's custom emojis Quinn can use. Filled in by the bot. */
  customEmojiNames?: string[];
  /** Quinn's own recent thoughts and actions. Filled in by the bot. */
  journal?: Journal;
}

/** Actions accumulated from native tool calls during the agent loop. */
export interface ResolvedActions {
  reply?: { content: string; thought: string; responseType: "reply" | "standalone" };
  react?: { emoji: string };
  /** A deliberate choice to say nothing. A reply, if there is one, wins. */
  silence?: { thought: string };
  rememberUser: string[];
  rememberSelf: string[];
  forget: number[];
  updateMemories: { id: number; content: string }[];
  timeout?: { reason: string };
  /** timestamp is Unix seconds, UTC, exactly as the model guessed it. */
  scheduledMessages: { timestamp: number; content: string }[];
}

export function emptyActions(): ResolvedActions {
  return { rememberUser: [], rememberSelf: [], forget: [], updateMemories: [], scheduledMessages: [] };
}
