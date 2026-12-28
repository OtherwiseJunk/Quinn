import { ChannelType, PermissionFlagsBits, type Message } from "discord.js";
import { env } from "../env.js";

const LINK_RE = /https?:\/\/(?:\w+\.)?discord(?:app)?\.com\/channels\/(\d+)\/(\d+)\/(\d+)/g;
const MAX_LINKS = 3;

export interface ReferencedMessages {
  /** The message being replied to. */
  repliedTo?: Message;
  /** Messages linked in the text. */
  linked: Message[];
}

/** A linked message, unless it's from another server or somewhere the person linking it can't read. */
async function fetchLinked(trigger: Message, channelId: string, messageId: string): Promise<Message | undefined> {
  if (channelId === trigger.channelId) return trigger.channel.messages.fetch(messageId);

  const channel = await trigger.guild!.channels.fetch(channelId);
  if (!channel?.isTextBased() || !trigger.member) return undefined;
  // Being able to see the parent channel doesn't mean being in a private thread
  if (channel.type === ChannelType.PrivateThread) return undefined;
  const permissions = channel.permissionsFor(trigger.member);
  if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) return undefined;
  // The turn is recorded for debugging, which must not include channels excluded from that
  const parents = [channel.id, channel.parentId, channel.parent?.parentId];
  if (parents.some((id) => id && env.traceExcludedIds.has(id))) return undefined;
  return channel.messages.fetch(messageId);
}

/** Loads the messages someone points at, by replying or by link. Ones that can't be loaded are left out. */
export async function fetchReferenced(trigger: Message): Promise<ReferencedMessages> {
  const warn = (err: unknown) => {
    console.warn("[Quinn] couldn't load a referenced message:", err);
    return undefined;
  };
  const refId = trigger.reference?.channelId === trigger.channelId ? trigger.reference.messageId : undefined;
  const links = [...trigger.content.matchAll(LINK_RE)]
    .filter(([, guildId]) => guildId === trigger.guildId)
    .slice(0, MAX_LINKS);

  const [repliedTo, ...linked] = await Promise.all([
    refId ? trigger.channel.messages.fetch(refId).catch(warn) : undefined,
    ...links.map(([, , channelId, messageId]) => fetchLinked(trigger, channelId, messageId).catch(warn)),
  ]);
  return { repliedTo, linked: linked.filter((m) => m !== undefined) };
}
