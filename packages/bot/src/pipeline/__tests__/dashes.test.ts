import { describe, it, expect } from "bun:test";
import { replaceDashes } from "../dashes.js";

describe("replaceDashes", () => {
  it.each([
    ["Got it, Charli – I’ll stick to plain text", "Got it, Charli, I’ll stick to plain text"],
    ["one—two — three", "one, two, three"],
    ["Really? — yes", "Really? yes"],
    ["5–8 or 5 – 8, Mon–Fri", "5-8 or 5-8, Mon-Fri"],
    ["it's –5 out", "it's -5 out"],
    ['"wait—" and then—', '"wait..." and then...'],
    ["list:\n– one\n  — two\n> — Someone", "list:\n- one\n  - two\n> - Someone"],
    ["`x` — see **this** — ok", "`x`, see **this**, ok"],
    ["a\n———\nb", "a\n---\nb"],
  ])("%j → %j", (input, expected) => {
    expect(replaceDashes(input)).toBe(expected);
  });

  it("leaves code, links, hyphens and emojis alone", () => {
    const text = "`a — b` ```\nx – y\n``` https://x.org/a–b well-known - ok <:pog:1> <t:123:f> ```\nunclosed — code";
    expect(replaceDashes(text)).toBe(text);
  });
});
