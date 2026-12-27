/** Something that happened during a turn. `type` says what; the rest depends on it. */
export interface TraceEvent {
  type: string;
  /** Milliseconds since the turn started. */
  atMs: number;
  [key: string]: unknown;
}

/** Everything that happened while Quinn handled one message. */
export interface TurnTrace {
  id: string;
  guildId: string;
  channelId: string;
  channelName: string;
  userId: string;
  userName: string;
  messageId: string;
  message: string;
  startedAt: string;
  durationMs: number;
  thought: string | null;
  reply: string | null;
  /** What Quinn did, as facts recorded by the bot. */
  actions: string[];
  /** Things worth investigating, e.g. "cutoff", "rejected_call", "discipline". */
  flags: string[];
  error: string | null;
  events: TraceEvent[];
}

export type LogLevel = "info" | "warn" | "error";

export interface LogLine {
  turnId: string | null;
  level: LogLevel;
  message: string;
  createdAt: string;
}
