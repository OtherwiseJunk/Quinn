import type { DiscordChannel } from "@quinn/shared";

export function isThread(channel: DiscordChannel): boolean {
  return channel.type >= 10 && channel.type <= 12;
}

/** Channels Quinn can talk in. Forums and media channels only hold threads. */
export function isConfigurable(channel: DiscordChannel): boolean {
  return channel.type === 0 || channel.type === 5 || isThread(channel);
}

/** "general", or "general › My thread" for a thread. Undefined if the channel isn't known. */
export function channelLabel(id: string, channels: DiscordChannel[]): string | undefined {
  const channel = channels.find((c) => c.id === id);
  if (!channel || !isThread(channel)) return channel?.name;
  const parent = channels.find((c) => c.id === channel.parent_id);
  return parent ? `${parent.name} › ${channel.name}` : channel.name;
}
