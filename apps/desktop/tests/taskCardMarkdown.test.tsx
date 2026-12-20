import { fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { boardSource, defaultLookupSettings, type TaskCardData } from "../src/lib/taskLookup";

const openExternal = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock("../src/lib/openExternalHttpUrl", () => ({ openExternalHttpUrl: openExternal }));

import TaskCard from "../src/components/TaskCard";

const css = readFileSync(`${process.cwd()}/src/components/TaskLookup.css`, "utf8");
const markdownCss = readFileSync(`${process.cwd()}/src/components/MarkdownText.css`, "utf8");
const source = boardSource({ ...defaultLookupSettings(), boardUrl: "http://board.test:8091" })!;

const card = (summary: string, acceptance: string): TaskCardData => ({
  project: "demo", slugs: ["demo"], statuses: [], dependencies: [],
  status: { key: "review", name: "待验收", color: "#f0a868" },
  task: {
    code: "T1", title: "Markdown 渲染", status_key: "review", assignee: "deng",
    updated_at: "2026-12-20T13:00:00Z", status_changed_at: "2026-12-20T13:00:00Z",
    created_at: "2026-12-20T12:00:00Z", detail: "", blocked_reason: "",
    summary, acceptance,
  },
});

beforeEach(() => openExternal.mockClear());

it("renders acceptance markdown: list, inline code, bold, and escapes raw HTML", () => {
  render(<TaskCard card={card("", "- a\n- b\n\n`code` 与 **x** 以及 <script>alert(1)</script>")} source={source}/>);
  const article = screen.getByRole("article", { name: "任务 T1" });
  const list = article.querySelector("ul")!;
  expect(Array.from(list.querySelectorAll("li")).map(li => li.textContent)).toEqual(["a", "b"]);
  expect(article.querySelector("code")?.textContent).toBe("code");
  expect(article.querySelector("strong + br, p strong, li strong")).not.toBeNull();
  expect(Array.from(article.querySelectorAll("strong")).some(el => el.textContent === "x")).toBe(true);
  expect(article.querySelector("script")).toBeNull();
  expect(article.textContent).toContain("<script>alert(1)</script>");
});

it("opens markdown links through the external URL helper instead of navigating in-app", () => {
  render(<TaskCard card={card("", "见 [文档](https://example.test/doc)")} source={source}/>);
  const link = screen.getByRole("link", { name: "文档" });
  expect(link.getAttribute("target")).toBe("_blank");
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  link.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(openExternal).toHaveBeenCalledWith("https://example.test/doc");
});

it("renders summary as markdown list too", () => {
  render(<TaskCard card={card("- 做\n- 等", "")} source={source}/>);
  const summary = screen.getByRole("article").querySelector(".tb-card-summary")!;
  expect(Array.from(summary.querySelectorAll("ul li")).map(li => li.textContent)).toEqual(["做", "等"]);
});

it("keeps acceptance collapsed by default, expands and collapses again", () => {
  const acceptance = Array.from({ length: 8 }, (_, i) => `验收步骤 ${i + 1}`).join("\n");
  render(<TaskCard card={card("", acceptance)} source={source}/>);
  const article = screen.getByRole("article");
  const text = article.querySelector(".tb-card-acceptance-text")!;
  expect(text.classList.contains("is-collapsed")).toBe(true);
  expect(text.textContent).toBe(acceptance);
  expect(css).toMatch(/\.tb-card-acceptance-text\.is-collapsed\{[^}]*-webkit-line-clamp:4/);
  fireEvent.click(within(article).getByRole("button", { name: "展开全部" }));
  expect(text.classList.contains("is-expanded")).toBe(true);
  expect(text.textContent).toBe(acceptance);
  fireEvent.click(within(article).getByRole("button", { name: "收起" }));
  expect(text.classList.contains("is-collapsed")).toBe(true);
  expect(css).not.toMatch(/\.tb-card-summary,.tb-card-acceptance\{[^}]*white-space:pre-wrap/);
});

it("keeps single line breaks inside paragraphs/list items without preserving inter-block whitespace", () => {
  const style = document.createElement("style");
  style.textContent = markdownCss;
  document.head.append(style);
  try {
    render(<TaskCard card={card("", "- a\n- b\n\n段落一\n第二行")} source={source}/>);
    const root = screen.getByRole("article").querySelector(".tb-card-acceptance .md-text") as HTMLElement;
    expect(getComputedStyle(root).whiteSpace).not.toBe("pre-wrap");
    const items = Array.from(root.querySelectorAll("ul > li"));
    expect(items.map(li => li.textContent)).toEqual(["a", "b"]);
    expect(getComputedStyle(items[0]).whiteSpace).toBe("pre-wrap");
    const paragraphs = Array.from(root.querySelectorAll("p"));
    expect(paragraphs.some(p => p.textContent === "段落一\n第二行")).toBe(true);
    expect(paragraphs.every(p => getComputedStyle(p).whiteSpace === "pre-wrap")).toBe(true);
  } finally {
    style.remove();
  }
});
