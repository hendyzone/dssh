import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import App from "../src/App";
import { emptyProfile } from "../src/lib/collaboration";
import { hasLegacyTeamConfig, isPluginEnabled } from "../src/lib/plugins";
import { saveLookupSettings } from "../src/lib/taskLookup";
import { saveWorkspace } from "../src/lib/workspaceRestore";
import { defaultSettings, loadSettings, saveSettings } from "../src/store";
import type { ServerEntry } from "../src/types";

const server: ServerEntry = {
  id: "example", name: "Example", host: "host.example.invalid", port: 22,
  username: "dev", authMethod: "password",
};
const teamUrl = "https://team.example.invalid";
const boardUrl = "https://board.example.invalid";
const connected = { state: "online", token_configured: true };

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
  default: ({ session, onBackendReady, onStateChange, taskLinks }: {
    session: { id: string };
    onBackendReady: (id: string, backendId: string) => void;
    onStateChange: (id: string, state: "connected") => void;
    taskLinks?: unknown;
  }) => {
    useEffect(() => {
      onBackendReady(session.id, "backend");
      onStateChange(session.id, "connected");
    }, [session.id]);
    return <div data-testid="terminal" data-task-links={Boolean(taskLinks)}/>;
  },
}));

beforeEach(() => {
  localStorage.clear();
  saveWorkspace({
    tabs: [{ id: "tab", activePane: 0, panes: [{ id: "pane", server, tmux: { id: "$1", name: "foo-lead", created: 1 } }] }],
    activeTabId: "tab", groups: [], cwds: {},
  });
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === "team_service_read") {
      const config = JSON.parse(localStorage.getItem("dssh.team-service.config.v1") ?? "{}");
      return { url: config.url ?? null, projects: config.projects ?? [], status: connected, snapshots: {} };
    }
    if (command === "tmux_snapshot") return {
      installed: true, version: "tmux", panes: [],
      sessions: [
        { id: "$1", name: "foo-lead", created: 1, windows: 1, attached: 0 },
        { id: "$2", name: "worker-bar", created: 2, windows: 1, attached: 0 },
      ],
    };
    if (command === "taskboard_get") return {
      status: 200, body: JSON.stringify({ projects: [{ slug: "foo", name: "Example board" }] }),
    };
    if (command === "office_window_exists") return false;
    return [];
  });
});

async function openSettings() {
  fireEvent.click(await screen.findByTitle("设置"));
  fireEvent.mouseDown(screen.getByRole("tab", { name: "插件" }), { button: 0, ctrlKey: false });
}

const teamSwitch = () => screen.getByRole("switch", { name: "启用 团队协作" }) as HTMLInputElement;
const quotaSwitch = () => screen.getByRole("switch", { name: "启用 AI 模型额度" }) as HTMLInputElement;
const teamRail = "团队 · 打开成员终端";

it("已有插件设置但未配置图片预览时默认开启，显式关闭时保持关闭", () => {
  expect(isPluginEnabled({ plugins: { quota: true } }, "imagePreview")).toBe(true);
  expect(isPluginEnabled({ plugins: { imagePreview: false } }, "imagePreview")).toBe(false);
});

it("全新安装时团队协作和模型额度默认关闭", () => {
  expect(isPluginEnabled(undefined, "team")).toBe(false);
  expect(isPluginEnabled(undefined, "quota")).toBe(false);
});

it("keeps a fresh remote tmux workspace free of plugin panels and service startup", async () => {
  render(<App/>);
  await screen.findByTestId("terminal");
  for (const name of [teamRail, "冒险团", "Agent 协作", "模型额度"]) {
    expect(screen.queryByRole("button", { name })).toBeNull();
  }
  expect(screen.getByRole("button", { name: "任务状态与提醒" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "tmux 会话" }));
  await screen.findByText("foo-lead");
  expect(screen.getByText("worker-bar")).toBeTruthy();
  expect(screen.queryByText("Leads")).toBeNull();
  expect(screen.queryByText("Workers")).toBeNull();
  await openSettings();
  expect(teamSwitch().checked).toBe(false);
  expect(quotaSwitch().checked).toBe(false);
  expect((screen.getByRole("switch", { name: "启用 图片预览" }) as HTMLInputElement).checked).toBe(true);
  expect(screen.queryByRole("tab", { name: "团队" })).toBeNull();
  expect(vi.mocked(listen).mock.calls.some(([name]) => name.startsWith("team://"))).toBe(false);
  expect(vi.mocked(invoke).mock.calls.some(([name]) => name.startsWith("team_service_"))).toBe(false);
});

it("toggles quota independently and exposes configuration only for an enabled team plugin", async () => {
  render(<App/>);
  await screen.findByTestId("terminal");
  await openSettings();
  fireEvent.click(quotaSwitch());
  expect(loadSettings().plugins).toEqual({ quota: true });
  expect(screen.getByRole("button", { name: "模型额度", hidden: true })).toBeTruthy();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "侧栏" }), { button: 0, ctrlKey: false });
  expect(screen.getByRole("checkbox", { name: "显示 模型额度" })).toBeTruthy();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "插件" }), { button: 0, ctrlKey: false });
  fireEvent.click(quotaSwitch());
  expect(screen.queryByRole("button", { name: "模型额度", hidden: true })).toBeNull();
  fireEvent.click(teamSwitch());
  expect(screen.queryByRole("button", { name: teamRail, hidden: true })).toBeNull();
  expect(screen.getByRole("tab", { name: "团队" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "配置团队服务" }));
  expect(screen.getByRole("tab", { name: "团队" }).getAttribute("aria-selected")).toBe("true");
  fireEvent.mouseDown(screen.getByRole("tab", { name: "插件" }), { button: 0, ctrlKey: false });
  fireEvent.click(teamSwitch());
  expect(screen.queryByRole("tab", { name: "团队" })).toBeNull();
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("team_service_set_enabled", { enabled: false }));
});

it("migrates a task board alone and restores its panel position after an explicit toggle", async () => {
  saveLookupSettings({ boardUrl });
  const layout = { team: { side: "left", hidden: false, order: 10 } } as const;
  saveSettings({ ...defaultSettings(), panelLayout: layout });
  render(<App/>);
  fireEvent.click(await screen.findByRole("button", { name: teamRail }));
  expect(screen.getByRole("region", { name: "任务查询" })).toBeTruthy();
  await screen.findByRole("option", { name: "Example board · foo" });
  expect(screen.queryByText("请在协作设置中配置团队服务。")).toBeNull();
  expect(screen.queryByRole("button", { name: "冒险团" })).toBeNull();
  await openSettings();
  expect(teamSwitch().checked).toBe(true);
  fireEvent.click(teamSwitch());
  expect(loadSettings().plugins?.team).toBe(false);
  expect(screen.queryByRole("button", { name: teamRail, hidden: true })).toBeNull();
  expect(screen.queryByRole("region", { name: "任务查询", hidden: true })).toBeNull();
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("team_service_set_enabled", { enabled: false }));
  await act(async () => fireEvent.click(teamSwitch()));
  expect(loadSettings().panelLayout?.team).toEqual(layout.team);
  expect(screen.getByRole("button", { name: teamRail, hidden: true }).closest(".icon-rail-left")).toBeTruthy();
  expect(JSON.parse(localStorage.getItem("dssh.task-lookup.v1") ?? "{}").boardUrl).toBe(boardUrl);
});

it("migrates a roster alone without mounting task lookup or linking terminal output", async () => {
  localStorage.setItem("dssh.team-service.config.v1", JSON.stringify({ url: teamUrl, projects: ["foo"] }));
  render(<App/>);
  fireEvent.click(await screen.findByRole("button", { name: teamRail }));
  expect(screen.getByRole("button", { name: "冒险团" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "任务查询" })).toBeNull();
  expect(screen.getByTestId("terminal").dataset.taskLinks).toBe("false");
});

it("detects real historical profiles while ignoring generated defaults and respecting explicit false", () => {
  localStorage.setItem("dssh.team-service.config.v1", "{");
  localStorage.setItem("dssh.collaboration.v2", JSON.stringify({ server: emptyProfile() }));
  expect(hasLegacyTeamConfig()).toBe(false);
  localStorage.setItem("dssh.collaboration.v2", JSON.stringify({ server: { ...emptyProfile(), mailctlPath: "/app/mailctl.py" } }));
  expect(hasLegacyTeamConfig()).toBe(true);
  expect(isPluginEnabled({ plugins: { team: false } }, "team", { hasActiveTeamRuntime: true })).toBe(false);
  expect(isPluginEnabled(undefined, "quota")).toBe(false);
});
