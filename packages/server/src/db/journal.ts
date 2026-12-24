import type { Journal, JournalEntry, NewJournalEntry } from "@quinn/shared";
import { pool } from "./pool.js";

const MAX_ENTRIES = 10;
const ENTRY_HOURS = 6;
const MAX_DISCIPLINE = 5;
const RETENTION_DAYS = 7;

/** Runs at startup: postgres/init.sql only runs on a fresh database, and existing ones need this table too. */
export async function ensureJournalTable(): Promise<void> {
  await pool.query(`CREATE TABLE IF NOT EXISTS quinn_journal (
    id SERIAL PRIMARY KEY,
    guild_id TEXT NOT NULL REFERENCES server_config(guild_id) ON DELETE CASCADE,
    channel_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    user_name TEXT NOT NULL,
    message TEXT NOT NULL,
    thought TEXT,
    actions TEXT[] NOT NULL DEFAULT '{}',
    is_discipline BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query(
    "CREATE INDEX IF NOT EXISTS idx_quinn_journal_channel ON quinn_journal(guild_id, channel_id, created_at DESC)"
  );
}

function rowToEntry(row: Record<string, unknown>, channelId: string): JournalEntry {
  return {
    id: row.id as number,
    userId: row.user_id as string,
    userName: row.user_name as string,
    message: row.channel_id === channelId ? (row.message as string) : null,
    thought: row.channel_id === channelId ? (row.thought as string | null) : null,
    actions: row.actions as string[],
    isDiscipline: row.is_discipline as boolean,
    createdAt: (row.created_at as Date).toISOString(),
  };
}

export async function getJournal(guildId: string, channelId: string, userId: string): Promise<Journal> {
  const [recent, discipline] = await Promise.all([
    pool.query(
      `SELECT * FROM quinn_journal
       WHERE guild_id = $1 AND channel_id = $2 AND created_at > NOW() - make_interval(hours => $3)
       ORDER BY id DESC LIMIT $4`,
      [guildId, channelId, ENTRY_HOURS, MAX_ENTRIES]
    ),
    pool.query(
      `SELECT * FROM quinn_journal
       WHERE guild_id = $1 AND user_id = $2 AND is_discipline AND created_at > NOW() - make_interval(days => $3)
       ORDER BY id DESC LIMIT $4`,
      [guildId, userId, RETENTION_DAYS, MAX_DISCIPLINE]
    ),
  ]);
  const shown = new Set(recent.rows.map((r) => r.id as number));
  return {
    entries: recent.rows.map((r) => rowToEntry(r, channelId)).toReversed(),
    discipline: discipline.rows
      .filter((r) => !shown.has(r.id as number))
      .map((r) => rowToEntry(r, channelId))
      .toReversed(),
  };
}

export async function addJournalEntry(guildId: string, channelId: string, entry: NewJournalEntry): Promise<void> {
  await pool.query(
    `INSERT INTO quinn_journal
       (guild_id, channel_id, user_id, user_name, message, thought, actions, is_discipline)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [guildId, channelId, entry.userId, entry.userName, entry.message, entry.thought, entry.actions, entry.isDiscipline]
  );
}

export async function cleanupJournal(): Promise<void> {
  await pool.query("DELETE FROM quinn_journal WHERE created_at < NOW() - make_interval(days => $1)", [RETENTION_DAYS]);
}
