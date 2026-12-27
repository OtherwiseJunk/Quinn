import { AsyncLocalStorage } from "node:async_hooks";
import type { TurnTrace } from "@quinn/shared";

/**
 * Records everything that happens in a turn, for debugging through the MCP server.
 * The current turn is found through AsyncLocalStorage, so any code can add to it
 * without passing it around. Outside a turn, or before configureTracing, it's a no-op.
 */

interface TurnState {
  trace: TurnTrace;
  startedMs: number;
  excluded: boolean;
  recording: boolean;
  flags: Set<string>;
  lastMessages: string[];
}

interface TracingConfig {
  send: (trace: TurnTrace) => Promise<void>;
  /** Channel or category IDs that are never stored. */
  excludedIds: Set<string>;
  redact: (text: string) => string;
}

const storage = new AsyncLocalStorage<TurnState>();
let config: TracingConfig | undefined;

export function configureTracing(c: TracingConfig | undefined): void {
  config = c;
}

export type TurnInfo = Pick<
  TurnTrace,
  "guildId" | "channelId" | "channelName" | "userId" | "userName" | "messageId" | "message"
> & {
  /** The channel's category or, for a thread, its channel and that channel's category. */
  parentIds: string[];
};

export function runTurn(info: TurnInfo, fn: () => Promise<void>): Promise<void> {
  const cfg = config;
  if (!cfg) return fn();

  const { parentIds, ...rest } = info;
  const startedMs = Date.now();
  const state: TurnState = {
    trace: {
      ...rest,
      id: crypto.randomUUID(),
      startedAt: new Date(startedMs).toISOString(),
      durationMs: 0,
      thought: null,
      reply: null,
      actions: [],
      flags: [],
      error: null,
      events: [],
    },
    startedMs,
    excluded: [info.channelId, ...parentIds].some((id) => cfg.excludedIds.has(id)),
    recording: false,
    flags: new Set(),
    lastMessages: [],
  };

  return storage.run(state, async () => {
    try {
      await fn();
    } finally {
      if (state.recording) {
        state.trace.durationMs = Date.now() - startedMs;
        state.trace.flags = [...state.flags];
        const trace = JSON.parse(cfg.redact(JSON.stringify(state.trace))) as TurnTrace;
        // Not awaited: storing a trace must never hold up the bot
        cfg.send(trace).catch((err) => console.error("[Quinn] Failed to store turn trace:", err));
      }
    }
  });
}

function active(): TurnState | undefined {
  const state = storage.getStore();
  return state?.recording ? state : undefined;
}

/** Called once Quinn decides to handle the message. Messages it ignores are never stored. */
export function startRecording(): void {
  const state = storage.getStore();
  if (state && !state.excluded) state.recording = true;
}

export function traceEvent(type: string, data: Record<string, unknown>): void {
  const state = active();
  state?.trace.events.push({ ...data, type, atMs: Date.now() - state.startedMs });
}

export function traceFlag(flag: string): void {
  active()?.flags.add(flag);
}

export function traceResult(result: Partial<Pick<TurnTrace, "thought" | "reply" | "actions" | "error">>): void {
  const state = active();
  if (state) Object.assign(state.trace, result);
}

/**
 * Each model call resends the whole conversation, so only messages that differ from
 * the previous call in this turn are stored, with a count of the repeated ones.
 */
export function newMessages(messages: unknown[]): { reusedMessages: number; messages: unknown[] } {
  const state = active();
  if (!state) return { reusedMessages: 0, messages: [] };
  const serialized = messages.map((m) => JSON.stringify(m));
  let same = 0;
  while (same < serialized.length && serialized[same] === state.lastMessages[same]) same++;
  state.lastMessages = serialized;
  // Copied, because the caller keeps adding to the array
  return { reusedMessages: same, messages: serialized.slice(same).map((s) => JSON.parse(s) as unknown) };
}

/** For linking console output: the turn's ID, null outside a recorded turn, "skip" in an excluded channel. */
export function currentTurnForLogs(): string | null | "skip" {
  const state = storage.getStore();
  if (!state) return null;
  if (state.excluded) return "skip";
  return state.recording ? state.trace.id : null;
}
