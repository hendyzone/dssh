/**
 * Uses the real ghostty-web package (vendor dist and wasm), not vi.mock("ghostty-web"),
 * so it also proves that the members hiddenLinkAt reads exist at runtime.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Ghostty, Terminal } from "ghostty-web";
import { hiddenLinkAt } from "../src/lib/terminalLinkAt";

const distWasm = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../vendor/ghostty-web/ghostty-vt.wasm");
const href = "https://example.com/docs?q=1";
const link = (url: string, title: string) => `\x1b]8;;${url}\x07${title}\x1b]8;;\x07`;

describe("hiddenLinkAt on the built ghostty-web", () => {
  let ghostty: Ghostty;

  beforeAll(async () => {
    vi.stubGlobal("fetch", async () => new Response(readFileSync(distWasm), { headers: { "content-type": "application/wasm" } }));
    ghostty = await Ghostty.load("http://test.invalid/ghostty-vt.wasm");
    // jsdom has no 2D canvas; the renderer only needs calls that do nothing.
    const context: any = new Proxy({} as Record<string | symbol, unknown>, {
      get: (target, key) => key in target ? target[key]
        : key === "measureText" ? () => ({ width: 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3 })
        : () => context,
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context);
  });
  afterAll(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  const open = () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const term = new Terminal({ ghostty, cols: 40, rows: 5 });
    term.open(container);
    const canvas = container.querySelector("canvas")!;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({ left: 100, top: 50 } as DOMRect);
    const at = (col: number, row: number) => hiddenLinkAt(term, new MouseEvent("contextmenu", {
      clientX: 100 + (col + 0.5) * term.renderer!.charWidth,
      clientY: 50 + (row + 0.5) * term.renderer!.charHeight,
    }));
    return { term, at };
  };

  it("finds the address behind a title with wide characters, and nothing beside it", () => {
    const { term, at } = open();
    try {
      // "ab " fills 0-2, the title 3-14: four wide characters, a space and "doc".
      term.write(`ab ${link(href, "查看文档 doc")} tail`);
      for (let col = 3; col <= 14; col++) expect(at(col, 0), `column ${col}`).toBe(href);
      expect(at(2, 0)).toBeNull();
      expect(at(15, 0)).toBeNull();
      expect(at(3, 1)).toBeNull();
      expect(at(-1, 0)).toBeNull();
      expect(at(40, 0)).toBeNull();
      expect(at(3, 5)).toBeNull();
    } finally {
      term.dispose();
    }
  });

  it("follows the link into scrollback while scrolled up", () => {
    const { term, at } = open();
    try {
      term.write(`${link(href, "文档")}\r\n`);
      for (let line = 1; line <= 6; line++) term.write(`line ${line}\r\n`);
      term.write(link("https://example.com/last", "last"));
      const scrollback = term.getScrollbackLength();
      expect(scrollback).toBeGreaterThan(1);
      expect(at(0, 0)).toBeNull();
      expect(at(0, 4)).toBe("https://example.com/last");
      term.scrollToTop();
      expect(term.getViewportY()).toBe(scrollback);
      for (let col = 0; col <= 3; col++) expect(at(col, 0), `column ${col}`).toBe(href);
      expect(at(4, 0)).toBeNull();
      expect(at(0, 1)).toBeNull();
      // One line up: the top row is history, the rows below are the shifted screen.
      term.scrollToBottom();
      term.scrollLines(-1);
      expect(term.getViewportY()).toBe(1);
      expect(at(0, 4)).toBeNull();
    } finally {
      term.dispose();
    }
  });

  it("maps screen rows below the history part of a scrolled viewport", () => {
    const { term, at } = open();
    try {
      for (let line = 1; line <= 6; line++) term.write(`line ${line}\r\n`);
      term.write(`\x1b[H${link(href, "top")}`);
      term.scrollLines(-2);
      expect(at(0, 2)).toBe(href);
      expect(at(0, 0)).toBeNull();
    } finally {
      term.dispose();
    }
  });

  it("gives null for schemes other than http and https", () => {
    const { term, at } = open();
    try {
      term.write(["file:///etc/hosts", "javascript:alert(1)", "mailto:a@example.com"].map((url) => link(url, "x")).join(""));
      for (let col = 0; col <= 2; col++) expect(at(col, 0), `column ${col}`).toBeNull();
    } finally {
      term.dispose();
    }
  });
});
