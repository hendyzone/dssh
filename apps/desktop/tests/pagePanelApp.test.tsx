import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { useEffect } from "react";
import App from "../src/App";
import { registerTerminal } from "../src/lib/terminalRegistry";
import { saveWorkspace } from "../src/lib/workspaceRestore";
import { defaultSettings, saveSettings } from "../src/store";
import type { ServerEntry } from "../src/types";

const server: ServerEntry = {
  id: "example", name: "Example", host: "host.example.invalid", port: 22,
  username: "dev", authMethod: "password",
};
const pagePanelUrl = "https://team.example.invalid/ask/";
const inserts = vi.hoisted(() => [] as [string, string][]);

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {}, close: vi.fn() }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../src/store", async importOriginal => ({
  ...await importOriginal<typeof import("../src/store")>(),
  loadServers: async () => [server],
}));
vi.mock("../src/components/TerminalView", () => ({
  default: ({ session }: { session: { id: string } }) => {
    useEffect(() => registerTerminal(session.id, text => { inserts.push([session.id, text]); return true; }), [session.id]);
    return <div data-testid={`terminal-${session.id}`}/>;
  },
}));

beforeEach(() => {
  localStorage.clear();
  inserts.length = 0;
  const pane = (id: string, name: string, n: number) => ({ id, server, tmux: { id: `$${n}`, name, created: n } });
  saveWorkspace({
    tabs: [{ id: "tab", activePane: 0, panes: [pane("a", "foo-lead", 1), pane("b", "shell", 2)] }],
    activeTabId: "tab", groups: [], cwds: {},
  });
  localStorage.setItem("dssh.team-service.config.v1",
    JSON.stringify({ url: "https://team.example.invalid", projects: ["foo"] }));
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === "team_service_read") return {
      url: "https://team.example.invalid", projects: ["foo"],
      status: { state: "online", token_configured: true }, snapshots: {},
    };
    if (command === "office_window_exists") return false;
    return [];
  });
});

// The rail button carries the same title, so look for the iframe itself.
const page = () => document.querySelector<HTMLIFrameElement>('iframe[title="图解"]');
const send = (data: unknown) =>
  act(() => { window.dispatchEvent(new MessageEvent("message", { data, source: page()!.contentWindow })); });

it("has no icon or frame without the address or with the team plugin off", async () => {
  const first = render(<App/>);
  await screen.findByTestId("terminal-a");
  expect(screen.queryByRole("button", { name: "图解" })).toBeNull();
  expect(page()).toBeNull();
  first.unmount();
  saveSettings({ ...defaultSettings(), pagePanelUrl, plugins: { team: false } });
  render(<App/>);
  await screen.findByTestId("terminal-a");
  expect(screen.queryByRole("button", { name: "图解" })).toBeNull();
  expect(page()).toBeNull();
});

it("keeps one frame across open and close, badges while closed, and follows only a matched pane", async () => {
  saveSettings({ ...defaultSettings(), pagePanelUrl });
  render(<App/>);
  await waitFor(() => expect(page()).toBeTruthy());
  const frame = page()!;
  expect(frame.getAttribute("src")).toBe(`${pagePanelUrl}?project=foo&theme=dark`);
  const dock = frame.closest("section")!;
  expect(dock.hidden).toBe(true);

  send({ type: "panel:waiting", count: 2 });
  const icon = screen.getByRole("button", { name: "图解，2 个问题等你" });
  fireEvent.click(icon);
  expect(dock.hidden).toBe(false);
  expect(page()).toBe(frame);
  fireEvent.click(icon);
  expect(dock.hidden).toBe(true);
  expect(page()).toBe(frame);
  fireEvent.click(icon);

  send({ type: "panel:reply", text: "好\n的", id: "1" });
  expect(inserts).toEqual([["a", "好 的"]]);

  fireEvent.click(screen.getByTestId("terminal-b").parentElement!);
  expect(page()).toBeNull();
  expect(screen.getByText("当前终端不属于任何团队项目")).toBeTruthy();
  expect(screen.getByRole("button", { name: "图解" })).toBeTruthy();
  act(() => { window.dispatchEvent(new MessageEvent("message", {
    data: { type: "panel:reply", text: "x", id: "2" }, source: frame.contentWindow })); });
  expect(inserts).toHaveLength(1);
});
