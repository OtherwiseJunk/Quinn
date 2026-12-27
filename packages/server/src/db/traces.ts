import type { LogLine, TurnTrace } from "@quinn/shared";
import { pool } from "./pool.js";
import { env } from "../config.js";

/** Runs at startup, like ensureJournalTable: existing databases never see init.sql again. */
export async function ensureTraceTables(): Promise<void> {
  // detail is TEXT, not JSONB: JSONB rejects some strings users can send (NUL, broken surrogates)
  await pool.query(`CREATE TABLE IF NOT EXISTS turn_traces (
    id UUID PRIMARY KEY,
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    channel_name TEXT NOT NULL,
    user_id TEXT NOT NULL,
    user_name TEXT NOT NULL,
    message_id TEXT NOT NULL,
    message TEXT NOT NULL,
    thought TEXT,
    reply TEXT,
    actions TEXT[] NOT NULL DEFAULT '{}',
    flags TEXT[] NOT NULL DEFAULT '{}',
    error TEXT,
    duration_ms INTEGER NOT NULL,
    detail TEXT,
    started_at TIMESTAMPTZ NOT NULL
  )`);
  await pool.query("CREATE INDEX IF NOT EXISTS idx_turn_traces_started ON turn_traces(started_at DESC)");
  await pool.query(`CREATE TABLE IF NOT EXISTS stored_logs (
    id BIGSERIAL PRIMARY KEY,
    service TEXT NOT NULL,
    turn_id UUID,
    level TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL
  )`);
  await pool.query("CREATE INDEX IF NOT EXISTS idx_stored_logs_created ON stored_logs(created_at DESC)");
  await pool.query("CREATE INDEX IF NOT EXISTS idx_stored_logs_turn ON stored_logs(turn_id)");
}

/** The MCP container's login: can read the two debug tables and nothing else. */
export async function ensureMcpRole(password: string): Promise<void> {
  const quoted = `'${password.replaceAll("'", "''")}'`;
  if (password.includes("\\")) throw new Error("MCP_DB_PASSWORD must not contain a backslash");
  const { rows } = await pool.query("SELECT 1 FROM pg_roles WHERE rolname = 'quinn_mcp'");
  await pool.query(`${rows.length > 0 ? "ALTER" : "CREATE"} ROLE quinn_mcp LOGIN PASSWORD ${quoted}`);
  await pool.query("ALTER ROLE quinn_mcp SET default_transaction_read_only = on");
  await pool.query("ALTER ROLE quinn_mcp SET statement_timeout = '15s'");
  await pool.query("GRANT SELECT ON turn_traces, stored_logs TO quinn_mcp");
}

// Postgres text can't hold NUL characters
const clean = (s: string) => s.replaceAll("\0", "");
const cleanOrNull = (s: string | null) => (s === null ? null : clean(s));

export async function insertTrace(t: TurnTrace): Promise<void> {
  await pool.query(
    `INSERT INTO turn_traces
       (id, guild_id, channel_id, channel_name, user_id, user_name, message_id, message,
        thought, reply, actions, flags, error, duration_ms, detail, started_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
     ON CONFLICT (id) DO NOTHING`,
    [
      t.id, t.guildId, t.channelId, t.channelName, t.userId, clean(t.userName), t.messageId, clean(t.message),
      cleanOrNull(t.thought), cleanOrNull(t.reply), t.actions.map(clean), t.flags, cleanOrNull(t.error),
      t.durationMs, JSON.stringify(t.events), t.startedAt,
    ]
  );
}

export async function insertLogs(service: string, lines: LogLine[]): Promise<void> {
  if (lines.length === 0) return;
  await pool.query(
    `INSERT INTO stored_logs (service, turn_id, level, message, created_at)
     SELECT $1, * FROM UNNEST($2::uuid[], $3::text[], $4::text[], $5::timestamptz[])`,
    [
      service,
      lines.map((l) => l.turnId),
      lines.map((l) => l.level),
      lines.map((l) => clean(l.message)),
      lines.map((l) => l.createdAt),
    ]
  );
}

/** Full detail and logs go first; the turn summaries stay longer. */
export async function cleanupTraces(): Promise<void> {
  await pool.query(
    "UPDATE turn_traces SET detail = NULL WHERE detail IS NOT NULL AND started_at < NOW() - make_interval(days => $1)",
    [env.traceDetailDays]
  );
  await pool.query("DELETE FROM stored_logs WHERE created_at < NOW() - make_interval(days => $1)", [env.traceDetailDays]);
  await pool.query("DELETE FROM turn_traces WHERE started_at < NOW() - make_interval(days => $1)", [env.traceSummaryDays]);
}
