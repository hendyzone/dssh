import { describe, expect, it, vi } from "vitest";
import { createOsc52Scanner } from "../src/lib/osc52";

const b64 = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const osc = (data: string, terminator = "\x07", selection = "c") =>
  `\x1b]52;${selection};${data}${terminator}`;

const setup = () => {
  const writes: string[] = [];
  const scanner = createOsc52Scanner((text) => writes.push(text));
  return { scanner, writes };
};

describe("OSC 52 clipboard writer", () => {
  it.each([
    ["BEL", "\x07"],
    ["ESC \\", "\x1b\\"],
  ])("accepts %s terminator", (_name, terminator) => {
    const { scanner, writes } = setup();
    scanner.push(osc(b64("hello clipboard"), terminator));
    expect(writes).toEqual(["hello clipboard"]);
  });

  it("reassembles sequences split across chunks, including split terminators", () => {
    const { scanner, writes } = setup();
    const seq = osc(b64("split text"), "\x1b\\");
    for (let i = 0; i < seq.length; i += 3) scanner.push(seq.slice(i, i + 3));
    expect(writes).toEqual(["split text"]);

    const bel = osc(b64("two byte split"));
    scanner.push(bel.slice(0, 4));
    scanner.push(bel.slice(4, 9));
    scanner.push(bel.slice(9));
    expect(writes).toEqual(["split text", "two byte split"]);
  });

  it("handles multiple sequences in one chunk in order", () => {
    const { scanner, writes } = setup();
    scanner.push(
      `prefix ${osc(b64("first"))} middle ${osc(b64("second"), "\x1b\\")} suffix`,
    );
    expect(writes).toEqual(["first", "second"]);
  });

  it("decodes UTF-8 clipboard text", () => {
    const { scanner, writes } = setup();
    scanner.push(osc(b64("中文剪贴板 ✓")));
    expect(writes).toEqual(["中文剪贴板 ✓"]);
  });

  it("ignores read-clipboard requests without decoding them", () => {
    const atobSpy = vi.spyOn(globalThis, "atob");
    try {
      const { scanner, writes } = setup();
      scanner.push(osc("?"));
      scanner.push(osc("?", "\x1b\\"));
      expect(writes).toEqual([]);
      expect(atobSpy).not.toHaveBeenCalled();
    } finally {
      atobSpy.mockRestore();
    }
  });

  it("drops oversized base64 and still recognizes following sequences", () => {
    const { scanner, writes } = setup();
    const huge = "A".repeat(1024 * 1024 + 4);
    scanner.push(`\x1b]52;c;${huge}\x07${osc(b64("after oversized"))}`);
    expect(writes).toEqual(["after oversized"]);
  });

  it("bounds incomplete unterminated sequences and recovers for later ones", () => {
    const { scanner, writes } = setup();
    scanner.push("\x1b]52;c;" + "A".repeat(1024 * 1024 + 100));
    scanner.push(osc(b64("after incomplete")));
    expect(writes).toEqual(["after incomplete"]);
  });

  it("ignores non-52 OSC sequences", () => {
    const { scanner, writes } = setup();
    scanner.push(
      "\x1b]0;window title\x07" +
        "\x1b]7501;state=done:app=cargo\x1b\\" +
        "\x1b]52x;c;" + b64("wrong prefix") + "\x07" +
        "\x1b]8;;https://example.test\x07",
    );
    expect(writes).toEqual([]);
  });
});
