import { describe, it, expect } from "bun:test";
import { emptyActions } from "@quinn/shared";
import { describeTurn } from "../journalActions.js";

describe("describeTurn", () => {
  it("lists only what happened", () => {
    expect(describeTurn(emptyActions(), { reply: "stayed silent", searchCount: 0, ranCode: false })).toEqual(["stayed silent"]);
  });

  it("includes discipline, tools and memories", () => {
    const actions = { ...emptyActions(), react: { emoji: "🔥" }, rememberUser: ["Likes cats"] };
    expect(describeTurn(actions, {
      reply: "replied", discipline: 'gave them a warning (reason: "spam")', searchCount: 1, ranCode: true,
    })).toEqual([
      "replied", 'gave them a warning (reason: "spam")', "reacted with 🔥", "searched the web", "ran code",
      'remembered about them: "Likes cats"',
    ]);
  });
});
