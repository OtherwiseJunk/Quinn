import { describe, it, expect, mock } from "bun:test";
import { ChannelType } from "discord.js";

mock.module("../../env.js", () => ({ env: { traceExcludedIds: new Set(["secret-category"]) } }));
const { fetchReferenced } = await import("../referencedMessages.js");

const store = (channelId: string) => ({
  fetch: async (id: string) => {
    if (id === "404") throw new Error("Unknown Message");
    return { id, channelId };
  },
});

function channel(id: string, opts: { readable?: boolean; type?: ChannelType; parentId?: string } = {}) {
  return {
    id, type: opts.type ?? ChannelType.GuildText, parentId: opts.parentId ?? null, parent: null,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => opts.readable ?? true }),
    messages: store(id),
  };
}

function trigger(content: string, replyTo?: string) {
  const channels: Record<string, unknown> = {
    "20": channel("20"),
    "30": channel("30", { readable: false }),
    "40": channel("40", { type: ChannelType.PrivateThread }),
    "50": channel("50", { parentId: "secret-category" }),
  };
  return {
    content, guildId: "1", channelId: "10", member: {},
    channel: { messages: store("10") },
    guild: { channels: { fetch: async (id: string) => channels[id] ?? null } },
    reference: replyTo ? { channelId: "10", messageId: replyTo } : null,
  } as any;
}
const link = (guild: string, ch: string, msg: string) => `https://discord.com/channels/${guild}/${ch}/${msg}`;
const linkedIds = async (content: string) => (await fetchReferenced(trigger(content))).linked.map((m) => m.id);

describe("fetchReferenced", () => {
  it("loads the message being replied to", async () => {
    expect((await fetchReferenced(trigger("analyze this", "5"))).repliedTo?.id).toBe("5");
  });

  it("carries on when it was deleted", async () => {
    expect(await fetchReferenced(trigger("analyze this", "404"))).toEqual({ repliedTo: undefined, linked: [] });
  });

  it("loads linked messages from this and other readable channels", async () => {
    expect(await linkedIds(`${link("1", "10", "7")} and ${link("1", "20", "8")} this message`)).toEqual(["7", "8"]);
  });

  it("ignores links to other servers and to places that must stay private", async () => {
    expect(await linkedIds([link("2", "10", "1"), link("1", "30", "2")].join(" "))).toEqual([]);
    expect(await linkedIds([link("1", "40", "3"), link("1", "50", "4"), link("1", "99", "5")].join(" "))).toEqual([]);
  });
});
