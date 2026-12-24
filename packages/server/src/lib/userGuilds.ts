import { Cache } from "./cache.js";

const MANAGE_GUILD = 0x20n;

interface UserGuild {
  id: string;
  owner?: boolean;
  permissions?: string | number;
}

/** True if the user owns the guild or has the Manage Server permission. */
export function canManageGuild(g: Pick<UserGuild, "owner" | "permissions">): boolean {
  if (g.owner) return true;
  return (BigInt(g.permissions ?? 0) & MANAGE_GUILD) === MANAGE_GUILD;
}

/** The user's Discord token is expired or revoked; they must log in again. */
export class DiscordTokenError extends Error {}

// Caches the promise, so the parallel requests of one page load share a single
// Discord call. The TTL bounds how long a removed admin keeps access.
const cache = new Cache<Promise<Set<string>>>(5 * 60 * 1000);

async function fetchManagedGuildIds(accessToken: string): Promise<Set<string>> {
  const res = await fetch("https://discord.com/api/v10/users/@me/guilds", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 401) throw new DiscordTokenError("Discord token rejected");
  if (!res.ok) throw new Error(`Discord API error ${res.status}`);
  const guilds = (await res.json()) as UserGuild[];
  return new Set(guilds.filter(canManageGuild).map((g) => g.id));
}

/** IDs of the guilds this user can manage right now, according to Discord. */
export function getManagedGuildIds(accessToken: string): Promise<Set<string>> {
  const cached = cache.get(accessToken);
  if (cached) return cached;

  const pending = fetchManagedGuildIds(accessToken);
  cache.set(accessToken, pending);
  pending.catch(() => cache.delete(accessToken)); // don't cache failures
  return pending;
}
