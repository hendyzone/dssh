import { useEffect } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../src/App";
import { isAppShortcut } from "../src/lib/keyboard";
import { defaultLayout } from "../src/lib/sidePanelLayout";
import {
  closeSide,
  defaultSideViews,
  isPinnableView,
  openSideView,
  pruneClosedPinnedViews,
  reconcileSideViews,
  resolvePinnedPane,
  SIDE_VIEWS_KEY,
  toggleSide,
  toggleSideView,
} from "../src/lib/sideViews";

const teamServiceMock = vi.hoisted(() => ({
  url: "http://team.test:8093",
  projects: ["demo"] as string[],
  status: { state: "online" as const, token_configured: true },
  snapshots: {
    demo: {
      status: "online" as const,
      offline: false,
      members: [
        {
          id: "lead-1",
          project: "demo",
          role: "lead",
          email: "lead@example.com",
          host: "example.com",
          port: 22,
          username: "root",
          workdir: "/srv/demo",
          tmux: { id: "$7", created: 1700, name: "demo-lead" },
        },
      ],
      live: {},
      machines: {},
    },
  },
}));

const monitorBarMock = vi.hoisted(() => ({
  onOpenMember: null as null | ((member: { project: string; key: string }) => void),
}));

vi.mock("../src/lib/teamService", () => ({ useTeamService: () => teamServiceMock }));
vi.mock("../src/lib/useOfficeMail", () => ({ useOfficeMail: () => undefined }));
vi.mock("../src/lib/useTeamOffice", () => ({
  useTeamOffice: () => ({
    version: 1,
    themeId: "tokyo-night",
    animationEnabled: false,
    mailAvailability: "unavailable",
    projects: [],
  }),
}));
vi.mock("../src/lib/officeWindowSync", () => ({
  useOfficePresence: () => false,
  useMainWindowVisibility: () => true,
  useOfficePublisher: () => {},
  openOfficeWindow: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {}, close: vi.fn() }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../src/store", () => ({
  loadServers: async () => [
    {
      id: "server-1",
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
  }),
  saveSettings: vi.fn(),
  upsertServer: vi.fn(),
  deleteServer: vi.fn(),
}));
vi.mock("../src/components/TerminalView", () => ({
  default: ({
    session,
    onBackendReady,
  }: {
    session: { id: string };
    onBackendReady: (id: string, backend: string) => void;
  }) => {
    useEffect(() => {
      onBackendReady(session.id, `ssh-${session.id}`);
    }, [session.id, onBackendReady]);
    return (
      <div className="terminal-view" data-testid={`terminal-${session.id}`}>
        <textarea aria-label="Terminal input" />
      </div>
    );
  },
}));
vi.mock("../src/components/MonitorBar", () => ({
  default: ({ center }: { center?: React.ReactNode }) => (
    <div className="monitor-bar-stub">{center}</div>
  ),
}));
vi.mock("../src/components/PaneMemberStatus", () => ({
  default: ({ onOpenMember }: { onOpenMember: (member: { project: string; key: string }) => void }) => {
    monitorBarMock.onOpenMember = onOpenMember;
    return (
      <button type="button" onClick={() => onOpenMember({ project: "demo", key: "lead-1" })}>
        状态条成员
      </button>
    );
  },
}));

beforeEach(() => {
  localStorage.clear();
  monitorBarMock.onOpenMember = null;
});

afterEach(() => {
  cleanup();
});

it("pure sideViews helpers enforce one view per side, toggle, replace, close and reconcile", () => {
  const layout = defaultLayout();
  let state = defaultSideViews(layout);
  expect(state).toEqual({
    left: "connections",
    right: null,
    lastLeft: "connections",
    lastRight: null,
  });

  // Open sftp on right, then replace with tmux on right
  state = toggleSideView(state, layout, "sftp");
  expect(state.right).toBe("sftp");
  expect(state.lastRight).toBe("sftp");
  state = toggleSideView(state, layout, "tmux");
  expect(state.right).toBe("tmux");
  expect(state.lastRight).toBe("tmux");

  // Clicking active view collapses that side while remembering lastRight
  state = toggleSideView(state, layout, "tmux");
  expect(state.right).toBeNull();
  expect(state.lastRight).toBe("tmux");

  // toggleSide restores lastRight
  state = toggleSide(state, layout, "right");
  expect(state.right).toBe("tmux");

  // closeSide collapses left and toggleSide restores connections
  state = closeSide(state, "left");
  expect(state.left).toBeNull();
  state = toggleSide(state, layout, "left");
  expect(state.left).toBe("connections");

  // Hiding an open view immediately closes that side on reconcile
  const hiddenTmux = { ...layout, tmux: { ...layout.tmux, hidden: true } };
  state = reconcileSideViews(state, hiddenTmux);
  expect(state.right).toBeNull();

  // openSideView opens on the view's side even if already closed
  state = openSideView(state, layout, "tasks");
  expect(state.right).toBe("tasks");
});

it("recognizes Ctrl+B and Ctrl+Alt+B as app shortcuts", () => {
  expect(isAppShortcut(new KeyboardEvent("keydown", { key: "b", ctrlKey: true }))).toBe(true);
  expect(isAppShortcut(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, altKey: true }))).toBe(true);
  expect(isAppShortcut(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, shiftKey: true }))).toBe(false);
});

it("toggles, replaces, highlights at most one per side, and persists across App remount", async () => {
  const view = render(<App />);
  await act(async () => {});

  const leftRail = view.container.querySelector(".icon-rail-left")!;
  const rightRail = view.container.querySelector(".icon-rail-right")!;

  // Initially left has connections active, right has none active
  expect(leftRail.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1);
  expect(rightRail.querySelectorAll('[aria-pressed="true"]')).toHaveLength(0);

  // Open tasks on right -> right has 1 active, left still has connections active
  const tasksBtn = rightRail.querySelector('[data-panel-icon="tasks"]') as HTMLButtonElement;
  expect(tasksBtn.title).toBe(tasksBtn.getAttribute("aria-label"));
  fireEvent.click(tasksBtn);
  expect(rightRail.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1);
  expect(tasksBtn.getAttribute("aria-pressed")).toBe("true");
  expect(view.container.querySelector('[aria-label="tasks 停靠面板"]')).toBeTruthy();

  // Click forward on right -> replaces tasks on right, still only 1 active on right
  const forwardBtn = rightRail.querySelector('[data-panel-icon="forward"]') as HTMLButtonElement;
  fireEvent.click(forwardBtn);
  expect(rightRail.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1);
  expect(forwardBtn.getAttribute("aria-pressed")).toBe("true");
  expect(tasksBtn.getAttribute("aria-pressed")).toBe("false");
  expect(view.container.querySelector('[aria-label="forward 停靠面板"]')).toBeTruthy();
  expect(view.container.querySelector('[aria-label="tasks 停靠面板"]')).toBeNull();

  // Click active forward again -> collapses right side, 0 active on right
  fireEvent.click(forwardBtn);
  expect(rightRail.querySelectorAll('[aria-pressed="true"]')).toHaveLength(0);
  expect(view.container.querySelector('[aria-label="forward 停靠面板"]')).toBeNull();

  // Open tasks again and collapse left connections; then remount App to verify persistence
  fireEvent.click(tasksBtn);
  fireEvent.click(leftRail.querySelector('[data-panel-icon="connections"]')!);
  expect(JSON.parse(localStorage.getItem(SIDE_VIEWS_KEY)!)).toEqual({
    left: null,
    right: "tasks",
    lastLeft: "connections",
    lastRight: "tasks",
  });

  view.unmount();
  const remounted = render(<App />);
  await act(async () => {});
  expect(remounted.container.querySelector(".sidebar")).toBeNull();
  expect(remounted.container.querySelector('[aria-label="tasks 停靠面板"]')).toBeTruthy();
  expect(
    remounted.container.querySelector('.icon-rail-right [data-panel-icon="tasks"]')?.getAttribute("aria-pressed"),
  ).toBe("true");
  remounted.unmount();
});

it("keeps open side views unchanged when switching tabs and closing down to zero tabs", async () => {
  const view = render(<App />);
  await act(async () => {});

  // Open two tabs by double-clicking the server twice in sidebar
  const serverBtn = screen.getByText("测试服务器");
  fireEvent.doubleClick(serverBtn);
  fireEvent.doubleClick(serverBtn);
  await act(async () => {});
  expect(view.container.querySelectorAll(".session-body")).toHaveLength(2);

  // Open tasks on right side
  fireEvent.click(view.container.querySelector('.icon-rail-right [data-panel-icon="tasks"]')!);
  expect(view.container.querySelector('[aria-label="tasks 停靠面板"]')).toBeTruthy();

  // Switch between tabs -> tasks stays open
  const tabs = view.container.querySelectorAll(".tab");
  fireEvent.click(tabs[0]);
  expect(view.container.querySelector('[aria-label="tasks 停靠面板"]')).toBeTruthy();
  fireEvent.click(tabs[1]);
  expect(view.container.querySelector('[aria-label="tasks 停靠面板"]')).toBeTruthy();

  // Close all tabs down to zero -> tasks still stays open!
  for (const closeBtn of [...view.container.querySelectorAll(".tab-close")]) {
    fireEvent.click(closeBtn);
  }
  await act(async () => {});
  expect(view.container.querySelectorAll(".session-body")).toHaveLength(0);
  expect(view.container.querySelector('[aria-label="tasks 停靠面板"]')).toBeTruthy();
  view.unmount();
});

it("shows empty state for SFTP at zero tabs and allows Adventure to open a new session tab without auto-opening tmux", async () => {
  const view = render(<App />);
  await act(async () => {});

  // Zero tabs: open SFTP -> shows empty state with prompt and open-connection button
  fireEvent.click(view.container.querySelector('.icon-rail-right [data-panel-icon="sftp"]')!);
  expect(screen.getByText("先打开一个连接")).toBeTruthy();
  const openBtn = screen.getByRole("button", { name: "打开连接" });
  expect(openBtn).toBeTruthy();

  // Zero tabs: open Adventure -> Lead card is usable and clicking jump opens a new tab with tmux
  fireEvent.click(view.container.querySelector('.icon-rail-right [data-panel-icon="adventure"]')!);
  expect(view.container.querySelector('[aria-label="adventure 停靠面板"]')).toBeTruthy();
  const jumpBtn = await screen.findByRole("button", { name: "打开 Lead · demo · demo-lead" });
  fireEvent.click(jumpBtn);
  await act(async () => {});

  // New session tab opened, and connecting with tmux does NOT auto-open tmux panel (adventure stays open)
  expect(view.container.querySelectorAll(".session-body")).toHaveLength(1);
  expect(view.container.querySelector('[aria-label="adventure 停靠面板"]')).toBeTruthy();
  expect(view.container.querySelector('[aria-label="tmux 停靠面板"]')).toBeNull();
  view.unmount();
});

it("handles Ctrl+B and Ctrl+Alt+B shortcuts including restoring last view or first visible view", async () => {
  const view = render(<App />);
  await act(async () => {});

  // Initially left = connections, right = null (lastRight = null)
  // Ctrl+B collapses left
  fireEvent.keyDown(window, { key: "b", ctrlKey: true });
  expect(view.container.querySelector(".sidebar")).toBeNull();

  // Ctrl+B again restores lastLeft (connections)
  fireEvent.keyDown(window, { key: "b", ctrlKey: true });
  expect(view.container.querySelector(".sidebar")).toBeTruthy();

  // Ctrl+Alt+B when right has no lastRight opens first visible panel on right (sftp)
  fireEvent.keyDown(window, { key: "b", ctrlKey: true, altKey: true });
  expect(view.container.querySelector('[aria-label="sftp 停靠面板"]')).toBeTruthy();

  // Switch right to forward, then Ctrl+Alt+B collapses, then Ctrl+Alt+B restores forward
  fireEvent.click(view.container.querySelector('.icon-rail-right [data-panel-icon="forward"]')!);
  expect(view.container.querySelector('[aria-label="forward 停靠面板"]')).toBeTruthy();
  fireEvent.keyDown(window, { key: "b", ctrlKey: true, altKey: true });
  expect(view.container.querySelector('[aria-label="forward 停靠面板"]')).toBeNull();
  fireEvent.keyDown(window, { key: "b", ctrlKey: true, altKey: true });
  expect(view.container.querySelector('[aria-label="forward 停靠面板"]')).toBeTruthy();
  view.unmount();
});

it("closes an open view immediately when hidden in settings and forbids hiding connections", async () => {
  const view = render(<App />);
  await act(async () => {});

  // Open sftp on right
  fireEvent.click(view.container.querySelector('.icon-rail-right [data-panel-icon="sftp"]')!);
  expect(view.container.querySelector('[aria-label="sftp 停靠面板"]')).toBeTruthy();

  // Open settings -> side tab
  fireEvent.click(screen.getByTitle("设置"));
  const sideTab = screen.getByRole("tab", { name: "侧栏" });
  fireEvent.mouseDown(sideTab);
  fireEvent.click(sideTab);
  await act(async () => {});

  // connections checkbox is disabled with reason hint
  const connectionsRow = document.querySelector('[data-panel-row="connections"]')!;
  const connectionsBox = within(connectionsRow as HTMLElement).getByRole("checkbox") as HTMLInputElement;
  expect(connectionsBox.disabled).toBe(true);
  expect(within(connectionsRow as HTMLElement).getByText("连接入口不可隐藏")).toBeTruthy();

  // Hide sftp -> immediately closes sftp panel
  const sftpRow = document.querySelector('[data-panel-row="sftp"]')!;
  fireEvent.click(within(sftpRow as HTMLElement).getByRole("checkbox"));
  expect(view.container.querySelector('[aria-label="sftp 停靠面板"]')).toBeNull();
  expect(view.container.querySelector('.icon-rail-right [data-panel-icon="sftp"]')).toBeNull();
  view.unmount();
});

it("keeps auto-open team when clicking a status bar member", async () => {
  const view = render(<App />);
  await act(async () => {});

  // Open a tab
  fireEvent.doubleClick(screen.getByText("测试服务器"));
  await act(async () => {});
  expect(view.container.querySelector('[aria-label="team 停靠面板"]')).toBeNull();

  // Click status bar member -> opens team on its assigned side
  fireEvent.click(screen.getByRole("button", { name: "状态条成员" }));
  expect(view.container.querySelector('[aria-label="team 停靠面板"]')).toBeTruthy();
  view.unmount();
});

it("keeps a single settings button reachable in the left rail when left is collapsed or showing a non-connections view", async () => {
  const view = render(<App />);
  await act(async () => {});

  // Exactly one settings button exists (in left rail footer, not duplicated in Sidebar)
  const leftRail = view.container.querySelector(".icon-rail-left")!;
  expect(screen.getAllByTitle("设置")).toHaveLength(1);
  expect(within(leftRail as HTMLElement).getByRole("button", { name: "设置" })).toBeTruthy();

  // Case 1: Left side collapsed -> settings button still visible and opens modal
  fireEvent.keyDown(window, { key: "b", ctrlKey: true });
  expect(view.container.querySelector(".sidebar")).toBeNull();
  fireEvent.click(within(leftRail as HTMLElement).getByRole("button", { name: "设置" }));
  expect(screen.getByRole("dialog", { name: "设置" })).toBeTruthy();

  // Move sftp to left side inside settings, close settings, and open sftp on left (replacing connections)
  const sideTab = screen.getByRole("tab", { name: "侧栏" });
  fireEvent.mouseDown(sideTab);
  fireEvent.click(sideTab);
  await act(async () => {});
  const sftpRow = document.querySelector('[data-panel-row="sftp"]')!;
  fireEvent.click(within(sftpRow as HTMLElement).getByRole("button", { name: "左侧" }));
  fireEvent.keyDown(screen.getByRole("dialog", { name: "设置" }), { key: "Escape" });
  await act(async () => {});

  // Case 2: Left side showing non-connections view (sftp) -> settings button still reachable
  fireEvent.click(leftRail.querySelector('[data-panel-icon="sftp"]')!);
  expect(view.container.querySelector(".sidebar")).toBeNull();
  expect(view.container.querySelector('[aria-label="sftp 停靠面板"]')).toBeTruthy();
  const settingsBtn = within(leftRail as HTMLElement).getByRole("button", { name: "设置" });
  expect(settingsBtn.title).toBe("设置");
  fireEvent.click(settingsBtn);
  expect(screen.getByRole("dialog", { name: "设置" })).toBeTruthy();
  view.unmount();
});

function fakeResizeObserver() {
  const observers: { trigger: () => void; active: boolean }[] = [];
  const Original = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    private entry: { trigger: () => void; active: boolean };
    constructor(callback: ResizeObserverCallback) {
      this.entry = {
        trigger: () => callback([], this as unknown as ResizeObserver),
        active: true,
      };
      observers.push(this.entry);
    }
    observe() {}
    unobserve() {}
    disconnect() {
      this.entry.active = false;
    }
  } as unknown as typeof ResizeObserver;
  return {
    trigger: () =>
      act(() =>
        observers.filter((entry) => entry.active).forEach((entry) => entry.trigger()),
      ),
    restore: () => {
      globalThis.ResizeObserver = Original;
    },
  };
}

function mockShellWidth(shell: HTMLElement, width: number) {
  vi.spyOn(shell, "getBoundingClientRect").mockReturnValue({
    width, height: 700, top: 0, left: 0, right: width, bottom: 700, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect);
}

it("makes only the right panel a drawer at 1000px with both sides open and keeps the left docked", async () => {
  const observer = fakeResizeObserver();
  try {
    const view = render(<App />);
    await act(async () => {});
    fireEvent.doubleClick(screen.getByText("测试服务器"));
    await act(async () => {});
    fireEvent.click(view.container.querySelector('.icon-rail-right [data-panel-icon="tasks"]')!);
    const shell = view.container.querySelector(".workspace-shell") as HTMLElement;
    mockShellWidth(shell, 1000);
    observer.trigger();

    const leftDock = () => view.container.querySelector(".connections-dock") as HTMLElement;
    const rightDock = () => view.container.querySelector('[aria-label="tasks 停靠面板"]') as HTMLElement;
    // main = 1000 - 264 - 390 = 346 < 640 -> right drawer; without right, 1000 - 264 = 736 -> left docked.
    expect(shell.getAttribute("data-layout")).toBe("drawer");
    expect(rightDock().getAttribute("data-drawer")).toBe("true");
    expect(rightDock().className).toContain("panel-dock-drawer");
    expect(leftDock().getAttribute("data-drawer")).toBe("false");
    expect(leftDock().className).not.toContain("is-drawer");

    // A second measurement at the same width is stable (no threshold oscillation).
    observer.trigger();
    expect(rightDock().getAttribute("data-drawer")).toBe("true");
    expect(leftDock().getAttribute("data-drawer")).toBe("false");

    // Outside click in the terminal area dismisses only the drawer side; the docked left stays open.
    fireEvent.click(view.container.querySelector(".session-content")!);
    expect(view.container.querySelector('[aria-label="tasks 停靠面板"]')).toBeNull();
    expect(view.container.querySelector(".connections-dock")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(SIDE_VIEWS_KEY)!)).toMatchObject({ left: "connections", right: null });

    // Escape behaves the same way: only the drawer side collapses.
    fireEvent.click(view.container.querySelector('.icon-rail-right [data-panel-icon="tasks"]')!);
    expect(view.container.querySelector('[aria-label="tasks 停靠面板"]')).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(view.container.querySelector('[aria-label="tasks 停靠面板"]')).toBeNull();
    expect(view.container.querySelector(".connections-dock")).toBeTruthy();
    view.unmount();
  } finally {
    observer.restore();
  }
});

it("makes both sides drawers at 700px with both open and restores docking when widened", async () => {
  const observer = fakeResizeObserver();
  try {
    const view = render(<App />);
    await act(async () => {});
    fireEvent.click(view.container.querySelector('.icon-rail-right [data-panel-icon="tasks"]')!);
    const shell = view.container.querySelector(".workspace-shell") as HTMLElement;
    const leftDock = () => view.container.querySelector(".connections-dock") as HTMLElement;
    const rightDock = () => view.container.querySelector('[aria-label="tasks 停靠面板"]') as HTMLElement;

    mockShellWidth(shell, 700);
    observer.trigger();
    // main = 700 - 264 - 390 = 46 < 640 -> right drawer; without right, 700 - 264 = 436 < 640 -> left drawer too.
    expect(leftDock().getAttribute("data-drawer")).toBe("true");
    expect(leftDock().className).toContain("is-drawer");
    expect(rightDock().getAttribute("data-drawer")).toBe("true");
    observer.trigger();
    expect(leftDock().getAttribute("data-drawer")).toBe("true");
    expect(rightDock().getAttribute("data-drawer")).toBe("true");

    mockShellWidth(shell, 1000);
    observer.trigger();
    expect(leftDock().getAttribute("data-drawer")).toBe("false");
    expect(rightDock().getAttribute("data-drawer")).toBe("true");

    mockShellWidth(shell, 1300);
    observer.trigger();
    // main = 1300 - 264 - 390 = 646 >= 640 -> both restore to side-by-side docking.
    expect(leftDock().getAttribute("data-drawer")).toBe("false");
    expect(rightDock().getAttribute("data-drawer")).toBe("false");
    expect(shell.getAttribute("data-layout")).toBe("docked");
    view.unmount();
  } finally {
    observer.restore();
  }
});

it("does not use a drawer when only the right side is open at 900px with a 260px panel", async () => {
  localStorage.setItem("dssh.panel-width.tasks", "260");
  const observer = fakeResizeObserver();
  try {
    const view = render(<App />);
    await act(async () => {});
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    expect(view.container.querySelector(".connections-dock")).toBeNull();
    fireEvent.click(view.container.querySelector('.icon-rail-right [data-panel-icon="tasks"]')!);
    const shell = view.container.querySelector(".workspace-shell") as HTMLElement;
    const rightDock = () => view.container.querySelector('[aria-label="tasks 停靠面板"]') as HTMLElement;

    mockShellWidth(shell, 900);
    observer.trigger();
    // main = 900 - 260 = 640 -> not below threshold, stays docked.
    expect(rightDock().getAttribute("data-drawer")).toBe("false");
    expect(shell.getAttribute("data-layout")).toBe("docked");
    observer.trigger();
    expect(rightDock().getAttribute("data-drawer")).toBe("false");

    mockShellWidth(shell, 899);
    observer.trigger();
    // main = 899 - 260 = 639 < 640 -> drawer.
    expect(rightDock().getAttribute("data-drawer")).toBe("true");
    view.unmount();
  } finally {
    observer.restore();
  }
});

it("creates no drawers when both sides are closed at 500px", async () => {
  const observer = fakeResizeObserver();
  try {
    const view = render(<App />);
    await act(async () => {});
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    const shell = view.container.querySelector(".workspace-shell") as HTMLElement;
    mockShellWidth(shell, 500);
    observer.trigger();
    expect(view.container.querySelector(".connections-dock")).toBeNull();
    expect(view.container.querySelector(".panel-dock")).toBeNull();
    expect(shell.getAttribute("data-layout")).toBe("docked");
    view.unmount();
  } finally {
    observer.restore();
  }
});

it("resolves pinned side views per view and prunes closed sessions", () => {
  expect(isPinnableView("sftp")).toBe(true);
  expect(isPinnableView("tmux")).toBe(true);
  expect(isPinnableView("team")).toBe(true);
  expect(isPinnableView("collaboration")).toBe(true);
  expect(isPinnableView("connections")).toBe(false);
  expect(isPinnableView("quota")).toBe(false);

  const live = new Set(["pane-1", "pane-2"]);
  const pinned = { sftp: "pane-1" };
  expect(resolvePinnedPane("sftp", pinned, live, "pane-2")).toEqual({
    paneId: "pane-1",
    isPinned: true,
  });
  expect(resolvePinnedPane("tmux", pinned, live, "pane-2")).toEqual({
    paneId: "pane-2",
    isPinned: false,
  });

  const pruned = pruneClosedPinnedViews({ sftp: "pane-1", team: "pane-2" }, new Set(["pane-2"]));
  expect(pruned.closedViews).toEqual(["sftp"]);
  expect(pruned.next).toEqual({ team: "pane-2" });
  expect(resolvePinnedPane("sftp", pruned.next, new Set(["pane-2"]), "pane-2")).toEqual({
    paneId: "pane-2",
    isPinned: false,
  });
});
