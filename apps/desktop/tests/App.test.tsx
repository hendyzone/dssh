import {defaultLookupSettings,saveLookupSettings,teamLookupScope} from "../src/lib/taskLookup";
import { act, cleanup, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../src/App";
import { deleteServer, loadServers, saveSettings } from "../src/store";
import { loadWorkspace, saveWorkspace } from "../src/lib/workspaceRestore";
import { StrictMode, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { focusTask, ingestTaskOutput, programTaskId, removeTask, taskSnapshot, tmuxProgramTaskId } from "../src/lib/taskStatus";
import { emptyProfile, saveCollaboration } from "../src/lib/collaboration";
import { LOCAL_SHELL } from "../src/lib/localShell";

const teamServiceMock=vi.hoisted(()=>({url:"",projects:[] as string[],status:{state:"online",token_configured:true},snapshots:{}}));
vi.mock("../src/lib/teamService",()=>({useTeamService:()=>teamServiceMock}));
const terminalMock = vi.hoisted(() => ({ connected: false }));
const settingsMock = vi.hoisted(() => ({ shortcuts: undefined as Record<string, string> | undefined }));
const officeMock=vi.hoisted(()=>({exists:false,visible:true,collect:vi.fn(),mail:vi.fn(),publish:vi.fn(),snapshot:{version:1,themeId:"one-light",animationEnabled:true,mailAvailability:"unavailable",projects:[]}}));
vi.mock("../src/lib/useOfficeMail",()=>({useOfficeMail:(options:unknown)=>{officeMock.mail(options);return undefined}}));
vi.mock("../src/lib/useTeamOffice",()=>({useTeamOffice:(options:unknown)=>{officeMock.collect(options);return officeMock.snapshot}}));
vi.mock("../src/lib/officeWindowSync",()=>({useOfficePresence:()=>officeMock.exists,useMainWindowVisibility:()=>officeMock.visible,useOfficePublisher:(...args:unknown[])=>officeMock.publish(...args),openOfficeWindow:vi.fn()}));


vi.mock("@tauri-apps/api/event", () => ({listen:async()=>()=>{}}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async () => () => {},
    close: vi.fn(),
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue([]),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../src/store", () => ({
  loadServers: async () => [
    {
      id: "server",
      name: "测试服务器",
      host: "example.com",
      port: 22,
      username: "root",
      authMethod: "password",
    },
  ],
  loadSettings: () => ({
    themeId: "tokyo-night",
    fontSize: 14,
    fontFamily: "monospace",
    shortcuts: settingsMock.shortcuts,
  }),
  saveSettings: vi.fn(),
  upsertServer: vi.fn(),
  deleteServer: vi.fn(),
}));
vi.mock("../src/components/TerminalView", () => ({
  default: ({
    active,
    inputEnabled = true,
    session,
    onBackendReady,
    onOpenPage,
    taskLinks,
  }: {
    taskLinks?: {project:string};
    active: boolean;
    inputEnabled?: boolean;
    session: { id: string };
    onBackendReady: (id: string, backend: string) => void;
    onOpenPage?: (target: { kind: "html"; path: string }, sessionId: string) => void;
  }) => {
    useEffect(() => {
      if (terminalMock.connected) onBackendReady(session.id, `ssh-${session.id}`);
    }, [session.id, onBackendReady]);
    return (
    <div className="terminal-view" data-testid={`terminal-${session.id}`} data-task-project={taskLinks?.project??""}>
      <button onClick={() => onOpenPage?.({ kind: "html", path: "/tmp/核心机制.html" }, `ssh-${session.id}`)}>预览测试 HTML</button>
      <textarea
        aria-label="Terminal input"
        data-active={active}
        data-enabled={inputEnabled}
      />
    </div>
    );
  },
}));
vi.mock("../src/components/MonitorBar", () => ({ default: () => null }));
vi.mock("../src/components/SftpPanel", () => ({ default: (props: {paneId?: string; tmuxSessionName?: string; terminalCwd?: string; serverId?: string; headerActions?: React.ReactNode}) =>
  <div data-testid="sftp-identity" data-pane={props.paneId} data-tmux={props.tmuxSessionName} data-cwd={props.terminalCwd} data-server={props.serverId}>{props.headerActions}</div> }));
vi.mock("../src/components/ForwardPanel", () => ({ default: () => null }));

beforeEach(() => {
  teamServiceMock.url="";teamServiceMock.projects=[];teamServiceMock.snapshots={};
  terminalMock.connected = false;
  settingsMock.shortcuts = { newTab: "Ctrl+T", closePane: "Ctrl+W", nextTab: "Ctrl+Tab", previousTab: "Ctrl+Shift+Tab", switchTab: "Ctrl" };
  officeMock.exists=false;officeMock.visible=true;officeMock.collect.mockClear();officeMock.mail.mockClear();officeMock.publish.mockClear();
  vi.mocked(invoke).mockReset().mockResolvedValue([]);
  vi.mocked(deleteServer).mockReset().mockResolvedValue(undefined);
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

afterEach(() => {
  // Unmount before restoring IPC mocks; task cleanup can trigger App effects.
  cleanup();
  removeTask("osc-source-pane");
  focusTask("");
  vi.restoreAllMocks();
});

it("opens a web tab, preserves the terminal and switches/closes with tab shortcuts", async () => {
  localStorage.clear();
  vi.mocked(invoke).mockImplementation(async command => command === "sftp_read_text" ? "<h1>核心机制</h1>" : []);
  const view = render(<App/>);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "打开本地终端" }));
  fireEvent.click(screen.getByRole("button", { name: "预览测试 HTML" }));
  await screen.findByTitle("核心机制.html", { selector: "iframe" });
  expect(screen.getAllByRole("tab")).toHaveLength(2);
  expect(screen.queryByRole("button", { name: "左右分屏" })).toBeNull();
  expect(view.container.querySelector("textarea")?.dataset.active).toBe("false");
  fireEvent.keyDown(window, { key: "Tab", code: "Tab", ctrlKey: true });
  expect(screen.getByLabelText("Terminal input").dataset.active).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "预览测试 HTML" }));
  expect(screen.getAllByRole("tab")).toHaveLength(2);
  fireEvent.keyDown(window, { key: "w", ctrlKey: true });
  expect(screen.getAllByRole("tab")).toHaveLength(1);
  expect(screen.getByLabelText("Terminal input").dataset.active).toBe("true");
  expect(loadWorkspace([]).tabs).toHaveLength(1);
  view.unmount();
});

it("places the bookmark button at the far right of the tab bar, grouped apart from adjacent split buttons", async () => {
  localStorage.clear();
  const view = render(<App />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "打开本地终端" }));
  const header = view.container.querySelector(".workspace-tab-header") as HTMLElement;
  const splitH = screen.getByRole("button", { name: "左右分屏" });
  const splitV = screen.getByRole("button", { name: "上下分屏" });
  const bookmark = screen.getByRole("button", { name: "文件书签" });
  expect(splitH.nextElementSibling).toBe(splitV);
  const actions = splitH.parentElement as HTMLElement;
  const divider = header.querySelector(".workspace-tab-divider") as HTMLElement;
  expect(divider).toBeTruthy();
  expect(actions.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(divider.compareDocumentPosition(bookmark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(bookmark.title).toBe("文件书签");
  expect(bookmark.getAttribute("aria-label")).toBe("文件书签");
  expect(header.lastElementChild).toBe(bookmark);
  view.unmount();
});

it("opens and splits a local terminal without creating an SSH connection", async () => {
  localStorage.clear();
  const view = render(<App />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "打开本地终端" }));
  expect(screen.getAllByLabelText("Terminal input")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "左右分屏" }));
  expect(screen.getAllByLabelText("Terminal input")).toHaveLength(2);
  expect(loadWorkspace([]).tabs[0].panes.every(p => p.server.kind === "local")).toBe(true);
  expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "ssh_connect")).toBe(false);
  view.unmount();
});

it("routes an AI notification to the exact tmux pane with the backend request contract", async () => {
  terminalMock.connected = true;
  const servers = await loadServers();
  const remote = { id: "$7", created: 123, name: "agent", pane: "%9" };
  const task = { id: "a".repeat(64), provider: "codex", phase: "waiting", updated: 100, revision: "1", tmux: remote };
  vi.mocked(invoke).mockImplementation(async command => command === "ai_status" ? [task] : []);
  saveWorkspace({ tabs: [{ id: "saved", activePane: 0, panes: [{ id: "one", server: servers[0], tmux: remote }] }],
    activeTabId: "saved", groups: [], cwds: {} });
  const view = render(<App />);
  await act(async () => {});
  await act(async () => window.dispatchEvent(new CustomEvent("dssh-open-task", { detail: `ai:server:${task.id}` })));
  expect(invoke).toHaveBeenCalledWith("tmux_action", { sessionId: "ssh-one", request: {
    action: "select-pane", session: { id: "$7", created: 123 }, target: "%9",
  } });
  expect(view.container.querySelectorAll(".tab")).toHaveLength(1);
  expect(view.container.querySelector(".tab.active")).toBeTruthy();
});

it.each(["reminder", "card"] as const)("routes a native tmux %s to the exact existing session split and only acknowledges that pane", async entry => {
  terminalMock.connected = true;
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const servers = await loadServers();
  const remote = { id: "$7", created: 123, name: "agent" };
  const native = { sessionId: "$7", sessionCreated: 123, sessionName: "agent", paneId: "%9", windowId: "@2",
    windowActive: false, paneActive: true, state: "working", app: "cargo" };
  let panes = [native, { ...native, paneId: "%10", state: "working" }];
  vi.mocked(invoke).mockImplementation(async command => command === "tmux_program_status" ? { supported: true, panes } : []);
  saveWorkspace({ tabs: [
    { id: "watching", activePane: 0, panes: [{ id: "watcher", server: servers[0] }] },
    { id: "target", activePane: 0, panes: [{ id: "left", server: servers[0] }, { id: "right", server: servers[0], tmux: remote }] },
  ], activeTabId: "watching", groups: [], cwds: {} });
  const view = render(<App />);
  await act(async () => {});
  panes = panes.map(pane => ({ ...pane, state: "done" }));
  await act(async () => window.dispatchEvent(new Event("dssh-tmux-ps-refresh")));
  const id = tmuxProgramTaskId({ serverId: "server", sessionId: "$7", sessionCreated: 123, paneId: "%9" });
  expect(taskSnapshot().find(task => task.id === id)?.unread).toBe(true);
  if (entry === "reminder") {
    fireEvent.click(screen.getByRole("button", { name: /测试服务器 · agent %9 · 已完成/ }));
  } else {
    fireEvent.click(screen.getByRole("button", { name: "任务状态与提醒" }));
    fireEvent.click(screen.getByRole("button", { name: /测试服务器 · agent %9.*待查看/ }));
  }
  await act(async () => {});
  expect(invoke).toHaveBeenCalledWith("tmux_action", { sessionId: "ssh-watcher", request: {
    action: "select-pane", session: { id: "$7", created: 123 }, target: "%9",
  } });
  expect(view.container.querySelectorAll(".tab")).toHaveLength(2);
  expect(loadWorkspace(servers).activeTabId).toBe("target");
  expect(loadWorkspace(servers).tabs.find(tab => tab.id === "target")?.activePane).toBe(1);
  expect(taskSnapshot().find(task => task.id === id)?.unread).toBe(false);
  expect(taskSnapshot().find(task => task.tmux?.paneId === "%10")?.unread).toBe(true);
  view.unmount();
});

it("preserves unread and the current tab when native pane identity validation fails", async () => {
  terminalMock.connected = true;
  const servers = await loadServers();
  let phase = "working";
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === "tmux_program_status") return { supported: true, panes: [{ sessionId: "$7", sessionCreated: 123,
      sessionName: "old", paneId: "%9", windowId: "@2", windowActive: false, paneActive: false, state: phase }] };
    if (command === "tmux_action") throw new Error("会话已重建");
    return [];
  });
  saveWorkspace({ tabs: [{ id: "watching", activePane: 0, panes: [{ id: "watcher", server: servers[0] }] }],
    activeTabId: "watching", groups: [], cwds: {} });
  const view = render(<App />);
  await act(async () => {});
  phase = "blocked";
  await act(async () => window.dispatchEvent(new Event("dssh-tmux-ps-refresh")));
  const id = tmuxProgramTaskId({ serverId: "server", sessionId: "$7", sessionCreated: 123, paneId: "%9" });
  await act(async () => window.dispatchEvent(new CustomEvent("dssh-open-task", { detail: id })));
  expect(screen.getByRole("alert").textContent).toContain("会话已重建");
  expect(taskSnapshot().find(task => task.id === id)?.unread).toBe(true);
  expect(loadWorkspace(servers).activeTabId).toBe("watching");
  expect(view.container.querySelectorAll(".tab")).toHaveLength(1);
  view.unmount();
});

it.each(["ordinary SSH", "another server"] as const)("waits for a fresh pane snapshot before acknowledging a cached tmux tab entered from %s", async from => {
  terminalMock.connected = true;
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const servers = await loadServers();
  const remote = { id: "$7", created: 123, name: "agent" };
  const otherServer = from === "another server";
  const native = { sessionId: "$7", sessionCreated: 123, sessionName: "agent", paneId: "%9", windowId: "@2",
    windowActive: true, paneActive: true, state: "working" };
  let panes = [native];
  let defer = false;
  let resolveFresh!: (value: unknown) => void;
  const sourceConnection = otherServer ? "ssh-target-pane" : "ssh-watching-pane";
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command !== "tmux_program_status") return [];
    if ((args as { sessionId: string }).sessionId !== sourceConnection) return {
      supported: true, panes: [{ ...native, sessionId: "$1", sessionName: "local", paneId: "%1", windowId: "@1" }],
    };
    if (defer) return new Promise(resolve => { resolveFresh = resolve; });
    return { supported: true, panes };
  });
  saveWorkspace({ tabs: [
    { id: "watching", customTitle: "当前标签", activePane: 0, panes: [{ id: "watching-pane",
      server: otherServer ? LOCAL_SHELL : servers[0], ...(otherServer ? { tmux: { id: "$1", created: 123, name: "local" } } : {}) }] },
    { id: "target", customTitle: "缓存会话", activePane: 0, panes: [{ id: "target-pane", server: servers[0], tmux: remote }] },
  ], activeTabId: "watching", groups: [], cwds: {} });
  const view = render(<App />);
  await act(async () => {});
  panes = [{ ...native, state: "done" }];
  await act(async () => window.dispatchEvent(new Event("dssh-tmux-ps-refresh")));
  const id = tmuxProgramTaskId({ serverId: "server", sessionId: "$7", sessionCreated: 123, paneId: "%9" });
  expect(taskSnapshot().find(task => task.id === id)?.unread).toBe(true);
  defer = true;
  fireEvent.click(screen.getByRole("tab", { name: /缓存会话/ }));
  await act(async () => {});
  expect(loadWorkspace(servers).activeTabId).toBe("target");
  expect(taskSnapshot().find(task => task.id === id)?.unread).toBe(true);
  expect(resolveFresh).toBeTypeOf("function");
  await act(async () => { resolveFresh({ supported: true, panes }); });
  expect(taskSnapshot().find(task => task.id === id)?.unread).toBe(false);
  view.unmount();
});

it("keeps a newly completed pane unread when the same fresh snapshot says it is no longer visible", async () => {
  terminalMock.connected = true;
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const servers = await loadServers();
  const native = { sessionId: "$7", sessionCreated: 123, sessionName: "agent", paneId: "%9", windowId: "@2",
    windowActive: true, paneActive: true, state: "working" as string | null };
  let panes = [native, { ...native, paneId: "%10", windowId: "@3", windowActive: false, state: null }];
  vi.mocked(invoke).mockImplementation(async command => command === "tmux_program_status" ? { supported: true, panes } : []);
  saveWorkspace({ tabs: [{ id: "target", activePane: 0, panes: [{ id: "target-pane", server: servers[0],
    tmux: { id: "$7", created: 123, name: "agent" } }] }], activeTabId: "target", groups: [], cwds: {} });
  const view = render(<App />);
  await act(async () => {});
  const id = tmuxProgramTaskId({ serverId: "server", sessionId: "$7", sessionCreated: 123, paneId: "%9" });
  expect(taskSnapshot().find(task => task.id === id)?.programState).toBe("working");
  panes = [{ ...native, windowActive: false, state: "done" }, { ...native, paneId: "%10", windowId: "@3", state: null }];
  await act(async () => window.dispatchEvent(new Event("dssh-tmux-ps-refresh")));
  expect(taskSnapshot().find(task => task.id === id)?.unread).toBe(true);
  expect(screen.getByRole("button", { name: /测试服务器 · agent %9 · 已完成/ })).toBeTruthy();
  await act(async () => window.dispatchEvent(new Event("dssh-tmux-ps-refresh")));
  expect(taskSnapshot().find(task => task.id === id)?.unread).toBe(true);
  view.unmount();
});

it("does not reopen or acknowledge a tab closed while native pane navigation is pending", async () => {
  terminalMock.connected = true;
  const servers = await loadServers();
  const native = { sessionId: "$7", sessionCreated: 123, sessionName: "agent", paneId: "%9", windowId: "@2",
    windowActive: false, paneActive: true, state: "working" };
  let panes = [native];
  let finishNavigation!: (value: unknown) => void;
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === "tmux_program_status") return { supported: true, panes };
    if (command === "tmux_action") return new Promise(resolve => { finishNavigation = resolve; });
    return [];
  });
  saveWorkspace({ tabs: [
    { id: "watching", customTitle: "当前标签", activePane: 0, panes: [{ id: "watcher", server: servers[0] }] },
    { id: "target", customTitle: "待关闭标签", activePane: 0, panes: [{ id: "target-pane", server: servers[0],
      tmux: { id: "$7", created: 123, name: "agent" } }] },
  ], activeTabId: "watching", groups: [], cwds: {} });
  const view = render(<App />);
  await act(async () => {});
  panes = [{ ...native, state: "done" }];
  await act(async () => window.dispatchEvent(new Event("dssh-tmux-ps-refresh")));
  const id = tmuxProgramTaskId({ serverId: "server", sessionId: "$7", sessionCreated: 123, paneId: "%9" });
  await act(async () => window.dispatchEvent(new CustomEvent("dssh-open-task", { detail: id })));
  expect(finishNavigation).toBeTypeOf("function");
  fireEvent.click(within(screen.getByRole("tab", { name: /待关闭标签/ })).getByTitle("关闭标签"));
  await act(async () => { finishNavigation(undefined); });
  expect(loadWorkspace(servers).activeTabId).toBe("watching");
  expect(screen.getAllByRole("tab")).toHaveLength(1);
  expect(taskSnapshot().find(task => task.id === id)?.unread).toBe(true);
  view.unmount();
});

it.each(["reminder", "card"] as const)("opens an OSC child record from its %s in the source tab and split, then marks it read", async (entry) => {
  const servers = await loadServers();
  const tmux = entry === "card";
  saveWorkspace({
    tabs: [
      { id: "watching", customTitle: "当前标签", activePane: 0, panes: [{ id: "watching-pane", server: servers[0] }] },
      { id: "source-tab", customTitle: "来源标签", activePane: 0, panes: [
        { id: "other-split", server: servers[0] },
        { id: "osc-source-pane", server: servers[0], ...(tmux ? { tmux: { id: "$7", created: 123, name: "build" } } : {}) },
      ] },
    ],
    activeTabId: "watching", groups: [], cwds: {},
  });
  const view = render(<App />);
  await act(async () => {});
  focusTask("watching-pane");
  const id = programTaskId("osc-source-pane", "deploy/eu");
  expect(id).not.toBe("osc-source-pane");
  act(() => {
    ingestTaskOutput("osc-source-pane", "OSC source", "\x1b]7501;state=done:app=cargo:id=deploy/eu\x1b\\", { tmux });
  });
  expect(taskSnapshot().find(task => task.id === id)?.unread).toBe(true);
  expect(view.container.querySelector(".tab.active")?.textContent).toContain("当前标签");
  if (entry === "reminder") {
    fireEvent.click(within(view.container.querySelector(".task-reminder") as HTMLElement).getByRole("button", { name: /OSC source/ }));
  } else {
    fireEvent.click(screen.getByRole("button", { name: "任务状态与提醒" }));
    const panel = screen.getByRole("region", { name: "tasks 停靠面板" });
    expect(within(panel).getByText("deploy/eu")).toBeTruthy();
    expect(within(panel).getByText("tmux 透传 · 来源为此标签")).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: /OSC source/ }));
  }
  expect(view.container.querySelector(".tab.active")?.textContent).toContain("来源标签");
  const restored = loadWorkspace(servers);
  expect(restored.activeTabId).toBe("source-tab");
  expect(restored.tabs.find(tab => tab.id === "source-tab")?.activePane).toBe(1);
  const terminalInputs = view.container.querySelectorAll<HTMLTextAreaElement>("textarea[aria-label='Terminal input']");
  expect(terminalInputs[2].dataset.active).toBe("true");
  expect(taskSnapshot().find(task => task.id === id)?.unread).toBe(false);
  expect(view.container.querySelector(".task-reminder")).toBeNull();
  expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "tmux_action")).toBe(false);
  view.unmount();
});

it("restores the workspace after server loading even in StrictMode and persists changes across reopening", async () => {
  const servers = await loadServers();
  saveWorkspace({
    tabs: [{ id: "saved", customTitle: "恢复的工作", splitDir: "column", activePane: 1,
      panes: [{ id: "one", server: servers[0] }, { id: "two", server: servers[0], tmux: { id: "$7", created: 123, name: "agent" } }] }],
    activeTabId: "saved", groups: [], cwds: { one: "/repo" },
  });
  const first = render(<StrictMode><App /></StrictMode>);
  await act(async () => {});
  expect(first.container.querySelectorAll(".tab")).toHaveLength(1);
  expect(first.container.querySelectorAll(".pane")).toHaveLength(2);
  expect((first.container.querySelector(".panes") as HTMLElement).style.flexDirection).toBe("column");
  expect(first.container.querySelectorAll(".pane")[1].classList.contains("focused")).toBe(true);
  expect(loadWorkspace(servers).tabs[0].panes[1].tmux).toEqual({ id: "$7", created: 123, name: "agent" });
  fireEvent.doubleClick(first.container.querySelector(".server-item")!);
  first.unmount();
  const reopened = render(<App />);
  await act(async () => {});
  expect(reopened.container.querySelectorAll(".tab")).toHaveLength(2);
  expect(reopened.container.querySelectorAll(".pane")).toHaveLength(3);
  expect(reopened.container.querySelector(".tab")?.textContent).toContain("恢复的工作");
});

it("reports damaged workspace data without overwriting it on startup", async () => {
  localStorage.setItem("dssh.workspace.v1", "broken");
  render(<App />);
  await act(async () => {});
  expect(screen.getByRole("alert").textContent).toContain("工作现场恢复失败");
  expect(localStorage.getItem("dssh.workspace.v1")).toBe("broken");
});

it("requires explicit confirmation before deleting a saved connection", async () => {
  const { container } = await setup();
  fireEvent.click(screen.getByTitle("删除"));
  expect(screen.getByRole("dialog", { name: "删除保存的连接" })).toBeTruthy();
  expect(screen.getByRole("dialog").textContent).toContain("root@example.com:22");
  expect(deleteServer).not.toHaveBeenCalled();
  expect(
    container
      .querySelector(".terminal-view textarea")
      ?.getAttribute("data-enabled"),
  ).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(deleteServer).not.toHaveBeenCalled();
  expect(container.querySelectorAll(".tab")).toHaveLength(2);
  fireEvent.click(screen.getByTitle("删除"));
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "确认删除" })),
  );
  expect(deleteServer).toHaveBeenCalledExactlyOnceWith("server");
  expect(container.querySelectorAll(".server-item")).toHaveLength(0);
  expect(container.querySelectorAll(".tab")).toHaveLength(0);
});

it("keeps the connection and displays deletion errors for retry", async () => {
  const { container } = await setup();
  vi.mocked(deleteServer).mockRejectedValueOnce(new Error("保存失败"));
  fireEvent.click(screen.getByTitle("删除"));
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "确认删除" })),
  );
  expect(screen.getByRole("alert").textContent).toContain("保存失败");
  expect(container.querySelectorAll(".server-item")).toHaveLength(1);
  expect(container.querySelectorAll(".tab")).toHaveLength(2);
});

async function setup() {
  const view = render(<App />);
  await act(async () => {});
  const item = view.container.querySelector(".server-item")!;
  fireEvent.doubleClick(item);
  fireEvent.doubleClick(item);
  return view;
}

const key = (target: Element | Window, init: KeyboardEventInit) =>
  fireEvent.keyDown(target, init);

it("cycles tabs in both directions including reverse wraparound", async () => {
  const { container } = await setup();
  const tabs = () => Array.from(container.querySelectorAll(".tab"));
  key(window, { key: "1", ctrlKey: true });
  expect(tabs()[0].classList.contains("active")).toBe(true);
  // Three tabs distinguish forward from backward traversal.
  fireEvent.doubleClick(container.querySelector(".server-item")!);
  key(window, { key: "Tab", code: "Tab", ctrlKey: true, shiftKey: true });
  expect(tabs()[1].classList.contains("active")).toBe(true);
  key(window, { key: "1", ctrlKey: true });
  key(window, { key: "Tab", code: "Tab", ctrlKey: true, shiftKey: true });
  expect(tabs()[2].classList.contains("active")).toBe(true);
  key(window, { key: "Tab", code: "Tab", ctrlKey: true });
  expect(tabs()[0].classList.contains("active")).toBe(true);
});

it("does not close sessions from ordinary input controls", async () => {
  const { container } = await setup();
  key(container.querySelector(".sidebar-search input")!, {
    key: "w",
    ctrlKey: true,
  });
  expect(container.querySelectorAll(".tab")).toHaveLength(2);
});

it("blocks page select-all while preserving input and terminal shortcuts", async () => {
  const { container } = await setup();
  const selectAll = { key: "a", ctrlKey: true };
  expect(key(container.querySelector(".server-item")!, selectAll)).toBe(false);
  expect(key(window, { key: "a", metaKey: true })).toBe(false);
  expect(
    key(container.querySelector(".sidebar-search input")!, selectAll),
  ).toBe(true);
  expect(
    key(container.querySelector(".terminal-view textarea")!, selectAll),
  ).toBe(true);
  // The guard also applies while a dialog is open, before its shortcut exemptions.
  key(window, { key: "t", ctrlKey: true });
  expect(key(document.body, selectAll)).toBe(false);
});

it("ignores application keys during IME composition", async () => {
  const { container } = await setup();
  key(window, { key: "w", ctrlKey: true, isComposing: true });
  key(window, { key: "w", ctrlKey: true, keyCode: 229 } as KeyboardEventInit);
  expect(container.querySelectorAll(".tab")).toHaveLength(2);
});

it("suspends terminal input and session shortcuts while the picker is open", async () => {
  const { container } = await setup();
  key(window, { key: "t", ctrlKey: true });
  expect(document.activeElement).toBe(
    document.querySelector(".server-picker-item"),
  );
  expect(
    screen
      .getAllByLabelText("Terminal input")
      .every((input) => input.getAttribute("data-enabled") === "false"),
  ).toBe(true);
  key(window, { key: "w", ctrlKey: true });
  expect(container.querySelectorAll(".tab")).toHaveLength(2);
  key(window, { key: "Escape" });
  expect(
    screen
      .getAllByLabelText("Terminal input")
      .every((input) => input.getAttribute("data-enabled") === "true"),
  ).toBe(true);
});

it("settings supports Escape without letting IME cancellation close it", async () => {
  const { container } = await setup();
  fireEvent.click(screen.getByTitle("设置"));
  const modal = document.querySelector(".modal")!;
  expect(modal.contains(document.activeElement)).toBe(true);
  key(document.activeElement!, { key: "Escape", isComposing: true });
  expect(document.querySelector(".modal")).toBeTruthy();
  key(document.activeElement!, { key: "Escape" });
  expect(document.querySelector(".modal")).toBeNull();
});

it("does not commit or cancel tab rename while choosing an IME candidate", async () => {
  const { container } = await setup();
  fireEvent.doubleClick(
    container.querySelector(".tab.active > span:nth-child(2)")!,
  );
  const input = container.querySelector(".tab-title-input")!;
  fireEvent.change(input, { target: { value: "生产环境" } });
  key(input, { key: "Enter", isComposing: true });
  expect(container.querySelector(".tab-title-input")).toBe(input);
  key(input, { key: "Escape", isComposing: true });
  expect(container.querySelector(".tab-title-input")).toBe(input);
  key(input, { key: "Enter" });
  expect(container.querySelector(".tab.active")!.textContent).toContain(
    "生产环境",
  );
});

it("handles terminal application shortcuts before they can reach a remote encoder", async () => {
  const { container } = await setup();
  const input = screen.getAllByLabelText("Terminal input")[1];
  const encodeRemote = vi.fn();
  input.addEventListener("keydown", encodeRemote);
  key(input, { key: "t", ctrlKey: true });
  expect(encodeRemote).not.toHaveBeenCalled();
  expect(document.querySelector(".server-picker")).toBeTruthy();
});

it("assigns no shortcut by default and leaves the keys to the terminal", async () => {
  settingsMock.shortcuts = undefined;
  const { container } = await setup();
  const input = screen.getAllByLabelText("Terminal input")[1];
  const encodeRemote = vi.fn();
  input.addEventListener("keydown", encodeRemote);
  for (const [value, code] of [["b", "KeyB"], ["w", "KeyW"], ["t", "KeyT"], ["1", "Digit1"], ["Tab", "Tab"]])
    expect(key(input, { key: value, code, ctrlKey: true })).toBe(true);
  expect(encodeRemote).toHaveBeenCalledTimes(5);
  expect(container.querySelectorAll(".tab")).toHaveLength(2);
  expect(document.querySelector(".server-picker")).toBeNull();
  expect(screen.getByRole("button", { name: "新建标签" }).title).toBe("新建标签");
});

it("keeps an unassigned ⌘W from reaching the window menu", async () => {
  settingsMock.shortcuts = undefined;
  const { container } = await setup();
  const meta = { key: "w", code: "KeyW", metaKey: true };
  expect(key(window, meta)).toBe(false);
  expect(key(screen.getAllByLabelText("Terminal input")[1], meta)).toBe(false);
  fireEvent.click(screen.getByTitle("设置"));
  expect(key(document.activeElement!, meta)).toBe(false);
  expect(container.querySelectorAll(".tab")).toHaveLength(2);
});

it("runs assigned actions, without repeating a held close", async () => {
  settingsMock.shortcuts = { switchTab: "Alt", previousTab: "F6", closePane: "Ctrl+W" };
  const { container } = await setup();
  const active = () => [...container.querySelectorAll(".tab")].findIndex((tab) => tab.classList.contains("active"));
  key(window, { key: "1", code: "Digit1", altKey: true });
  expect(active()).toBe(0);
  key(window, { key: "F6", code: "F6" });
  expect(active()).toBe(1);
  expect(key(window, { key: "w", code: "KeyW", ctrlKey: true, repeat: true })).toBe(false);
  expect(container.querySelectorAll(".tab")).toHaveLength(2);
  expect(screen.getByRole("button", { name: "新建标签" }).title).toBe("新建标签");
});

it("leaves normal terminal control keys to the remote encoder", async () => {
  await setup();
  const input = screen.getAllByLabelText("Terminal input")[1];
  const encodeRemote = vi.fn();
  input.addEventListener("keydown", encodeRemote);
  expect(key(input, { key: "c", ctrlKey: true })).toBe(true);
  expect(key(input, { key: "d", ctrlKey: true })).toBe(true);
  expect(encodeRemote).toHaveBeenCalledTimes(2);
});

it("collects for an existing office only while main is visible and passes presence to publisher",async()=>{
 localStorage.clear();const view=render(<App/>);await act(async()=>{});
 expect(officeMock.collect.mock.lastCall?.[0].enabled).toBe(false);expect(officeMock.publish.mock.lastCall?.[1]).toBe(false);
 officeMock.exists=true;view.rerender(<App/>);expect(officeMock.collect.mock.lastCall?.[0].enabled).toBe(true);expect(officeMock.publish.mock.lastCall?.[1]).toBe(true);expect(officeMock.collect.mock.lastCall?.[0].officeExists).toBe(true);
 officeMock.visible=false;view.rerender(<App/>);expect(officeMock.collect.mock.lastCall?.[0].enabled).toBe(false);
 officeMock.exists=false;officeMock.visible=true;view.rerender(<App/>);expect(officeMock.collect.mock.lastCall?.[0].enabled).toBe(false);view.unmount();
});
it.each(["ssh","local"])("opens the service room without a Lead binding or tmux and gates mail (%s)",async kind=>{
 localStorage.clear();terminalMock.connected=true;
 vi.mocked(invoke).mockImplementation(async command => command === "collaboration_worktree" ? "/repo" : command === "collaboration_request" ? "[]" : []);
 teamServiceMock.url="https://team.example.invalid";teamServiceMock.projects=["office"];
 const servers=await loadServers();saveWorkspace({tabs:[{id:"mail-tab",activePane:0,panes:[{id:"mail-pane",server:kind==="local"?LOCAL_SHELL:servers[0]}]}],activeTabId:"mail-tab",groups:[],cwds:{}});
 const view=render(<App/>);await act(async()=>{});
 const enabled=()=>officeMock.mail.mock.lastCall?.[0].enabled;
 expect(enabled()).toBe(false);
 fireEvent.click(screen.getByRole("button",{name:"团队 · 打开成员终端"}));await act(async()=>{});
 fireEvent.click(screen.getByRole("button",{name:"房间"}));expect(enabled()).toBe(true);
 officeMock.visible=false;view.rerender(<App/>);expect(enabled()).toBe(false);
 officeMock.visible=true;view.rerender(<App/>);expect(enabled()).toBe(true);
 fireEvent.click(screen.getByRole("button",{name:"房间"}));expect(enabled()).toBe(false);
 officeMock.exists=true;view.rerender(<App/>);expect(enabled()).toBe(true);
 officeMock.visible=false;view.rerender(<App/>);expect(enabled()).toBe(false);view.unmount();
});

it("follows the active team lock and releases it on pane switches and panel close",async()=>{
 localStorage.clear();terminalMock.connected=true;
 const servers=await loadServers();const server=servers[0];
 const one={id:"$21",created:21,name:"worker-alpha"};const two={id:"$22",created:22,name:"worker-beta"};
 const member=(project:string,tmux:typeof one)=>({project,email:`${project}@example.invalid`,role:project,host:server.host,port:server.port,username:server.username,workdir:"/srv/example",tmux});
 teamServiceMock.url="https://team.example.invalid/api/v1";teamServiceMock.projects=["alpha","beta"];
 teamServiceMock.snapshots=Object.fromEntries([["alpha",one],["beta",two]].map(([project,tmux])=>[project,{project,seq:1,lseq:1,members:[member(project as string,tmux as typeof one)],ai:{},live:{},machines:{},offline:false,status:"online",identity:project}]));
 saveLookupSettings({...defaultLookupSettings(),boardUrl:"https://board.example.invalid",lockedProject:"old-global",teamLocks:{[teamLookupScope(teamServiceMock.url,"alpha")!.key]:"shared"}});
 vi.mocked(invoke).mockImplementation(async command=>command==="taskboard_get"?{status:200,body:JSON.stringify({projects:[{slug:"alpha",name:"Alpha"},{slug:"beta",name:"Beta"},{slug:"shared",name:"Shared"}]})}:[]);
 saveWorkspace({tabs:[{id:"first",activePane:0,panes:[{id:"first-pane",server,tmux:one}]},{id:"second",activePane:0,panes:[{id:"second-pane",server,tmux:two}]}],activeTabId:"first",groups:[],cwds:{}});
 const {container}=render(<App/>);await act(async()=>{});
 const first=()=>screen.getByTestId("terminal-first-pane").getAttribute("data-task-project");
 const second=()=>screen.getByTestId("terminal-second-pane").getAttribute("data-task-project");
 expect(first()).toBe("alpha");expect(second()).toBe("beta");
 expect(officeMock.publish.mock.lastCall?.[0].activeProject).toBe("alpha");
 fireEvent.click(screen.getByRole("button",{name:"团队 · 打开成员终端"}));await waitFor(()=>expect(first()).toBe("shared"));
 fireEvent.change(screen.getByLabelText("团队项目"),{target:{value:"beta"}});await waitFor(()=>expect(first()).toBe("beta"));
 fireEvent.click(container.querySelectorAll(".tab")[1]);await waitFor(()=>expect(first()).toBe("alpha"));expect(second()).toBe("beta");
 expect(officeMock.publish.mock.lastCall?.[0].activeProject).toBe("beta");
 expect(JSON.stringify(officeMock.publish.mock.lastCall?.[0])).not.toContain(server.host);
 fireEvent.click(container.querySelectorAll(".tab")[0]);await waitFor(()=>expect(first()).toBe("shared"));
 fireEvent.click(screen.getByRole("button",{name:"关闭团队"}));await waitFor(()=>expect(first()).toBe("alpha"));
 expect(officeMock.publish.mock.lastCall?.[0].activeProject).toBe("alpha");
});

it("keeps team project lock and office activeProject on the pinned session until unpinned",async()=>{
 localStorage.clear();terminalMock.connected=true;
 const servers=await loadServers();const server=servers[0];
 const one={id:"$21",created:21,name:"worker-alpha"};const two={id:"$22",created:22,name:"worker-beta"};
 const member=(project:string,tmux:typeof one)=>({project,email:`${project}@example.invalid`,role:project,host:server.host,port:server.port,username:server.username,workdir:"/srv/example",tmux});
 teamServiceMock.url="https://team.example.invalid/api/v1";teamServiceMock.projects=["alpha","beta"];
 teamServiceMock.snapshots=Object.fromEntries([["alpha",one],["beta",two]].map(([project,tmux])=>[project,{project,seq:1,lseq:1,members:[member(project as string,tmux as typeof one)],ai:{},live:{},machines:{},offline:false,status:"online",identity:project}]));
 saveLookupSettings({...defaultLookupSettings(),boardUrl:"https://board.example.invalid",lockedProject:"old-global",teamLocks:{[teamLookupScope(teamServiceMock.url,"alpha")!.key]:"shared"}});
 vi.mocked(invoke).mockImplementation(async command=>command==="taskboard_get"?{status:200,body:JSON.stringify({projects:[{slug:"alpha",name:"Alpha"},{slug:"beta",name:"Beta"},{slug:"shared",name:"Shared"}]})}:[]);
 saveWorkspace({tabs:[{id:"first",activePane:0,panes:[{id:"first-pane",server,tmux:one}]},{id:"second",activePane:0,panes:[{id:"second-pane",server,tmux:two}]}],activeTabId:"first",groups:[],cwds:{}});
 const {container}=render(<App/>);await act(async()=>{});
 const first=()=>screen.getByTestId("terminal-first-pane").getAttribute("data-task-project");
 const second=()=>screen.getByTestId("terminal-second-pane").getAttribute("data-task-project");
 fireEvent.click(screen.getByRole("button",{name:"团队 · 打开成员终端"}));await waitFor(()=>expect(first()).toBe("shared"));
 const pinBtn=screen.getByRole("button",{name:"固定到当前会话"});
 expect(pinBtn.getAttribute("aria-pressed")).toBe("false");
 fireEvent.click(pinBtn);
 const unpinBtn=screen.getByRole("button",{name:"取消固定"});
 expect(unpinBtn.getAttribute("aria-pressed")).toBe("true");
 expect(unpinBtn.textContent).toContain("已固定");
 fireEvent.click(container.querySelectorAll(".tab")[1]);await act(async()=>{});
 expect(first()).toBe("shared");
 expect(second()).toBe("beta");
 expect(officeMock.publish.mock.lastCall?.[0].activeProject).toBe("alpha");
 fireEvent.click(screen.getByRole("button",{name:"取消固定"}));
 await waitFor(()=>expect(first()).toBe("alpha"));
 expect(second()).toBe("beta");
 expect(officeMock.publish.mock.lastCall?.[0].activeProject).toBe("beta");
});

it("pins SFTP to a session across tab switches and restores follow with notice when the pinned session closes", async () => {
  localStorage.clear();
  terminalMock.connected = true;
  const servers = await loadServers();
  saveWorkspace({
    tabs: [
      { id: "tab-a", activePane: 0, panes: [{ id: "pane-a", server: servers[0] }] },
      { id: "tab-b", activePane: 0, panes: [{ id: "pane-b", server: servers[0] }] },
    ],
    activeTabId: "tab-a",
    groups: [],
    cwds: { "pane-a": "/dir-a", "pane-b": "/dir-b" },
  });
  const { container } = render(<App />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "文件 · SFTP" }));
  expect(screen.getByTestId("sftp-identity").dataset.pane).toBe("pane-a");

  // Pin SFTP to pane-a and switch to tab-b -> SFTP stays on pane-a
  fireEvent.click(screen.getByRole("button", { name: "固定到当前会话" }));
  expect(screen.getByRole("button", { name: "取消固定" }).getAttribute("data-pinned")).toBe("true");
  fireEvent.click(container.querySelectorAll(".tab")[1]);
  await act(async () => {});
  expect(screen.getByTestId("sftp-identity").dataset.pane).toBe("pane-a");

  // Close tab-a -> SFTP unpins automatically, follows pane-b, and shows status notice
  const closeTabA = within(container.querySelectorAll(".tab")[0] as HTMLElement).getByRole("button", { name: "关闭标签" });
  fireEvent.click(closeTabA);
  await waitFor(() => expect(screen.getByTestId("sftp-identity").dataset.pane).toBe("pane-b"));
  expect(screen.getByRole("button", { name: "固定到当前会话" }).getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByRole("status").textContent).toContain("已固定的会话已关闭，恢复跟随");
});


it("passes the active pane identity and terminal cwd to SFTP", async () => {
  terminalMock.connected = true;
  const servers = await loadServers();
  saveWorkspace({ tabs: [{ id: "sftp-tab", activePane: 0, panes: [
    { id: "sftp-left", server: servers[0], tmux: { id: "$1", created: 123, name: "work" } },
    { id: "sftp-right", server: servers[0] },
  ] }], activeTabId: "sftp-tab", groups: [], cwds: { "sftp-left": "/left", "sftp-right": "/right" } });
  render(<App/>);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", {name: "文件 · SFTP"}));
  expect(screen.getByTestId("sftp-identity").dataset).toMatchObject({pane: "sftp-left", tmux: "work", cwd: "/left", server: "server"});
  fireEvent.click(screen.getByTestId("terminal-sftp-right"));
  await waitFor(() => expect(screen.getByTestId("sftp-identity").dataset.pane).toBe("sftp-right"));
  expect(screen.getByTestId("sftp-identity").dataset).toMatchObject({cwd: "/right", server: "server"});
  expect(screen.getByTestId("sftp-identity").dataset.tmux).toBeUndefined();
});

it.each([false,true])("Adventure opens a Lead through member navigation (already open: %s)", async existing => {
  terminalMock.connected=true;
  const servers=await loadServers(), server=servers[0];
  const tmux={id:"$41",created:41,name:"project-lead"};
  const lead={project:"adventure",email:"project-lead@example.invalid",role:"Lead",host:server.host,port:server.port,username:server.username,workdir:"/work/project",tmux};
  teamServiceMock.url="https://team.example.invalid/api/v1";teamServiceMock.projects=["adventure"];
  teamServiceMock.snapshots={adventure:{project:"adventure",seq:1,lseq:1,members:[lead],ai:{},live:{},machines:{},offline:false,status:"online",identity:"adventure"}};
  vi.mocked(invoke).mockImplementation(async command=>command==="collaboration_worktree"?"/work/project":[]);
  saveWorkspace({tabs:[{id:"start",activePane:0,panes:[{id:"start-pane",server}]},...(existing?[{id:"lead-tab",activePane:0,panes:[{id:"lead-pane",server,tmux}]}]:[])],activeTabId:"start",groups:[],cwds:{}});
  render(<App/>);await act(async()=>{});
  const before=screen.getAllByRole("tab").length;
  fireEvent.click(screen.getByRole("button",{name:"冒险团"}));
  fireEvent.click(screen.getByRole("button",{name:"打开 Lead · adventure · project-lead"}));
  await waitFor(()=>expect(loadWorkspace(servers).activeTabId).not.toBe("start"));
  expect(screen.getAllByRole("tab")).toHaveLength(before+(existing?0:1));
  const workspace=loadWorkspace(servers), target=workspace.tabs.find(t=>t.id===workspace.activeTabId)!;
  expect(target.panes[target.activePane]).toMatchObject({server,tmux});
  if(existing)expect(invoke).toHaveBeenCalledWith("collaboration_worktree",{sessionId:"ssh-lead-pane",target:{id:"$41",created:41}});
});

it.each([false,true])("Adventure team button opens the team view on its side and targets that project (tabs: %s)", async withTabs => {
  terminalMock.connected=true;
  const servers=await loadServers(), server=servers[0];
  const tmuxFor=(id:string,created:number)=>({id,created,name:`${id}-lead`});
  const lead=(project:string,tmux:{id:string;created:number;name:string})=>({project,email:`${project}-lead@example.invalid`,role:"Lead",host:server.host,port:server.port,username:server.username,workdir:`/work/${project}`,tmux});
  const alphaLead=lead("alpha",tmuxFor("$51",51)), betaLead=lead("beta",tmuxFor("$52",52));
  teamServiceMock.url="https://team.example.invalid/api/v1";teamServiceMock.projects=["alpha","beta"];
  teamServiceMock.snapshots=Object.fromEntries([["alpha",alphaLead],["beta",betaLead]].map(([project,member])=>[project,{project,seq:1,lseq:1,members:[member],ai:{},live:{},machines:{},offline:false,status:"online",identity:project}])) as typeof teamServiceMock.snapshots;
  vi.mocked(invoke).mockImplementation(async command=>command==="agent_sessions"?{sessions:[]}:[]);
  if(withTabs) saveWorkspace({tabs:[{id:"start",activePane:0,panes:[{id:"start-pane",server,tmux:alphaLead.tmux}]}],activeTabId:"start",groups:[],cwds:{}});
  const view=render(<App/>);await act(async()=>{});
  expect(screen.queryByRole("button",{name:"关闭团队"})).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"冒险团"}));
  fireEvent.click(screen.getByRole("button",{name:"打开 beta 的 Lead 会话和团队"}));
  await waitFor(()=>expect(screen.getByText("团队 · beta")).toBeTruthy());
  const teamPanel=view.container.querySelector(".panel-dock-right .collaboration-panel");
  expect(teamPanel).toBeTruthy();
  expect((within(teamPanel as HTMLElement).getByLabelText("团队项目") as HTMLSelectElement).value).toBe("beta");
  await waitFor(()=>expect(document.activeElement?.getAttribute("data-member-key")).toBe("beta-lead@example.invalid"));
  view.unmount();
});

it("Adventure team button targets the pinned team panel without unpinning when team is pinned to another session", async () => {
  localStorage.clear();
  terminalMock.connected = true;
  const servers = await loadServers(), server = servers[0];
  const tmuxFor = (id: string, created: number) => ({ id, created, name: `${id}-lead` });
  const lead = (project: string, tmux: { id: string; created: number; name: string }) => ({
    project, email: `${project}-lead@example.invalid`, role: "Lead",
    host: server.host, port: server.port, username: server.username, workdir: `/work/${project}`, tmux,
  });
  const alphaLead = lead("alpha", tmuxFor("$61", 61));
  const betaLead = lead("beta", tmuxFor("$62", 62));
  const gammaLead = lead("gamma", tmuxFor("$63", 63));
  teamServiceMock.url = "https://team.example.invalid/api/v1";
  teamServiceMock.projects = ["alpha", "beta", "gamma"];
  teamServiceMock.snapshots = Object.fromEntries(
    [["alpha", alphaLead], ["beta", betaLead], ["gamma", gammaLead]].map(([project, member]) => [
      project,
      { project, seq: 1, lseq: 1, members: [member], ai: {}, live: {}, machines: {}, offline: false, status: "online", identity: project },
    ]),
  ) as typeof teamServiceMock.snapshots;
  vi.mocked(invoke).mockImplementation(async command => command === "agent_sessions" ? { sessions: [] } : []);
  saveWorkspace({
    tabs: [
      { id: "tab-alpha", activePane: 0, panes: [{ id: "pane-alpha", server, tmux: alphaLead.tmux }] },
      { id: "tab-beta", activePane: 0, panes: [{ id: "pane-beta", server, tmux: betaLead.tmux }] },
    ],
    activeTabId: "tab-alpha",
    groups: [],
    cwds: {},
  });
  const view = render(<App />);
  await act(async () => {});

  // Open team on tab-alpha, pin it to pane-alpha, then switch to tab-beta
  fireEvent.click(screen.getByRole("button", { name: "团队 · 打开成员终端" }));
  await waitFor(() => expect(screen.getByText("团队 · alpha")).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "固定到当前会话" }));
  expect(screen.getByRole("button", { name: "取消固定" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(view.container.querySelectorAll(".tab")[1]);
  await act(async () => {});
  expect(screen.getByText("团队 · alpha")).toBeTruthy();

  // Open Adventure and click "打开 gamma 的 Lead 会话和团队" -> switches to the Lead's
  // session and repoints the pin to it without unpinning.
  fireEvent.click(screen.getByRole("button", { name: "冒险团" }));
  fireEvent.click(screen.getByRole("button", { name: "打开 gamma 的 Lead 会话和团队" }));
  await waitFor(() => expect(screen.getByText("团队 · gamma")).toBeTruthy());
  expect((screen.getByLabelText("团队项目") as HTMLSelectElement).value).toBe("gamma");
  expect(screen.getByRole("button", { name: "取消固定" }).getAttribute("aria-pressed")).toBe("true");
  const opened = loadWorkspace(servers);
  const active = opened.tabs.find(tab => tab.id === opened.activeTabId)!;
  expect(active.panes[active.activePane].tmux).toMatchObject(gammaLead.tmux);
  await waitFor(() => expect(document.activeElement?.getAttribute("data-member-key")).toBe("gamma-lead@example.invalid"));
  // Switching away keeps the team panel on the Lead's newly opened session (pin was repointed).
  const tabsNow = view.container.querySelectorAll(".tab");
  fireEvent.click(tabsNow[0]);
  await act(async () => {});
  expect(screen.getByText("团队 · gamma")).toBeTruthy();
  expect(screen.getByRole("button", { name: "取消固定" }).getAttribute("aria-pressed")).toBe("true");
  view.unmount();
});

it("Adventure team button switches to an already-open Lead tab, activates its pane and focuses that project", async () => {
  localStorage.clear();
  terminalMock.connected = true;
  const servers = await loadServers(), server = servers[0];
  const tmuxFor = (id: string, created: number) => ({ id, created, name: `${id}-lead` });
  const alphaLead = {
    project: "alpha", email: "alpha-lead@example.invalid", role: "Lead",
    host: server.host, port: server.port, username: server.username, workdir: "/work/alpha", tmux: tmuxFor("$71", 71),
  };
  teamServiceMock.url = "https://team.example.invalid/api/v1";
  teamServiceMock.projects = ["alpha"];
  teamServiceMock.snapshots = {
    alpha: { project: "alpha", seq: 1, lseq: 1, members: [alphaLead], ai: {}, live: {}, machines: {}, offline: false, status: "online", identity: "alpha" },
  } as typeof teamServiceMock.snapshots;
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === "agent_sessions") return { sessions: [] } as never;
    if (command === "collaboration_worktree") return alphaLead.workdir as never;
    return [] as never;
  });
  saveWorkspace({
    tabs: [
      { id: "start", activePane: 0, panes: [{ id: "start-pane", server }] },
      { id: "lead-tab", activePane: 0, panes: [{ id: "lead-other-pane", server, tmux: tmuxFor("$70", 70) }, { id: "lead-pane", server, tmux: alphaLead.tmux }] },
    ],
    activeTabId: "start",
    groups: [],
    cwds: {},
  });
  const view = render(<App />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "冒险团" }));
  fireEvent.click(screen.getByRole("button", { name: "打开 alpha 的 Lead 会话和团队" }));
  await waitFor(() => expect(screen.getByText("团队 · alpha")).toBeTruthy());
  await waitFor(() => {
    const workspace = loadWorkspace(servers);
    expect(workspace.activeTabId).toBe("lead-tab");
    expect(workspace.tabs.find(tab => tab.id === "lead-tab")?.activePane).toBe(1);
  });
  expect(screen.getAllByRole("tab")).toHaveLength(2);
  expect((screen.getByLabelText("团队项目") as HTMLSelectElement).value).toBe("alpha");
  await waitFor(() => expect(document.activeElement?.getAttribute("data-member-key")).toBe("alpha-lead@example.invalid"));
  view.unmount();
});

it("Adventure team button opens a new Lead tab when absent and locates the team panel on the new pane", async () => {
  localStorage.clear();
  terminalMock.connected = true;
  const servers = await loadServers(), server = servers[0];
  const tmuxFor = (id: string, created: number) => ({ id, created, name: `${id}-lead` });
  const betaLead = {
    project: "beta", email: "beta-lead@example.invalid", role: "Lead",
    host: server.host, port: server.port, username: server.username, workdir: "/work/beta", tmux: tmuxFor("$72", 72),
  };
  teamServiceMock.url = "https://team.example.invalid/api/v1";
  teamServiceMock.projects = ["beta"];
  teamServiceMock.snapshots = {
    beta: { project: "beta", seq: 1, lseq: 1, members: [betaLead], ai: {}, live: {}, machines: {}, offline: false, status: "online", identity: "beta" },
  } as typeof teamServiceMock.snapshots;
  vi.mocked(invoke).mockImplementation(async command => command === "agent_sessions" ? { sessions: [] } as never : [] as never);
  saveWorkspace({
    tabs: [{ id: "start", activePane: 0, panes: [{ id: "start-pane", server }] }],
    activeTabId: "start",
    groups: [],
    cwds: {},
  });
  const view = render(<App />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "冒险团" }));
  fireEvent.click(screen.getByRole("button", { name: "打开 beta 的 Lead 会话和团队" }));
  await waitFor(() => expect(screen.getByText("团队 · beta")).toBeTruthy());
  await waitFor(() => {
    const workspace = loadWorkspace(servers);
    expect(workspace.tabs).toHaveLength(2);
    const active = workspace.tabs.find(tab => tab.id === workspace.activeTabId)!;
    expect(active.id).not.toBe("start");
    expect(active.panes[active.activePane]).toMatchObject({ server, tmux: betaLead.tmux, tmuxWorkdir: betaLead.workdir });
  });
  expect((screen.getByLabelText("团队项目") as HTMLSelectElement).value).toBe("beta");
  await waitFor(() => expect(document.activeElement?.getAttribute("data-member-key")).toBe("beta-lead@example.invalid"));
  view.unmount();
});

it("Adventure team button reports open errors on the Lead card and stays in Adventure without opening team", async () => {
  localStorage.clear();
  terminalMock.connected = true;
  const servers = await loadServers(), server = servers[0];
  const alphaLead = {
    project: "alpha", email: "alpha-lead@example.invalid", role: "Lead",
    host: server.host, port: server.port, username: server.username, workdir: "/work/alpha",
    tmux: { id: "$73", created: 73, name: "alpha-lead" },
  };
  teamServiceMock.url = "https://team.example.invalid/api/v1";
  teamServiceMock.projects = ["alpha"];
  teamServiceMock.snapshots = {
    alpha: { project: "alpha", seq: 1, lseq: 1, members: [alphaLead], ai: {}, live: {}, machines: {}, offline: false, status: "online", identity: "alpha" },
  } as typeof teamServiceMock.snapshots;
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === "agent_sessions") return { sessions: [] } as never;
    if (command === "collaboration_worktree") return "/work/moved" as never;
    return [] as never;
  });
  saveWorkspace({
    tabs: [
      { id: "start", activePane: 0, panes: [{ id: "start-pane", server }] },
      { id: "lead-tab", activePane: 0, panes: [{ id: "lead-pane", server, tmux: alphaLead.tmux }] },
    ],
    activeTabId: "start",
    groups: [],
    cwds: {},
  });
  const view = render(<App />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "冒险团" }));
  fireEvent.click(screen.getByRole("button", { name: "打开 alpha 的 Lead 会话和团队" }));
  const alphaCard = screen.getByRole("region", { name: "alpha" });
  await waitFor(() => expect(within(alphaCard).getByRole("alert").textContent).toContain("成员工作区已变化，请更新成员位置。"));
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(document.querySelector(".app > [role=alert]")).toBeNull();
  expect(screen.getByRole("complementary", { name: "冒险团" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "关闭团队" })).toBeNull();
  expect(screen.queryByLabelText("团队项目")).toBeNull();
  expect(loadWorkspace(servers).activeTabId).toBe("start");
  view.unmount();
});

it("Adventure arrow button still opens only the Lead terminal without opening the team view", async () => {
  localStorage.clear();
  terminalMock.connected = true;
  const servers = await loadServers(), server = servers[0];
  const alphaLead = {
    project: "alpha", email: "alpha-lead@example.invalid", role: "Lead",
    host: server.host, port: server.port, username: server.username, workdir: "/work/alpha",
    tmux: { id: "$74", created: 74, name: "alpha-lead" },
  };
  teamServiceMock.url = "https://team.example.invalid/api/v1";
  teamServiceMock.projects = ["alpha"];
  teamServiceMock.snapshots = {
    alpha: { project: "alpha", seq: 1, lseq: 1, members: [alphaLead], ai: {}, live: {}, machines: {}, offline: false, status: "online", identity: "alpha" },
  } as typeof teamServiceMock.snapshots;
  vi.mocked(invoke).mockImplementation(async command => command === "agent_sessions" ? { sessions: [] } as never : [] as never);
  saveWorkspace({
    tabs: [{ id: "start", activePane: 0, panes: [{ id: "start-pane", server }] }],
    activeTabId: "start",
    groups: [],
    cwds: {},
  });
  const view = render(<App />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "冒险团" }));
  fireEvent.click(screen.getByRole("button", { name: "打开 Lead · alpha · alpha-lead" }));
  await waitFor(() => {
    const workspace = loadWorkspace(servers);
    expect(workspace.tabs).toHaveLength(2);
    const active = workspace.tabs.find(tab => tab.id === workspace.activeTabId)!;
    expect(active.id).not.toBe("start");
  });
  expect(screen.queryByRole("button", { name: "关闭团队" })).toBeNull();
  view.unmount();
});

it("keeps the server list as a rail panel and moves it to the other rail by drag", async () => {
  localStorage.clear();
  const view = render(<App />);
  await act(async () => {});
  const leftRail = view.container.querySelector(".icon-rail-left")!;
  const connections = leftRail.querySelector('[data-panel-icon="connections"]') as HTMLElement;
  expect(connections.getAttribute("aria-label")).toBe("服务器与连接");
  expect(view.container.querySelector(".connections-dock-left .sidebar")).toBeTruthy();
  // 再点一次收起，再点展开
  fireEvent.click(connections);
  expect(view.container.querySelector(".connections-dock")).toBeNull();
  fireEvent.click(leftRail.querySelector('[data-panel-icon="connections"]')!);
  expect(view.container.querySelector(".connections-dock-left .sidebar")).toBeTruthy();
  // 拖到右栏：图标换边、服务器面板跟着换边，并写进设置
  const transfer = {effectAllowed: "", dropEffect: "", data: {} as Record<string, string>,
    setData(key: string, value: string) { this.data[key] = value; }, getData(key: string) { return this.data[key] ?? ""; }};
  fireEvent.dragStart(connections, {dataTransfer: transfer});
  fireEvent.dragOver(view.container.querySelector(".icon-rail-right")!, {dataTransfer: transfer});
  fireEvent.drop(view.container.querySelector(".icon-rail-right")!, {dataTransfer: transfer});
  fireEvent.dragEnd(connections, {dataTransfer: transfer});
  await act(async () => {});
  expect(view.container.querySelector('.icon-rail-right [data-panel-icon="connections"]')).toBeTruthy();
  expect(view.container.querySelectorAll(".connections-dock-right .sidebar")).toHaveLength(1);
  expect(view.container.querySelectorAll(".sidebar")).toHaveLength(1);
  expect(view.container.querySelector(".connections-dock-left")).toBeNull();
  const saved = vi.mocked(saveSettings).mock.calls.at(-1)?.[0];
  expect(saved?.panelLayout?.connections?.side).toBe("right");
  view.unmount();
});

it.each(["left", "right"])("shares one connection-panel visibility state on the %s side", async side => {
  const view = render(<App/>);
  await act(async () => {});
  if (side === "right") {
    const source = view.container.querySelector('[data-panel-icon="connections"]')!;
    const transfer = {effectAllowed: "", dropEffect: "", value: "",
      setData(_key: string, value: string) { this.value = value; }, getData() { return this.value; }};
    fireEvent.dragStart(source, {dataTransfer: transfer});
    fireEvent.drop(view.container.querySelector(".icon-rail-right")!, {dataTransfer: transfer});
    fireEvent.dragEnd(source, {dataTransfer: transfer});
  }
  const rail = view.container.querySelector('[data-panel-icon="connections"]') as HTMLButtonElement;
  expect(rail.closest(`.icon-rail-${side}`)).toBeTruthy();
  expect(view.container.querySelector(".sidebar-collapsed")).toBeNull();
  expect(rail.title).toBe(rail.getAttribute("aria-label"));
  fireEvent.click(view.container.querySelector('.sidebar-hide-toggle')!);
  expect(view.container.querySelector(".sidebar")).toBeNull();
  expect(view.container.querySelectorAll('[data-panel-icon="connections"]')).toHaveLength(1);
  expect(rail.getAttribute("aria-pressed")).toBe("false");
  expect(JSON.parse(localStorage.getItem("dssh.side-views.v1")!)[side]).toBeNull();
  fireEvent.click(rail);
  expect(view.container.querySelectorAll(".sidebar")).toHaveLength(1);
  expect(rail.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(rail);
  expect(view.container.querySelector(".sidebar")).toBeNull();
  view.unmount();
});
