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
  emojis: {
    cache: new Map([
      ["1", emoji("pog", "1")],
      ["2", emoji("sadge", "2")],
      ["3", emoji("vip", "3", { restricted: true })],
      ["4", emoji("gone", "4", { available: false })],
    ]),
  },
} as any;

describe("custom emojis", () => {
  it("lists only emojis Quinn can use", () => {
    expect(listEmojiNames(guild).toSorted()).toEqual(["pog", "sadge"]);
  });

  it("renders known names, including adjacent ones, and corrects wrong IDs", () => {
    expect(renderCustomEmojis("nice :pog::sadge: <:pog:999>", guild)).toBe("nice <:pog:1><:sadge:2> <:pog:1>");
  });

  it("leaves unknown names, timestamps, times and mentions alone", () => {
    const text = ":nope: :vip: <t:1798113600:f> 12:30:45 <@123> https://x.com";
    expect(renderCustomEmojis(text, guild)).toBe(text);
  });

  it("resolves reactions from any form", () => {
    for (const form of ["pog", ":pog:", "<:pog:1>", " :pog: "]) {
      expect(resolveReaction(form, guild)).toBe("<:pog:1>");
    }
    expect(resolveReaction("🔥", guild)).toBe("🔥");
  });
});
