import { describe, it, expect } from "bun:test";
import { listEmojiNames, renderCustomEmojis, resolveReaction } from "../customEmojis.js";

function emoji(name: string, id: string, opts: { restricted?: boolean; available?: boolean } = {}) {
  return {
    name,
    available: opts.available ?? true,
    roles: { cache: new Map(opts.restricted ? [["r1", {}]] : []) },
    toString: () => `<:${name}:${id}>`,
  };
}

const guild = {
  client: { emojis: { cache: new Map([["777", {}]]) } },
  emojis: {
    cache: new Map([
      ["1", emoji("pog", "1")],
      ["2", emoji("sadge", "2")],
      ["5", emoji("smileyes", "5")],
      ["6", emoji("catjam1", "6")],
      ["7", emoji("catjam2", "7")],
      ["3", emoji("vip", "3", { restricted: true })],
      ["4", emoji("gone", "4", { available: false })],
    ]),
  },
} as any;

describe("custom emojis", () => {
  it("lists only emojis Quinn can use", () => {
    expect(listEmojiNames(guild).toSorted()).toEqual(["catjam1", "catjam2", "pog", "sadge", "smileyes"]);
  });

  it("renders known names, including adjacent ones, and corrects wrong IDs", () => {
    expect(renderCustomEmojis("nice :pog::sadge: <:pog:999>", guild)).toBe("nice <:pog:1><:sadge:2> <:pog:1>");
  });

  it("renders names in brackets without an ID", () => {
    expect(renderCustomEmojis("the crown stays. <:pog:>", guild)).toBe("the crown stays. <:pog:1>");
    expect(renderCustomEmojis("hm <:sadge>", guild)).toBe("hm <:sadge:2>");
  });

  it("corrects misspelled names and case", () => {
    expect(renderCustomEmojis("Thanks! :smileeyes: :POG:", guild)).toBe("Thanks! <:smileyes:5> <:pog:1>");
  });

  it("removes names that don't exist, are unusable, or are ambiguous", () => {
    expect(renderCustomEmojis("Touch the puppet head. :reminder:", guild)).toBe("Touch the puppet head.");
    expect(renderCustomEmojis("a :vip: b <:fake:999> c :catjam3: d", guild)).toBe("a b c d");
  });

  it("keeps a message that would otherwise be empty", () => {
    expect(renderCustomEmojis(":reminder:", guild)).toBe(":reminder:");
  });

  it("leaves timestamps, times, mentions, code and other servers' emojis alone", () => {
    const text = "<t:1798113600:f> 12:30:45 <@123> https://x.com `a :nope: b` ```\n:nope:\n``` <:other:777>";
    expect(renderCustomEmojis(text, guild)).toBe(text);
  });

  it("resolves reactions from any form", () => {
    for (const form of ["pog", ":pog:", "<:pog:1>", " :pog: "]) {
      expect(resolveReaction(form, guild)).toBe("<:pog:1>");
    }
    expect(resolveReaction("🔥", guild)).toBe("🔥");
    expect(resolveReaction(":smileeyes:", guild)).toBe("<:smileyes:5>");
    expect(resolveReaction(":reminder:", guild)).toBeUndefined();
  });
});
