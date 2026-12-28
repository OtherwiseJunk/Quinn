import type { DiscordChannel } from "@quinn/shared";

// 0=text, 4=category, 5=announcement, 15=forum, 16=media (the last two only hold threads)
const LISTED_CHANNEL_TYPES = new Set([0, 4, 5, 15, 16]);

export class DiscordApiError extends Error {}

/** Calls the Discord API as the bot, e.g. "/guilds/123/channels". */
export type DiscordGet = (path: string) => Promise<Response>;

function pick(c: DiscordChannel): DiscordChannel {
  return { id: c.id, name: c.name, type: c.type, parent_id: c.parent_id ?? null };
}

/**
 * A server's channels and active threads. Discord doesn't list archived threads here,
 * so any of `configuredIds` still missing are looked up one by one.
 */
export async function listChannelsAndThreads(
  guildId: string,
  configuredIds: string[],
  get: DiscordGet,
): Promise<DiscordChannel[]> {
  const [channelsRes, threads] = await Promise.all([
    get(`/guilds/${guildId}/channels`),
    // Channels are still useful without their threads
    get(`/guilds/${guildId}/threads/active`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`Discord API error (${res.status})`);
        return ((await res.json()) as { threads: DiscordChannel[] }).threads;
      })
      .catch((err) => {
        console.warn(`[Quinn] Failed to list threads in ${guildId}:`, err);
        return [];
      }),
  ]);
  if (!channelsRes.ok) {
    const body = (await channelsRes.json().catch(() => ({}))) as { message?: string };
    throw new DiscordApiError(`Discord API error (${channelsRes.status}): ${body.message ?? "unknown"}`);
  }
  const channels = ((await channelsRes.json()) as DiscordChannel[]).filter((c) => LISTED_CHANNEL_TYPES.has(c.type));

  const known = new Set([...channels, ...threads].map((c) => c.id));
  const missing = await Promise.all(
    configuredIds.filter((id) => !known.has(id)).map(async (id) => {
      const res = await get(`/channels/${id}`).catch(() => undefined);
      if (!res?.ok) return []; // deleted, or Quinn can't see it
      const channel = (await res.json()) as DiscordChannel & { guild_id?: string };
      return channel.guild_id === guildId ? [channel] : [];
    })
  );
  return [...channels, ...threads, ...missing.flat()].map(pick);
}
