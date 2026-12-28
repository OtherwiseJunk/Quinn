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

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row.push(Math.min(
        prev[j] + 1,
        row[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      ));
    }
    prev = row;
  }
  return prev[b.length];
}

/** Exact name first, then ignoring case, then the one closest near-miss ("smileeyes" → "smileyes"). */
function findEmoji(guild: Guild, name: string): string | undefined {
  const emojis = usableEmojis(guild);
  const lower = name.toLowerCase();
  const exact =
    emojis.find((e) => e.name === name) ??
    emojis.find((e) => e.name?.toLowerCase() === lower);
  if (exact) return exact.toString();

  // Short names are too easy to confuse with each other to guess at
  const maxDistance = name.length >= 8 ? 2 : name.length >= 5 ? 1 : 0;
  if (maxDistance === 0) return undefined;
  const near = emojis
    .map((e) => ({ emoji: e, distance: editDistance(lower, (e.name ?? "").toLowerCase()) }))
    .filter((c) => c.distance <= maxDistance)
    .toSorted((a, b) => a.distance - b.distance);
  const isTie = near.length > 1 && near[0].distance === near[1].distance;
  return near.length > 0 && !isTie ? near[0].emoji.toString() : undefined;
}

const CODE_RE = /(```[\s\S]*?```|`[^`\n]*`)/;
// Group 1: leading space, 2+3: name and ID of <:name:id>, 4: name of <:name:> without an ID,
// 5: name of :name: (needs a letter, so 12:30:45 is safe)
const EMOJI_RE = /([ \t]*)(?:<a?:(\w+):(\d+)>|<a?:(\w+):?>|(?<!\w):(?=\w*[a-z])(\w+):(?!\w))/gi;

/**
 * Turn :name: (or <:name:id> with a wrong ID) into Discord's emoji markup.
 * Misspelled names are corrected; names that don't exist are removed. Code is left alone.
 */
export function renderCustomEmojis(text: string, guild: Guild): string {
  const rendered = text
    .split(CODE_RE)
    .map((part, i) => {
      if (i % 2 === 1) return part; // code
      return part.replace(EMOJI_RE, (match, space: string, full?: string, id?: string, noId?: string, short?: string) => {
        const name = (full ?? noId ?? short)!;
        const found = findEmoji(guild, name);
        if (found) return space + found;
        // Emojis from Quinn's other servers work by ID
        if (id && guild.client.emojis.cache.has(id)) return match;
        console.log(`[Quinn] removed unknown emoji :${name}: from message`);
        return "";
      });
    })
    .join("");
  // Discord rejects empty messages, so a message that was only a bad emoji stays as written
  return rendered.trim() === "" ? text : rendered;
}

/** The emoji to react with, or undefined if the model named a custom emoji that doesn't exist. */
export function resolveReaction(emoji: string, guild: Guild): string | undefined {
  const trimmed = emoji.trim();
  const custom = trimmed.match(/^(?:<a?:(\w+):(\d+)>|:?(\w+):?)$/);
  if (!custom) return trimmed; // unicode
  const [, full, id, short] = custom;
  const found = findEmoji(guild, (full ?? short)!);
  if (found) return found;
  return id && guild.client.emojis.cache.has(id) ? trimmed : undefined;
}
