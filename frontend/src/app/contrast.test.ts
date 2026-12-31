import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import tailwind from "../../tailwind.config";

/**
 * The secondary grey was 3.1:1 on some panels, in rooms that are dark and on
 * phones that are dimmed. 4.5:1 is the WCAG AA minimum for normal text.
 */
const css = readFileSync("src/app/globals.css", "utf8");
const token = (name: string) => css.match(new RegExp(`--${name}: (#[0-9A-Fa-f]{6})`))![1];

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe("text is readable on every background it is used on", () => {
  for (const text of ["text", "text-soft", "muted"])
    for (const bg of ["bg", "bg-surface", "bg-card", "bg-hover"])
      it(`${text} on ${bg}`, () => {
        expect(contrast(token(text), token(bg))).toBeGreaterThanOrEqual(4.5);
      });

  it("uses one muted grey, whichever way it is written", () => {
    const colors = tailwind.theme!.extend!.colors as Record<string, unknown>;
    expect(colors.muted).toBe(token("muted"));
  });
});
