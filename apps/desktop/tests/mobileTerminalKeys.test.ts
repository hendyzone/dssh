import { describe, expect, it } from "vitest";
import { encodeTerminalButton, encodeTerminalText } from "../src/lib/mobileTerminalKeys";

describe("Android terminal keys", () => {
  it("encodes Ctrl characters without rewriting terminal replies or IME text", () => {
    expect(encodeTerminalText("c", true, false)).toBe("\x03");
    expect(encodeTerminalText("C", true, false)).toBe("\x03");
    expect(encodeTerminalText(" ", true, false)).toBe("\x00");
    expect(encodeTerminalText("?", true, false)).toBe("\x7f");
    expect(encodeTerminalText("\x1b[1;2R", true, true)).toBeNull();
    expect(encodeTerminalText("中文", true, false)).toBeNull();
  });

  it("encodes arrows in both cursor modes and preserves modifiers", () => {
    expect(encodeTerminalButton("↑", false, false, false)).toBe("\x1b[A");
    expect(encodeTerminalButton("↑", false, false, true)).toBe("\x1bOA");
    expect(encodeTerminalButton("←", true, false, true)).toBe("\x1b[1;5D");
    expect(encodeTerminalButton("PgDn", false, true, false)).toBe("\x1b[6;3~");
    expect(encodeTerminalButton("Esc", false, false, true)).toBe("\x1b");
    expect(encodeTerminalButton("Tab", false, false, true)).toBe("\t");
    expect(encodeTerminalText("x", false, true)).toBe("\x1bx");
    expect(encodeTerminalButton("|", false, false, false)).toBe("|");
  });
});
