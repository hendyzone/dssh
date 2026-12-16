import type { ILink, Terminal } from "ghostty-web";
import { expect, it, vi } from "vitest";
import { configureImageRefs, type ImageRefs } from "../src/lib/imageRefLinks";

function setup(enabled = true) {
  const rows: string[] = [];
  const term = { rows: 24, buffer: { active: {
    cursorY: 22, length: 124, baseY: 0,
    getLine(y: number) {
      const text = rows[y];
      return text && { length: text.length, getCell: (x: number) => ({ getCodepoint: () => text.charCodeAt(x) }) };
    },
  } } } as unknown as Terminal;
  const paths = { provideLinks: (_y: number, cb: (links: ILink[] | undefined) => void) => cb(undefined) };
  const provider = { ...paths };
  const refs: ImageRefs | undefined = configureImageRefs(enabled, term, provider, paths, {
    generation: () => 0, refs: () => refs, onHover: vi.fn(), onActivate: vi.fn(),
  });
  function links(y = 106) {
    let result: ILink[] | undefined;
    provider.provideLinks(y, value => { result = value; });
    return result;
  }
  return { rows, refs, links, provider, paths };
}

it("排除滚动历史，排除粘贴前已有编号，按数字升序绑定多图", () => {
  const { rows, refs } = setup();
  rows[105] = "[Image #1]";
  refs!.enqueue(["/a.JPG", "/skip.md", "/b.avif"]);
  rows[99] = "[Image #3]";
  rows[101] = "[Image #10]";
  rows[106] = "[Image #2] [Image #2]";
  refs!.afterWrite();
  expect(refs!.pathFor(2)).toBe("/a.JPG");
  expect(refs!.pathFor(10)).toBe("/b.avif");
  expect(refs!.pathFor(1)).toBeUndefined();
});

it("光标上方超过十行的活动屏首行和光标下方的末行都能绑定", () => {
  const { rows, refs } = setup();
  refs!.enqueue(["/first.png", "/last.png"]);
  rows[100] = "[Image #1]";
  rows[123] = "[Image #2]";
  refs!.afterWrite();
  expect(refs!.pathFor(1)).toBe("/first.png");
  expect(refs!.pathFor(2)).toBe("/last.png");
});

it("过了十秒才出现的编号不绑定，未绑定编号不出链接", () => {
  const { rows, refs, links } = setup();
  refs!.enqueue(["/old.png"], Date.now() - 10001);
  rows[106] = "[Image #1]";
  refs!.afterWrite();
  expect(links()).toBeUndefined();
  refs!.enqueue(["/new.png"]);
  rows[106] += " [Image #2]";
  refs!.afterWrite();
  expect(links()?.map(link => link.text)).toEqual(["[Image #2]"]);
});

it("清屏后复用编号以最新上传为准，最多保留 200 条", () => {
  const { rows, refs } = setup();
  refs!.enqueue(["/old.png"]);
  rows[106] = "[Image #1]";
  refs!.afterWrite();
  rows[106] = "";
  refs!.enqueue(["/new.png"]);
  rows[106] = "[Image #1]";
  refs!.afterWrite();
  expect(refs!.pathFor(1)).toBe("/new.png");
  refs!.enqueue(Array(200).fill("/next.webp"));
  rows[106] = Array.from({ length: 200 }, (_, i) => `[Image #${i + 2}]`).join("");
  refs!.afterWrite();
  expect(refs!.pathFor(1)).toBeUndefined();
  expect(refs!.pathFor(201)).toBe("/next.webp");
});

it("关闭插件时不注册编号匹配器，也不创建队列", () => {
  const { provider, paths, refs } = setup(false);
  expect(provider.provideLinks).toBe(paths.provideLinks);
  expect(refs).toBeUndefined();
});

it("多图分批回显时，旧编号重绘不消耗下一张图", () => {
  const { rows, refs } = setup();
  refs!.enqueue(["/first.png", "/second.png"]);
  for (const text of ["[Image #1]", "", "[Image #1] [Image #2]"]) {
    rows[106] = text;
    refs!.afterWrite();
  }
  expect(refs!.pathFor(1)).toBe("/first.png");
  expect(refs!.pathFor(2)).toBe("/second.png");
});
