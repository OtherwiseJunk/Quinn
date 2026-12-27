import type { LogLevel, LogLine } from "../types/trace.js";

const FLUSH_MS = 2_000;
const MAX_BATCH = 200;
const MAX_BUFFER = 5_000;
const MAX_LINE_CHARS = 20_000;

export interface LogCaptureOptions {
  format: (args: unknown[]) => string;
  send: (lines: LogLine[]) => Promise<void>;
  /** The turn this line belongs to, or "skip" to not store it. */
  currentTurn?: () => string | null | "skip";
  redact?: (text: string) => string;
}

/**
 * Copies console output to `send` in batches. The console itself keeps working as before,
 * and a failing `send` only loses stored logs.
 */
export function captureConsole(opts: LogCaptureOptions): { flush: () => Promise<void>; restore: () => void } {
  const original = { log: console.log, warn: console.warn, error: console.error };
  let buffer: LogLine[] = [];
  let flushing = false;
  let failing = false;

  const wrap = (level: LogLevel, print: (...args: unknown[]) => void) => (...args: unknown[]) => {
    print(...args);
    const turn = opts.currentTurn?.() ?? null;
    if (turn === "skip") return;
    const text = opts.format(args).slice(0, MAX_LINE_CHARS);
    buffer.push({
      turnId: turn,
      level,
      message: opts.redact ? opts.redact(text) : text,
      createdAt: new Date().toISOString(),
    });
    if (buffer.length > MAX_BUFFER) buffer = buffer.slice(-MAX_BUFFER);
  };
  console.log = wrap("info", original.log);
  console.warn = wrap("warn", original.warn);
  console.error = wrap("error", original.error);

  async function flush(): Promise<void> {
    if (flushing) return;
    flushing = true;
    try {
      while (buffer.length > 0) {
        const batch = buffer.slice(0, MAX_BATCH);
        await opts.send(batch);
        const sent = new Set(batch);
        buffer = buffer.filter((l) => !sent.has(l));
      }
      failing = false;
    } catch (err) {
      // The original console: a captured one would feed the failure back into the buffer
      if (!failing) original.error("[Quinn] Failed to store logs, will keep retrying:", err);
      failing = true;
    } finally {
      flushing = false;
    }
  }
  const timer = setInterval(() => void flush(), FLUSH_MS);

  return {
    flush,
    restore: () => {
      clearInterval(timer);
      Object.assign(console, original);
    },
  };
}

/** Replaces known secret values, in case an error object or header dump contains one. */
export function createRedactor(secrets: (string | null | undefined)[]): (text: string) => string {
  const known = secrets.filter((s): s is string => Boolean(s) && s!.length >= 8);
  return (text) => known.reduce((t, s) => t.replaceAll(s, "[REDACTED]"), text);
}
