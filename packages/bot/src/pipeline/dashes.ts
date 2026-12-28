// Group 1: code and links, left alone. 2-4: a dash with the spaces around it
const DASH_RE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`|https?:\/\/[^\s—]+)|([ \t\u00a0\u202f]*)([–—―]+)([ \t\u00a0\u202f]*)/g;

/**
 * Replace em and en dashes with plain punctuation. Done in code because the model
 * keeps using them even right after promising not to.
 */
export function replaceDashes(text: string): string {
  return text.replace(
    DASH_RE,
    (match, keep: string | undefined, before: string, dash: string, after: string, offset: number) => {
      if (keep !== undefined) return match;
      const prev = text[offset - 1] ?? "";
      const rest = text.slice(offset + match.length);
      const isTight = before === "" && after === "";
      const isBeforeDigit = after === "" && /^\d/.test(rest);
      const endsLine = rest === "" || rest.startsWith("\n");

      // Start of a line: a divider, a negative number, or a bullet
      if (/(?:^|\n)[ \t>]*$/.test(text.slice(0, offset))) {
        if (endsLine) return `${before}---`;
        return before + (isBeforeDigit ? "-" : "- ");
      }
      // Cut-off speech: "wait—"
      if (endsLine || (after === "" && /^["”)\]*_]+(?:\s|$)/.test(rest))) return "...";
      // Ranges and compounds: 5–8, 5 – 8, Mon–Fri
      if (/\d/.test(prev) && /^\d/.test(rest)) return "-";
      if (isTight && dash === "–") return "-";
      // Negative number: "it's –5 out"
      if (before !== "" && isBeforeDigit) return `${before}-`;
      return /[.,!?:;]/.test(prev) ? " " : ", ";
    },
  );
}
