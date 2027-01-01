import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import IconRail from "../src/components/IconRail";
import PagePanel from "../src/components/PagePanel";
import PagePanelSettings from "../src/components/PagePanelSettings";
import { cleanReplyText, insertPageReply, pagePanelAddress, parsePageMessage, parsePagePanelUrl } from "../src/lib/pagePanel";
import { enabledPanelIds } from "../src/lib/plugins";
import { panelsOnSide, defaultLayout } from "../src/lib/sidePanelLayout";
import { registerTerminal } from "../src/lib/terminalRegistry";
import type { SessionInfo } from "../src/types";

const url = "https://team.example.invalid/ask/";
const server = { id: "s", name: "s", host: "host.example.invalid", port: 22, username: "dev", authMethod: "password" as const };
const pane = (id: string, name: string): SessionInfo => ({ id, server, tmux: { id: "$1", name, created: 1 } });
const service = { projects: ["foo", "bar"], snapshots: {} };
const cleanups: Array<() => void> = [];
const terminal = (id: string, ok = true) => {
  const insert = vi.fn((_text: string) => ok);
  cleanups.push(registerTerminal(id, insert));
  return insert;
};
afterEach(() => cleanups.splice(0).forEach(cleanup => cleanup()));

describe("address", () => {
  it("accepts only absolute http/https addresses without credentials", () => {
    for (const value of [url, "http://host.example.invalid:8080/x?a=1"]) expect(parsePagePanelUrl(value)).toBeTruthy();
    for (const value of ["", undefined, 5, "/ask/", "team.example.invalid", "https:ask", "file:///etc/passwd",
      "javascript:alert(1)", "data:text/html,x", "https://user@host.example.invalid/", "https://u:p@host.example.invalid/"]) {
      expect(parsePagePanelUrl(value)).toBeUndefined();
    }
  });
  it("adds project and theme and keeps an existing query", () => {
    expect(pagePanelAddress(url, "foo", "dark")).toBe(`${url}?project=foo&theme=dark`);
    expect(pagePanelAddress(`${url}?v=2&theme=x`, "a&b", "light")).toBe(`${url}?v=2&theme=light&project=a%26b`);
    expect(pagePanelAddress("", "foo", "dark")).toBeUndefined();
  });
  it("offers the panel only with a usable address and the team plugin", () => {
    expect(enabledPanelIds({ team: true }, url).has("page")).toBe(true);
    expect(enabledPanelIds({ team: true }).has("page")).toBe(false);
    expect(enabledPanelIds({ team: true }, "ftp://host.example.invalid").has("page")).toBe(false);
    expect(enabledPanelIds({ team: false }, url).has("page")).toBe(false);
    const right = panelsOnSide(defaultLayout(), "right").map(item => item.id);
    expect(right.indexOf("page")).toBe(right.indexOf("team") + 1);
  });
  it("saves the setting only on request and rejects a bad one", () => {
    const onChange = vi.fn();
    render(<PagePanelSettings onChange={onChange}/>);
    const input = screen.getByLabelText("图解页面地址");
    fireEvent.change(input, { target: { value: "https://u:p@host.example.invalid/" } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "保存图解页面地址" }));
    expect(screen.getByRole("alert").textContent).toContain("http");
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: ` ${url} ` } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "保存图解页面地址" }));
    expect(onChange).toHaveBeenLastCalledWith(url);
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "保存图解页面地址" }));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });
});

describe("messages", () => {
  const frame = {} as Window;
  const parse = (data: unknown, source: unknown = frame) => parsePageMessage({ data, source: source as Window }, frame);
  const reply = (text: unknown, id: unknown = "1") => parse({ type: "panel:reply", text, id });

  it("hears only the frame's own window", () => {
    const data = { type: "panel:waiting", count: 1 };
    expect(parse(data)).toEqual({ type: "waiting", count: 1 });
    expect(parse(data, {})).toBeNull();
    expect(parse(data, null)).toBeNull();
    expect(parsePageMessage({ data, source: null }, undefined)).toBeNull();
  });
  it("ignores every other shape", () => {
    for (const data of [null, "panel:reply", [], {}, { type: "panel:other" }, { type: "panel:waiting" },
      { type: "panel:waiting", count: -1 }, { type: "panel:waiting", count: 100 }, { type: "panel:waiting", count: 1.5 },
      { type: "panel:waiting", count: "1" }, { type: "panel:waiting", count: 1, extra: 1 },
      { type: "panel:reply", text: "a" }, { type: "panel:reply", text: "a", id: 1 },
      { type: "panel:reply", text: ["a"], id: "1" }, { type: "panel:reply", text: "a", id: "1", send: true }]) {
      expect(parse(data)).toBeNull();
    }
    expect(reply("a", "x".repeat(101))).toBeNull();
    expect(reply("a", "x".repeat(100))).toBeTruthy();
  });
  it("limits the cleaned text to 1..500 characters", () => {
    expect(reply("x".repeat(500))).toBeTruthy();
    expect(reply("好".repeat(500))).toBeTruthy();
    expect(reply("x".repeat(501))).toBeNull();
    expect(reply(" \r\n\t ")).toBeNull();
    expect(reply("\u202E")).toBeNull();
  });
  it("turns line breaks and control characters into one space and drops bidi controls", () => {
    expect(cleanReplyText("a\r\nb\n\nc\td")).toBe("a b c d");
    expect(cleanReplyText("  rm\u001b[201~\u0000\u007f\u0085\u009b\u2028\u2029x\r ")).toBe("rm [201~ x");
    expect(cleanReplyText("a\u202Ab\u202Ec\u2066d\u2069")).toBe("abcd");
    for (let code = 0; code <= 0x9f; code++) {
      if (code >= 0x20 && code < 0x7f) continue;
      expect(cleanReplyText(`a${String.fromCharCode(code)}b`)).toBe("a b");
    }
  });
});

describe("insertion", () => {
  it("fills only the shown pane and never with a line break", () => {
    const first = terminal("one"), second = terminal("two");
    expect(insertPageReply(pane("two", "foo-lead"), "foo", service, "yes\r\nno\r")).toBe(true);
    expect(first).not.toHaveBeenCalled();
    expect(second.mock.calls).toEqual([["yes no"]]);
  });
  it("is refused for another project, and never falls back to a subscribed one", () => {
    const insert = terminal("one");
    expect(insertPageReply(pane("one", "bar-lead"), "foo", service, "a")).toBe(false);
    // An unmatched pane would get the first subscribed project from paneTeamProject.
    expect(insertPageReply(pane("one", "shell"), "foo", service, "a")).toBe(false);
    expect(insertPageReply(undefined, "foo", service, "a")).toBe(false);
    expect(insert).not.toHaveBeenCalled();
  });
  it("reports a terminal that refuses or is gone", () => {
    terminal("one", false);
    expect(insertPageReply(pane("one", "foo-lead"), "foo", service, "a")).toBe(false);
    expect(insertPageReply(pane("none", "foo-lead"), "foo", service, "a")).toBe(false);
  });
});

describe("frame", () => {
  const props = (current = pane("one", "foo-lead")) =>
    ({ src: `${url}?project=foo`, project: "foo", pane: current, service, onWaiting: vi.fn() });
  const send = (source: Window | null, data: unknown) =>
    act(() => { window.dispatchEvent(new MessageEvent("message", { data, source })); });
  const page = () => screen.getByTitle("图解") as HTMLIFrameElement;

  it("is sandboxed, answers replies, and stops listening on unmount", () => {
    const insert = terminal("one");
    const value = props();
    const view = render(<PagePanel frame={value} onClose={() => {}}/>);
    expect(page().getAttribute("sandbox")).toBe("allow-scripts");
    expect(page().getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(page().hasAttribute("allow")).toBe(false);
    const source = page().contentWindow!;
    const posted = vi.spyOn(source, "postMessage").mockImplementation(() => {});
    send(window, { type: "panel:reply", text: "a", id: "x" });
    expect(insert).not.toHaveBeenCalled();
    expect(posted).not.toHaveBeenCalled();
    send(source, { type: "panel:reply", text: "a", id: "1" });
    expect(insert).toHaveBeenCalledWith("a");
    expect(posted).toHaveBeenLastCalledWith({ type: "panel:replied", id: "1", ok: true }, "*");
    send(source, { type: "panel:waiting", count: 3 });
    expect(value.onWaiting).toHaveBeenLastCalledWith(3);

    view.rerender(<PagePanel frame={{ ...value, pane: pane("one", "bar-lead") }} onClose={() => {}}/>);
    send(source, { type: "panel:reply", text: "b", id: "2" });
    expect(insert).toHaveBeenCalledTimes(1);
    expect(posted).toHaveBeenLastCalledWith({ type: "panel:replied", id: "2", ok: false }, "*");

    const removed = vi.spyOn(window, "removeEventListener");
    view.unmount();
    expect(removed).toHaveBeenCalledWith("message", expect.any(Function));
    expect(value.onWaiting).toHaveBeenLastCalledWith(0);
    send(source, { type: "panel:reply", text: "c", id: "3" });
    expect(insert).toHaveBeenCalledTimes(1);
    removed.mockRestore();
  });
  it("shows one line without a project", () => {
    render(<PagePanel frame={undefined} onClose={() => {}}/>);
    expect(screen.getByText("当前终端不属于任何团队项目")).toBeTruthy();
    expect(screen.queryByTitle("图解")).toBeNull();
  });
});

it("marks the rail icon with a dot and names it", () => {
  const items = panelsOnSide(defaultLayout(), "right").filter(item => item.id === "page");
  const rail = (badge?: string) => <IconRail side="right" items={items} active={null} onSelect={() => {}}
    onMove={() => {}} badges={badge ? { page: badge } : undefined}/>;
  const view = render(rail());
  expect(screen.getByRole("button", { name: "图解" })).toBeTruthy();
  expect(view.container.querySelector(".icon-rail-badge")).toBeNull();
  view.rerender(rail("图解，2 个问题等你"));
  expect(screen.getByRole("button", { name: "图解，2 个问题等你" }).querySelector(".icon-rail-badge")).toBeTruthy();
});
