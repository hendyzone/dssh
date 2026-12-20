import { describe, expect, it } from "vitest";
import { THEMES, getTheme, themeCategory } from "../src/themes";
import { EXTRA_THEMES } from "../src/themePresets";

function luminance(hex: string): number {
  const value = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(value.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("theme contrast", () => {
  it("has unique theme ids", () => {
    const ids = THEMES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("keeps text contrast at or above 4.5 for every mixed theme", () => {
    const failures: string[] = [];
    for (const theme of THEMES.filter((t) => themeCategory(t) === "mixed")) {
      const checks: [string, string, string][] = [
        ["ui.fg/ui.bg", theme.ui.fg, theme.ui.bg],
        ["ui.fg/ui.panel", theme.ui.fg, theme.ui.panel],
        ["term.fg/term.bg", theme.term.foreground, theme.term.background],
      ];
      for (const [label, fg, bg] of checks) {
        const ratio = contrast(fg, bg);
        if (ratio < 4.5) failures.push(`${theme.id} ${label}: ${ratio.toFixed(2)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("registers the three new mixed themes", () => {
    for (const id of [
      "hybrid-catppuccin",
      "hybrid-rose-pine",
      "hybrid-github",
    ]) {
      expect(THEMES.some((t) => t.id === id)).toBe(true);
      expect(themeCategory(getTheme(id))).toBe("mixed");
    }
  });

  it("removes the five dropped theme ids", () => {
    for (const id of [
      "nord",
      "hybrid-emerald",
      "hybrid-blue",
      "hybrid-paper",
      "hybrid-rose",
    ]) {
      expect(THEMES.some((t) => t.id === id)).toBe(false);
      expect(EXTRA_THEMES.some((t) => t.id === id)).toBe(false);
    }
  });
});
