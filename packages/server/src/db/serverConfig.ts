import type { ServerConfig } from "@quinn/shared";
import { pool } from "./pool.js";
import { rowToServerConfig } from "./mapDbRow.js";
import { Cache } from "../lib/cache.js";

const cache = new Cache<ServerConfig>(5 * 60 * 1000); // 5 min

export async function getServerConfig(guildId: string): Promise<ServerConfig> {
  const cached = cache.get(guildId);
  if (cached) return cached;

  await pool.query(
    "INSERT INTO server_config (guild_id) VALUES ($1) ON CONFLICT (guild_id) DO NOTHING",
    [guildId]
  );
  const result = await pool.query(
    "SELECT * FROM server_config WHERE guild_id = $1",
    [guildId]
  );
  const config = rowToServerConfig(result.rows[0]);
  cache.set(guildId, config);
  return config;
}

export async function upsertServerConfig(
  guildId: string,
  updates: Partial<Omit<ServerConfig, "guildId">>
): Promise<ServerConfig> {
  const columns: string[] = [];
  const values: unknown[] = [guildId];

  if (updates.respondIfMentioned !== undefined) {
    columns.push("respond_if_mentioned");
    values.push(updates.respondIfMentioned);
  }
  if (updates.respondToAll !== undefined) {
    columns.push("respond_to_all");
    values.push(updates.respondToAll);
  }
  if (updates.forbiddenWords !== undefined) {
    columns.push("forbidden_words");
    values.push(updates.forbiddenWords);
  }
  if (updates.forbiddenWordReply !== undefined) {
    columns.push("forbidden_word_reply");
    values.push(updates.forbiddenWordReply);
  }
  if (updates.displayThoughts !== undefined) {
    columns.push("display_thoughts");
    values.push(updates.displayThoughts);
  }
  if (updates.serverPrompt !== undefined) {
    columns.push("server_prompt");
    values.push(updates.serverPrompt);
  }
  if (updates.responseRate !== undefined) {
    columns.push("response_rate");
    values.push(updates.responseRate);
  }

  if (columns.length === 0) return getServerConfig(guildId);

  // The values must be in the INSERT too, or the first save of a new row is lost.
  const insertColumns = ["guild_id", ...columns];
  const placeholders = insertColumns.map((_, i) => `$${i + 1}`);
  const assignments = [...columns.map((c) => `${c} = EXCLUDED.${c}`), "updated_at = NOW()"];

  const result = await pool.query(
    `INSERT INTO server_config (${insertColumns.join(", ")}) VALUES (${placeholders.join(", ")})
     ON CONFLICT (guild_id) DO UPDATE SET ${assignments.join(", ")}
     RETURNING *`,
    values
  );
  const config = rowToServerConfig(result.rows[0]);
  cache.set(guildId, config);
  return config;
}
