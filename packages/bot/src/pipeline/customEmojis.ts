import type { Guild, GuildEmoji } from "discord.js";
import { sampleRandom } from "@quinn/shared";

// Names cost tokens on every model call, so big servers get a random subset.
const MAX_LISTED = 100;

function usableEmojis(guild: Guild): GuildEmoji[] {
  // Role-restricted emojis fail for anyone without the role, including Quinn.
  return [...guild.emojis.cache.values()].filter(
    (e) => e.available !== false && e.roles.cache.size === 0
  );
}

/** Custom emoji names to offer the model. */
export function listEmojiNames(guild: Guild): string[] {
  const names = usableEmojis(guild).map((e) => e.name).filter((n): n is string => Boolean(n));
  return sampleRandom([...new Set(names)], MAX_LISTED);
}

function findEmoji(guild: Guild, name: string): string | undefined {
  return usableEmojis(guild).find((e) => e.name === name)?.toString();
}

/** Turn :name: (or <:name:id> with a wrong ID) into Discord's emoji markup. Unknown names are left alone. */
export function renderCustomEmojis(text: string, guild: Guild): string {
  return text.replace(/<a?:(\w+):\d+>|(?<!\w):(\w+):(?!\w)/g, (match, full?: string, short?: string) =>
    findEmoji(guild, (full ?? short)!) ?? match
  );
}

/** Like renderCustomEmojis, but for a reaction, where the model may also pass a bare name. */
export function resolveReaction(emoji: string, guild: Guild): string {
  const trimmed = emoji.trim();
  return findEmoji(guild, trimmed) ?? renderCustomEmojis(trimmed, guild);
}
