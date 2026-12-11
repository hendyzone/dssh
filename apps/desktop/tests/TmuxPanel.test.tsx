import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import TmuxPanel from "../src/components/TmuxPanel";
const mocks = vi.hoisted(() => ({ invoke: vi.fn(), confirm: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: mocks.confirm }));
const snapshot = {
  installed: true,
  version: "tmux 3.4",
  sessions: [{ id: "$0", name: "work", created: 123, windows: 1, attached: 1 }],
  panes: [
    {
      sessionId: "$0",
      windowId: "@0",
      windowIndex: 0,
      windowName: "editor",
      windowActive: true,
      id: "%0",
      index: 0,
      active: true,
      command: "vim",
      path: "/home/user",
      zoomed: false,
    },
  ],
};
beforeEach(() => {
  mocks.invoke.mockImplementation(async (command) =>
    command === "tmux_snapshot" ? snapshot : undefined,
  );
  mocks.confirm.mockResolvedValue(true);
});

test("background polling keeps the refresh button stable while manual refresh shows progress", async () => {
  vi.useFakeTimers();
  try {
    const view = render(
      <TmuxPanel sessionId="ssh" onAttach={() => {}} onClose={() => {}} />,
    );
    await act(async () => {});
    let resolveRead!: (value: typeof snapshot) => void;
    mocks.invoke.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRead = resolve;
        }),
    );
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    const button = screen.getByRole("button", {
      name: "刷新",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(screen.queryByText("读取中…")).toBeNull();
    await act(async () => resolveRead(snapshot));
    expect(button.textContent).toBe("刷新");
    fireEvent.click(button);
    expect(screen.getByRole("button", { name: "读取中…" })).toBeTruthy();
    await act(async () => resolveRead(snapshot));
    expect(button.textContent).toBe("刷新");
    view.unmount();
  } finally {
    vi.useRealTimers();
  }
});
test("exposes the reuse preference and an explicit new-tab override", async () => {
  const onAttach = vi.fn();
  const onReuseTabsChange = vi.fn();
  render(<TmuxPanel sessionId="ssh" onAttach={onAttach} onClose={() => {}} onReuseTabsChange={onReuseTabsChange} />);
  await screen.findByText("work");
  const toggle = screen.getByRole("checkbox", { name: "复用已打开的 tmux 标签页" }) as HTMLInputElement;
  expect(toggle.checked).toBe(true);
  fireEvent.click(toggle);
  expect(onReuseTabsChange).toHaveBeenCalledWith(false);
  fireEvent.doubleClick(screen.getByText("work"));
  expect(onAttach).toHaveBeenLastCalledWith(snapshot.sessions[0]);
  fireEvent.contextMenu(screen.getByText("work"));
  fireEvent.click(screen.getByRole("menuitem", { name: "在新标签页中打开" }));
  expect(onAttach).toHaveBeenLastCalledWith(snapshot.sessions[0], true);
});

test("duplicates a session from its context menu without opening a tab", async () => {
  const onAttach = vi.fn();
  render(<TmuxPanel sessionId="ssh" onAttach={onAttach} onClose={() => {}} />);
  fireEvent.contextMenu(await screen.findByText("work"));
  fireEvent.click(screen.getByRole("menuitem", { name: "复制会话" }));
  await waitFor(() =>
    expect(mocks.invoke).toHaveBeenCalledWith("tmux_action", {
      sessionId: "ssh",
      request: {
        action: "duplicate-session",
        name: "work",
        target: null,
        session: { id: "$0", created: 123 },
      },
    }),
  );
  expect(onAttach).not.toHaveBeenCalled();
});

test("discovers sessions and attaches by remote identity", async () => {
  const onAttach = vi.fn();
  render(<TmuxPanel sessionId="ssh" onAttach={onAttach} onClose={() => {}} />);
  await screen.findByText("work");
  fireEvent.doubleClick(screen.getByText("work"));
  expect(onAttach).toHaveBeenCalledWith(snapshot.sessions[0]);
  const toggle = screen.getByRole("button", { name: "窗口与窗格 展开" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("0: vim ●")).toBeNull();
  fireEvent.click(toggle);
  expect(screen.getByText("0: vim ●")).toBeTruthy();
  fireEvent.click(toggle);
  expect(screen.queryByText("0: vim ●")).toBeNull();
  onAttach.mockClear();
  fireEvent.doubleClick(screen.getByText("work"));
  expect(onAttach).toHaveBeenCalledWith(snapshot.sessions[0]);
});
test("creates named sessions and scopes pane actions without typing in SSH", async () => {
  render(<TmuxPanel sessionId="ssh" onAttach={() => {}} onClose={() => {}} />);
  await screen.findByText("work");
  fireEvent.click(screen.getByRole("button", { name: "新建会话" }));
  fireEvent.change(screen.getByLabelText("tmux 名称"), {
    target: { value: "background" },
  });
  fireEvent.click(screen.getByRole("button", { name: "确定" }));
  await waitFor(() =>
    expect(mocks.invoke).toHaveBeenCalledWith(
      "tmux_action",
      expect.objectContaining({
        request: expect.objectContaining({
          action: "create-session",
          name: "background",
        }),
      }),
    ),
  );
  await waitFor(() => expect(screen.queryByLabelText("tmux 名称")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "窗口与窗格 展开" }));
  fireEvent.click(screen.getByRole("button", { name: "左右分屏" }));
  await waitFor(() =>
    expect(mocks.invoke).toHaveBeenCalledWith("tmux_action", {
      sessionId: "ssh",
      request: {
        action: "split-horizontal",
        name: null,
        target: "%0",
        session: { id: "$0", created: 123 },
      },
    }),
  );
  expect(mocks.invoke.mock.calls.some((c) => c[0] === "ssh_write")).toBe(false);
});
test("canceling session termination never issues a destructive command", async () => {
  mocks.confirm.mockResolvedValue(false);
  render(<TmuxPanel sessionId="ssh" onAttach={() => {}} onClose={() => {}} />);
  await screen.findByText("work");
  fireEvent.contextMenu(screen.getByText("work"));
  fireEvent.click(screen.getByRole("menuitem", { name: "结束会话" }));
  await act(async () => {});
  expect(mocks.confirm).toHaveBeenCalled();
  expect(mocks.invoke.mock.calls.some((c) => c[0] === "tmux_action")).toBe(
    false,
  );
});

// 该用例连续开关两次 Radix 菜单表单，jsdom 下偶发超过默认 60s（与产品行为无关）；按 T53 口径只在本用例放宽超时。
test("remote aliases are visible on another SSH connection and can be cleared", async () => {
  let current = { ...snapshot, sessions: [{ ...snapshot.sessions[0], alias: "" }] };
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command === "tmux_snapshot") return current;
    if (command === "tmux_action") {
      current = { ...current, sessions: [{ ...current.sessions[0], alias: args.request.name }] };
    }
  });
  const view = render(<TmuxPanel sessionId="ssh-a" onAttach={() => {}} onClose={() => {}} />);
  fireEvent.contextMenu(await screen.findByText("work"));
  fireEvent.click(screen.getByRole("menuitem", { name: "设置别名" }));
  fireEvent.change(screen.getByLabelText("tmux 别名"), { target: { value: "开发任务" } });
  fireEvent.click(screen.getByRole("button", { name: "确定" }));
  await screen.findByText("开发任务");
  expect(mocks.invoke).toHaveBeenCalledWith("tmux_action", {
    sessionId: "ssh-a",
    request: { action: "set-alias", target: null, name: "开发任务", session: { id: "$0", created: 123 } },
  });
  view.unmount();
  render(<TmuxPanel sessionId="ssh-b" onAttach={() => {}} onClose={() => {}} />);
  await screen.findByText("开发任务");
  expect(screen.getByText("原名：work")).toBeTruthy();
  fireEvent.contextMenu(screen.getByText("开发任务"));
  fireEvent.click(screen.getByRole("menuitem", { name: "设置别名" }));
  fireEvent.change(screen.getByLabelText("tmux 别名"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "确定" }));
  await screen.findByText("work");
  expect(screen.queryByText("开发任务")).toBeNull();
}, 180000);

test("groups share remote membership, collapse, and allow returning to ungrouped", async () => {
  let current = { ...snapshot, sessions: [
    { ...snapshot.sessions[0], group: "项目甲" },
    { ...snapshot.sessions[0], id: "$1", name: "other", created: 456, group: "" },
  ] };
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command === "tmux_snapshot") return current;
    if (command === "tmux_action") current = { ...current, sessions: current.sessions.map((s) =>
      s.id === args.request.session.id ? { ...s, group: args.request.name } : s,
    ) };
  });
  const view = render(<TmuxPanel sessionId="ssh-a" onAttach={() => {}} onClose={() => {}} />);
  await screen.findByText("work");
  fireEvent.click(screen.getByRole("button", { name: "项目甲 1" }));
  expect(screen.queryByText("work")).toBeNull();
  fireEvent.contextMenu(screen.getByText("other"));
  fireEvent.click(screen.getByRole("menuitem", { name: "设置分组" }));
  const input = screen.getByLabelText("tmux 分组");
  expect(document.querySelector('datalist option')?.getAttribute("value")).toBe("项目甲");
  fireEvent.change(input, { target: { value: "项目甲" } });
  fireEvent.click(screen.getByRole("button", { name: "确定" }));
  await screen.findByRole("button", { name: "项目甲 2" });
  expect(screen.getByText("work")).toBeTruthy();
  expect(screen.getByText("other")).toBeTruthy();
  expect(mocks.invoke).toHaveBeenCalledWith("tmux_action", {
    sessionId: "ssh-a",
    request: { action: "set-group", target: null, name: "项目甲", session: { id: "$1", created: 456 } },
  });
  view.unmount();
  render(<TmuxPanel sessionId="ssh-b" onAttach={() => {}} onClose={() => {}} />);
  await screen.findByRole("button", { name: "项目甲 2" });
  fireEvent.contextMenu(screen.getByText("other"));
  fireEvent.click(screen.getByRole("menuitem", { name: "设置分组" }));
  fireEvent.change(screen.getByLabelText("tmux 分组"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "确定" }));
  await screen.findByRole("button", { name: "未分组 1" });
  expect(screen.getByRole("button", { name: "项目甲 1" })).toBeTruthy();
}, 180000);

test("pointer dragging moves the dragged session into a collapsed folder and back to ungrouped", async () => {
  let current = { ...snapshot, sessions: [
    { ...snapshot.sessions[0], group: "项目甲" },
    { ...snapshot.sessions[0], id: "$1", name: "other", created: 456, group: "" },
  ] };
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command === "tmux_snapshot") return current;
    if (command === "tmux_action") current = { ...current, sessions: current.sessions.map((s) =>
      s.id === args.request.session.id ? { ...s, group: args.request.name } : s,
    ) };
  });
  const onAttach = vi.fn();
  render(<TmuxPanel sessionId="ssh" onAttach={onAttach} onClose={() => {}} />);
  await screen.findByText("work");
  const folder = screen.getByRole("button", { name: "项目甲 1" });
  fireEvent.click(folder);
  const original = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  const hitTest = vi.fn().mockReturnValue(folder);
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: hitTest });
  const move = (target: HTMLElement) => {
    const card = screen.getByText("other").closest("button")!;
    card.setPointerCapture = vi.fn();
    hitTest.mockReturnValue(target);
    fireEvent(card, new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
    fireEvent(card, new MouseEvent("pointermove", { bubbles: true, clientX: 50, clientY: 50 }));
    expect(target.closest("section")?.classList.contains("drop-target")).toBe(true);
    fireEvent(card, new MouseEvent("pointerup", { bubbles: true, clientX: 50, clientY: 50 }));
    fireEvent.click(card);
    fireEvent.doubleClick(card);
  };
  try {
    move(folder);
    await screen.findByRole("button", { name: "项目甲 2" });
    expect(screen.getByText("work")).toBeTruthy();
    expect(onAttach).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledWith("tmux_action", {
      sessionId: "ssh",
      request: { action: "set-group", target: null, name: "项目甲", session: { id: "$1", created: 456 } },
    });
    move(screen.getByRole("button", { name: "未分组 0" }));
    await screen.findByRole("button", { name: "未分组 1" });
    expect(screen.getByRole("button", { name: "项目甲 1" })).toBeTruthy();
    const actionCount = mocks.invoke.mock.calls.filter(([command]) => command === "tmux_action").length;
    move(screen.getByRole("button", { name: "未分组 1" }));
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "tmux_action")).toHaveLength(actionCount);
  } finally {
    if (original) Object.defineProperty(document, "elementFromPoint", original);
    else Reflect.deleteProperty(document, "elementFromPoint");
  }
});

test("dragging onto a sibling swaps remote positions and a fresh connection reads the order", async () => {
  let current = { ...snapshot, sessions: [
    { ...snapshot.sessions[0], order: 0 },
    { ...snapshot.sessions[0], id: "$1", name: "other", created: 456, order: 1 },
  ] };
  mocks.invoke.mockImplementation(async (command) => {
    if (command === "tmux_snapshot") return current;
    if (command === "tmux_action") current = { ...current, sessions: current.sessions.map((s) => ({ ...s, order: 1 - s.order })) };
  });
  const view = render(<TmuxPanel sessionId="ssh-a" onAttach={() => {}} onClose={() => {}} />);
  const source = (await screen.findByText("work")).closest("button")!;
  const target = screen.getByText("other").closest("button")!;
  source.setPointerCapture = vi.fn();
  const original = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => target });
  try {
    fireEvent(source, new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
    fireEvent(source, new MouseEvent("pointermove", { bubbles: true, clientX: 50, clientY: 50 }));
    expect(target.classList.contains("swap-target")).toBe(true);
    fireEvent(source, new MouseEvent("pointerup", { bubbles: true, clientX: 50, clientY: 50 }));
    await waitFor(() => expect(document.querySelector(".tmux-session-card")?.textContent).toContain("other"));
    expect(mocks.invoke).toHaveBeenCalledWith("tmux_action", {
      sessionId: "ssh-a", request: { action: "swap-session", target: "$1", name: "456", session: { id: "$0", created: 123 } },
    });
    view.unmount();
    render(<TmuxPanel sessionId="ssh-b" onAttach={() => {}} onClose={() => {}} />);
    await screen.findByText("work");
    expect(document.querySelector(".tmux-session-card")?.textContent).toContain("other");
  } finally {
    if (original) Object.defineProperty(document, "elementFromPoint", original);
    else Reflect.deleteProperty(document, "elementFromPoint");
  }
});

test("right-click termination targets the clicked session and refreshes the list", async () => {
  const other = { ...snapshot.sessions[0], id: "$1", name: "example-project", created: 456 };
  let current = { ...snapshot, sessions: [...snapshot.sessions, other] };
  mocks.invoke.mockImplementation(async (command) => {
    if (command === "tmux_snapshot") return current;
    if (command === "tmux_action") current = snapshot;
  });
  render(<TmuxPanel sessionId="ssh" onAttach={() => {}} onClose={() => {}} />);
  const card = await screen.findByText("example-project");
  fireEvent.contextMenu(card, { clientX: 80, clientY: 140 });
  fireEvent.click(await screen.findByRole("menuitem", { name: "结束会话" }));
  await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("tmux_action", {
    sessionId: "ssh",
    request: { action: "kill-session", target: null, name: null, session: { id: "$1", created: 456 } },
  }));
  expect(mocks.confirm).toHaveBeenCalledWith(expect.stringContaining("example-project"), expect.anything());
  await waitFor(() => expect(screen.queryByText("example-project")).toBeNull());
  expect(screen.getByText("work")).toBeTruthy();
});

test("canceling right-click termination leaves the session running", async () => {
  mocks.confirm.mockResolvedValue(false);
  render(<TmuxPanel sessionId="ssh" onAttach={() => {}} onClose={() => {}} />);
  fireEvent.contextMenu(await screen.findByText("work"));
  fireEvent.click(await screen.findByRole("menuitem", { name: "结束会话" }));
  await act(async () => {});
  expect(mocks.confirm).toHaveBeenCalled();
  expect(mocks.invoke.mock.calls.some(([command]) => command === "tmux_action")).toBe(false);
  expect(screen.getByText("work")).toBeTruthy();
  expect(screen.queryByRole("menu")).toBeNull();
});
test("shows missing tmux and fetch errors rather than an empty valid server", async () => {
  mocks.invoke.mockResolvedValueOnce({
    installed: false,
    version: "",
    sessions: [],
    panes: [],
  });
  const view = render(
    <TmuxPanel sessionId="ssh" onAttach={() => {}} onClose={() => {}} />,
  );
  await screen.findByText(/当前终端所在机器未找到 tmux/);
  mocks.invoke.mockRejectedValueOnce("SSH disconnected");
  fireEvent.click(screen.getByRole("button", { name: "刷新" }));
  await screen.findByRole("alert");
  expect(screen.getByRole("alert").textContent).toContain("SSH disconnected");
  view.unmount();
});

test("automatically folds worker sessions without changing explicit groups or Lead sessions", async () => {
  mocks.invoke.mockImplementation(async command => command === "tmux_snapshot" ? {...snapshot,sessions:[
    {...snapshot.sessions[0],name:"smart-table-cw1c-pi"},
    {...snapshot.sessions[0],id:"$1",name:"agentdock-cw1-codex"},
    {...snapshot.sessions[0],id:"$2",name:"smart-table-lead"},
    {...snapshot.sessions[0],id:"$3",name:"project-worker-2",group:"手动分组"},
  ]} : undefined);
  const onAttach=vi.fn();
  render(<TmuxPanel sessionId="ssh" onAttach={onAttach} onClose={()=>{}}/>);
  const group=await screen.findByRole("button",{name:"Workers 2"});
  expect(group.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("smart-table-cw1c-pi")).toBeNull();
  // Lead cards are labelled by project slug; the full name stays in the tooltip.
  expect(screen.getByText("smart-table").closest("button")!.getAttribute("title")).toContain("smart-table-lead");
  expect(screen.getByText("project-worker-2")).toBeTruthy();
  fireEvent.click(group);
  fireEvent.doubleClick(screen.getByText("smart-table-cw1c-pi"));
  expect(onAttach).toHaveBeenCalledWith(expect.objectContaining({id:"$0",created:123}));
  expect(mocks.invoke.mock.calls.some(([command])=>command==="tmux_action")).toBe(false);
});

test("splits Workers into project sub-folders and lists Leads in their own folder first", async () => {
  const names = [
    "worker-datrix-cw1-codex", "worker-smart-table-devc-pi", "worker-datrix-cw3b-cursor", "smart-table-lead",
    "worker-smart-table-camera-claude", "worker-datrix-cw1b-pi", "datrix-lead", "worker-smart-table-cw1c-pi",
    "dnotes-lead", "example-project-lead", "notes",
  ];
  let current = { ...snapshot, sessions: [
    ...names.map((name, index) => ({ ...snapshot.sessions[0], id: `$${index}`, name, created: 100 + index })),
    { ...snapshot.sessions[0], id: "$20", name: "worker-dnote-cw2-pi", created: 200, group: "手动分组" },
    { ...snapshot.sessions[0], id: "$21", name: "worker-dnote-cw1-pi", created: 201, alias: "笔记助手" },
  ] };
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command === "tmux_snapshot") return current;
    if (command === "tmux_action") current = { ...current, sessions: current.sessions.map((s) =>
      s.id === args.request.session.id ? { ...s, group: args.request.name } : s,
    ) };
  });
  const onAttach = vi.fn();
  render(<TmuxPanel sessionId="ssh" onAttach={onAttach} onClose={() => {}} />);
  const leads = await screen.findByRole("button", { name: "Leads 4" });
  const workers = screen.getByRole("button", { name: "Workers 7" });
  expect(leads.getAttribute("aria-expanded")).toBe("true");
  expect(workers.getAttribute("aria-expanded")).toBe("false");
  expect([...document.querySelectorAll("[data-tmux-group]")].map((el) => (el as HTMLElement).dataset.tmuxGroup))
    .toEqual(["手动分组", "Leads", "Workers", ""]);
  const leadFolder = document.querySelector('[data-tmux-group="Leads"]')!;
  expect([...leadFolder.querySelectorAll(".tmux-session-card strong")].map((el) => el.textContent))
    .toEqual(["smart-table", "datrix", "dnotes", "example-project"]);
  expect(screen.getByText("dnotes").closest("button")!.getAttribute("title")).toContain("dnotes-lead");
  expect(screen.getByText("worker-dnote-cw2-pi")).toBeTruthy();
  expect(screen.queryByText("cw1-codex")).toBeNull();

  fireEvent.click(workers);
  const subgroupNames = [...document.querySelectorAll<HTMLElement>("[data-tmux-subgroup]")].map((el) => el.dataset.tmuxSubgroup);
  expect(subgroupNames).toEqual(["datrix", "dnote", "smart-table"]);
  expect(screen.getByRole("button", { name: "datrix 3" }).getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("button", { name: "smart-table 3" })).toBeTruthy();
  const smartTable = document.querySelector('[data-tmux-subgroup="smart-table"]')!;
  expect([...smartTable.querySelectorAll(".tmux-session-card strong")].map((el) => el.textContent))
    .toEqual(["camera-claude", "cw1c-pi", "devc-pi"]);
  const card = screen.getByText("cw1-codex").closest("button")!;
  expect(card.getAttribute("title")).toContain("worker-datrix-cw1-codex");
  expect(screen.getByText("笔记助手")).toBeTruthy();
  expect(screen.getByText("原名：worker-dnote-cw1-pi")).toBeTruthy();
  fireEvent.doubleClick(card);
  expect(onAttach).toHaveBeenCalledWith(expect.objectContaining({ id: "$0", name: "worker-datrix-cw1-codex" }));

  // Sub-folder collapse is remembered while the Workers folder is closed and reopened.
  fireEvent.click(screen.getByRole("button", { name: "datrix 3" }));
  expect(screen.queryByText("cw1-codex")).toBeNull();
  fireEvent.click(workers);
  fireEvent.click(workers);
  expect(screen.getByRole("button", { name: "datrix 3" }).getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByText("cw1c-pi")).toBeTruthy();

  // Dragging a worker onto the Leads folder still issues set-group.
  const original = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => leads });
  try {
    const source = screen.getByText("cw1c-pi").closest("button")!;
    source.setPointerCapture = vi.fn();
    fireEvent(source, new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
    fireEvent(source, new MouseEvent("pointermove", { bubbles: true, clientX: 50, clientY: 50 }));
    fireEvent(source, new MouseEvent("pointerup", { bubbles: true, clientX: 50, clientY: 50 }));
    await screen.findByRole("button", { name: "Leads 5" });
    expect(mocks.invoke).toHaveBeenCalledWith("tmux_action", {
      sessionId: "ssh",
      request: { action: "set-group", target: null, name: "Leads", session: { id: "$7", created: 107 } },
    });
    expect(screen.getByRole("button", { name: "smart-table 2" })).toBeTruthy();
    expect(screen.getByText("worker-smart-table-cw1c-pi")).toBeTruthy();
  } finally {
    if (original) Object.defineProperty(document, "elementFromPoint", original);
    else Reflect.deleteProperty(document, "elementFromPoint");
  }
});

test("worker cards inside a project sub-folder do not offer position swaps", async () => {
  mocks.invoke.mockImplementation(async (command) => command === "tmux_snapshot" ? { ...snapshot, sessions: [
    { ...snapshot.sessions[0], name: "worker-datrix-cw1-codex" },
    { ...snapshot.sessions[0], id: "$1", name: "worker-datrix-cw1b-pi", created: 456 },
  ] } : undefined);
  render(<TmuxPanel sessionId="ssh" onAttach={() => {}} onClose={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Workers 2" }));
  const source = screen.getByText("cw1-codex").closest("button")!;
  const target = screen.getByText("cw1b-pi").closest("button")!;
  source.setPointerCapture = vi.fn();
  const original = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => target });
  try {
    fireEvent(source, new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
    fireEvent(source, new MouseEvent("pointermove", { bubbles: true, clientX: 50, clientY: 50 }));
    expect(target.classList.contains("swap-target")).toBe(false);
    fireEvent(source, new MouseEvent("pointerup", { bubbles: true, clientX: 50, clientY: 50 }));
    await act(async () => {});
    expect(mocks.invoke.mock.calls.some(([command]) => command === "tmux_action")).toBe(false);
  } finally {
    if (original) Object.defineProperty(document, "elementFromPoint", original);
    else Reflect.deleteProperty(document, "elementFromPoint");
  }
});

test("places dcollab-desk in Leads as 'dcollab 前台' immediately after dcollab-lead", async () => {
  mocks.invoke.mockImplementation(async (command) =>
    command === "tmux_snapshot"
      ? {
          ...snapshot,
          sessions: [
            { ...snapshot.sessions[0], id: "$0", name: "smart-table-lead", created: 100 },
            { ...snapshot.sessions[0], id: "$1", name: "dcollab-lead", created: 101 },
            { ...snapshot.sessions[0], id: "$2", name: "dnotes-lead", created: 102 },
            { ...snapshot.sessions[0], id: "$3", name: "dcollab-desk", created: 103 },
          ],
        }
      : undefined,
  );
  render(<TmuxPanel sessionId="ssh" onAttach={() => {}} onClose={() => {}} />);
  await screen.findByRole("button", { name: "Leads 4" });
  const leadFolder = document.querySelector('[data-tmux-group="Leads"]')!;
  expect([...leadFolder.querySelectorAll(".tmux-session-card strong")].map((el) => el.textContent)).toEqual([
    "smart-table",
    "dcollab",
    "dcollab 前台",
    "dnotes",
  ]);
  expect(screen.getByText("dcollab 前台").closest("button")!.getAttribute("title")).toContain("dcollab-desk");
});
