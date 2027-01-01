import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import TerminalView from "../src/components/TerminalView";
import { LOCAL_SHELL } from "../src/lib/localShell";
import { insertIntoTerminal } from "../src/lib/terminalRegistry";
import { PROGRAM_STATUS_REPLY } from "../src/lib/programStatus";
import { focusTask, removeTask, taskSnapshot } from "../src/lib/taskStatus";

const mocks = vi.hoisted(() => ({
  init: vi.fn(),
  invoke: vi.fn(),
  listen: vi.fn(),
  instances: [] as any[],
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: mocks.listen,
}));
vi.mock("ghostty-web/ghostty-vt.wasm?url", () => ({ default: "test.wasm" }));
vi.mock("ghostty-web", () => ({
  init: mocks.init,
  FitAddon: class {
    observeResize() {}
    fit() {}
  },
  Terminal: class {
    options: any;
    root?: HTMLElement;
    data?: (text: string) => void;
    handler?: (event: KeyboardEvent) => boolean | undefined;
    cols = 80;
    rows = 24;
    constructor(options: any) {
      this.options = options;
      mocks.instances.push(this);
    }
    providers: any[] = [];
    registerLinkProvider(provider: any) { this.providers.push(provider); }
    loadAddon() {}
    open(root: HTMLElement) {
      this.root = root;
      root.contentEditable = "true";
      root.setAttribute("tabindex", "0");
      root.innerHTML =
        '<textarea aria-label="Terminal input"></textarea><canvas></canvas>';
      root
        .querySelector("textarea")!
        .addEventListener("paste", () => this.data?.("pasted text"));
      const focusCanvasInput = (event: Event) => {
        event.preventDefault();
        root.querySelector("textarea")!.focus();
      };
      const canvas = root.querySelector("canvas")!;
      canvas.addEventListener("mousedown", focusCanvasInput);
      canvas.addEventListener("touchend", focusCanvasInput);
      // Ghostty skips startup focus on Android.
      if (!root.closest(".mobile-terminal-stack")) this.focus();
    }
    focus() {
      this.root?.focus();
      setTimeout(() => this.root?.focus(), 0);
    }
    write = vi.fn();
    scrollLines = vi.fn();
    scrollToBottom = vi.fn();
    getMode = vi.fn(() => false);
    getViewportY = vi.fn(() => 0);
    getScrollbackLength = vi.fn(() => 0);
    getSelection = vi.fn(() => "selected terminal text");
    hasMouseTracking = vi.fn(() => false);
    pastedData = vi.fn();
    paste = this.pastedData;
    selectAll = vi.fn();
    attachCustomWheelEventHandler = vi.fn();
    attachCustomKeyEventHandler(
      handler: (event: KeyboardEvent) => boolean | undefined,
    ) {
      this.handler = handler;
    }
    onData(callback: (text: string) => void) {
      this.data = callback;
      return { dispose() {} };
    }
    onResize() {
      return { dispose() {} };
    }
    onScroll() {
      return { dispose() {} };
    }
    onRender() {
      return { dispose() {} };
    }
    dispose() {}
  },
}));

const props = {
  session: {
    id: "pane",
    server: {
      id: "server",
      name: "server",
      host: "example.com",
      port: 22,
      username: "root",
      authMethod: "password" as const,
    },
  },
  active: true,
  inputEnabled: true,
  settings: { themeId: "tokyo-night", fontSize: 14, fontFamily: "monospace" },
  onBackendReady: vi.fn(),
};

it.each([
  { where: "main window", extra: {}, withheld: false },
  { where: "detached window", extra: { detachedId: "d" }, withheld: undefined },
  { where: "mobile", extra: { mobile: true }, withheld: undefined },
])("withholds an assigned shortcut from the terminal only where the app acts on it ($where)", async ({ extra, withheld }) => {
  const settings = { ...props.settings, shortcuts: { newTab: "Ctrl+T" } };
  mocks.invoke.mockImplementation(async (command: string) =>
    command === "ssh_connect" || command === "tab_connect" ? "backend" : undefined);
  const view = render(<TerminalView {...props} {...extra} settings={settings} />);
  await settle();
  const handler = mocks.instances[0].handler;
  expect(handler(new KeyboardEvent("keydown", { key: "t", ctrlKey: true }))).toBe(withheld);
  expect(handler(new KeyboardEvent("keydown", { key: "b", ctrlKey: true }))).toBeUndefined();
  view.unmount();
});

it("passes local tmux identity and worktree to the PTY backend", async () => {
  mocks.invoke.mockImplementation(async command => command === "local_connect" ? "local-test" : undefined);
  const tmux = { id: "$9", created: 123, name: "worker" };
  const view = render(<TerminalView {...props} session={{ id: "local-pane", server: LOCAL_SHELL, tmux, tmuxWorkdir: "/repo" }} />);
  await act(async () => {});
  expect(mocks.invoke).toHaveBeenCalledWith("local_connect", { cols: 80, rows: 24, cwd: null, tmux: { id: "$9", created: 123 }, tmuxWorkdir: "/repo" });
  view.unmount();
});

it("starts local shells only after listeners, routes input and cleans up without SSH", async () => {
  mocks.invoke.mockImplementation(async command => command === "local_connect" ? "local-test" : undefined);
  const view = render(<TerminalView {...props} session={{ id: "local-pane", server: LOCAL_SHELL }} />);
  await act(async () => {});
  expect(mocks.invoke).toHaveBeenCalledWith("local_connect", { cols: 80, rows: 24, cwd: null, tmux: null, tmuxWorkdir: null });
  expect(mocks.listen).toHaveBeenCalledWith("local://local-test/data", expect.any(Function));
  const listenOrder = mocks.listen.mock.invocationCallOrder.at(-1)!;
  const startIndex = mocks.invoke.mock.calls.findIndex(([command]) => command === "local_start");
  expect(mocks.invoke.mock.invocationCallOrder[startIndex]).toBeGreaterThan(listenOrder);
  await act(async () => { mocks.instances[0].data("echo hello\r"); });
  expect(mocks.invoke).toHaveBeenCalledWith("local_write", { sessionId: "local-test", data: "echo hello\r" });
  view.unmount();
  expect(mocks.invoke).toHaveBeenCalledWith("local_disconnect", { sessionId: "local-test" });
  expect(mocks.invoke.mock.calls.some(([command]) => command.startsWith("ssh_"))).toBe(false);
});

beforeEach(() => {
  for (const task of taskSnapshot()) removeTask(task.sourcePaneId ?? task.id);
  focusTask("");
  mocks.instances.length = 0;
  mocks.init.mockResolvedValue(undefined);
  mocks.listen.mockResolvedValue(() => {});
  mocks.invoke.mockImplementation(async (command: string) =>
    command === "ssh_connect" ? "backend" : undefined,
  );
});

const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
};

const touchPoint = (clientX: number, clientY: number) => ({ identifier: 1, clientX, clientY });

it.each([
  { name: "vertical", move: touchPoint(20, 50), end: touchPoint(20, 50) },
  { name: "release beyond the threshold", move: touchPoint(20, 93), end: touchPoint(20, 50) },
  { name: "diagonal", move: touchPoint(80, 65), end: touchPoint(80, 65) },
  { name: "return to start", move: touchPoint(80, 65), end: touchPoint(20, 100) },
])("does not focus terminal input after a mobile drag ($name)", async ({ move, end }) => {
  const { container } = render(<TerminalView {...props} mobile />);
  await settle();
  const canvas = container.querySelector("canvas")!;
  const textarea = screen.getByLabelText("Terminal input");
  const focus = vi.spyOn(textarea, "focus");
  fireEvent.touchStart(canvas, { touches: [touchPoint(20, 100)] });
  fireEvent.touchMove(canvas, { touches: [move] });
  fireEvent.touchEnd(canvas, { touches: [], changedTouches: [end] });
  expect(focus).not.toHaveBeenCalled();
  expect(document.activeElement).not.toBe(textarea);
});

it("focuses terminal input on a mobile tap and preserves focus while scrolling", async () => {
  const { container } = render(<TerminalView {...props} mobile />);
  await settle();
  const canvas = container.querySelector("canvas")!;
  const textarea = screen.getByLabelText("Terminal input");
  const focus = vi.spyOn(textarea, "focus");
  const canvasTouchEnd = vi.fn();
  canvas.addEventListener("touchend", canvasTouchEnd);
  const point = touchPoint(20, 50);
  // Cancelling touchstart stops compatibility mouse events from focusing again.
  expect(fireEvent.touchStart(canvas, { touches: [point] })).toBe(false);
  expect(document.activeElement).not.toBe(textarea);
  fireEvent.touchEnd(canvas, { touches: [], changedTouches: [touchPoint(24, 53)] });
  expect(document.activeElement).toBe(textarea);
  expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
  expect(canvasTouchEnd).not.toHaveBeenCalled();

  const end = touchPoint(20, 100);
  fireEvent.touchStart(canvas, { touches: [point] });
  fireEvent.touchMove(canvas, { touches: [end] });
  fireEvent.touchEnd(canvas, { touches: [], changedTouches: [end] });
  expect(mocks.instances[0].scrollLines).toHaveBeenCalledWith(-2);
  expect(focus).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(textarea);
});

it("focuses terminal input when a mobile keybar button sends a key", async () => {
  render(<TerminalView {...props} mobile />);
  await settle();
  expect(document.activeElement).not.toBe(screen.getByLabelText("Terminal input"));
  fireEvent.click(screen.getByRole("button", { name: "Tab" }));
  await settle();
  expect(document.activeElement).toBe(screen.getByLabelText("Terminal input"));
  expect(mocks.invoke).toHaveBeenCalledWith("ssh_write", { sessionId: "backend", data: "\t" });
});

it("releases the mobile terminal input when Android hides the IME", async () => {
  const { container } = render(<TerminalView {...props} mobile />);
  await settle();
  const canvas = container.querySelector("canvas")!;
  const textarea = screen.getByLabelText("Terminal input");
  const start = touchPoint(20, 100);
  const end = touchPoint(50, 40);
  const tap = () => {
    fireEvent.touchStart(canvas, { touches: [start] });
    fireEvent.touchEnd(canvas, { touches: [], changedTouches: [start] });
  };
  tap();
  expect(document.activeElement).toBe(textarea);

  window.dispatchEvent(new CustomEvent("dssh-android-ime-hidden", { detail: 0 }));
  expect(document.activeElement).toBe(textarea);
  window.dispatchEvent(new CustomEvent("dssh-android-ime-hidden", { detail: Date.now() + 1 }));
  expect(document.activeElement).not.toBe(textarea);

  fireEvent.touchStart(canvas, { touches: [start] });
  fireEvent.touchMove(canvas, { touches: [end] });
  fireEvent.touchEnd(canvas, { touches: [], changedTouches: [end] });
  expect(document.activeElement).not.toBe(textarea);
  tap();
  expect(document.activeElement).toBe(textarea);
});

it("presents a split pi refresh atomically and flushes pending output before disconnect", async () => {
  const callbacks = new Map<string, (event: { payload: any }) => void>();
  mocks.listen.mockImplementation(async (event: string, callback: (event: { payload: any }) => void) => {
    callbacks.set(event, callback);
    return () => {};
  });
  const view = render(<TerminalView {...props} session={{ ...props.session, tmux: { name: "pi" } as any }} />);
  await settle();
  const write = mocks.instances[0].write;
  const data = callbacks.get("ssh://backend/data")!;
  const exit = callbacks.get("ssh://backend/exit")!;
  act(() => data({ payload: "\x1b[?2026h\x1b[H\x1b[J" }));
  expect(write).not.toHaveBeenCalled();
  act(() => data({ payload: "complete frame\x1b[?2026l" }));
  expect(write).toHaveBeenCalledExactlyOnceWith("\x1b[?2026h\x1b[H\x1b[Jcomplete frame\x1b[?2026l");
  act(() => data({ payload: "\x1b[?2026hfinal output" }));
  act(() => exit({ payload: 0 }));
  expect(write.mock.calls[1][0]).toBe("\x1b[?2026hfinal output");
  expect(write.mock.calls[2][0]).toContain("进程退出");
  view.unmount();
});

it("confirms Shift selection only after clipboard write succeeds and dismisses the notice", async () => {
  let complete!: () => void;
  const writeText = vi.fn(() => new Promise<void>(resolve => { complete = resolve; }));
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const view = render(<TerminalView {...props} />);
  await settle();
  expect(mocks.instances[0].options.copyOnSelect).toBe(false);
  const canvas = view.container.querySelector("canvas")!;
  fireEvent.mouseDown(canvas, { button: 0, shiftKey: true });
  fireEvent.mouseUp(document, { button: 0, shiftKey: true });
  expect(writeText).toHaveBeenCalledWith("selected terminal text");
  expect(screen.getByRole("status").textContent).toContain("正在复制");
  expect(screen.queryByText(/已复制到本机剪贴板/)).toBeNull();
  vi.useFakeTimers();
  try {
    await act(async () => complete());
    expect(screen.getByRole("status").textContent).toContain("已复制到本机剪贴板");
    act(() => vi.advanceTimersByTime(4000));
    expect(screen.queryByText(/已复制到本机剪贴板/)).toBeNull();
  } finally { view.unmount(); vi.useRealTimers(); Reflect.deleteProperty(navigator, "clipboard"); }
});

it("shows selection copy failure without claiming success", async () => {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } });
  const view = render(<TerminalView {...props} />); await settle();
  const canvas = view.container.querySelector("canvas")!;
  fireEvent.mouseDown(canvas, { button: 0, shiftKey: true });
  await act(async () => fireEvent.mouseUp(document, { button: 0 }));
  expect(screen.getByRole("alert").textContent).toContain("复制失败");
  expect(screen.queryByText(/已复制到本机剪贴板/)).toBeNull();
  Reflect.deleteProperty(navigator, "clipboard");
});

it("keeps double-click copying and refreshes the notice for repeated identical copies", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const view = render(<TerminalView {...props} />); await settle();
  const canvas = view.container.querySelector("canvas")!;
  vi.useFakeTimers();
  try {
    await act(async () => fireEvent.click(canvas, { button: 0, detail: 2 }));
    act(() => vi.advanceTimersByTime(3000));
    await act(async () => fireEvent.click(canvas, { button: 0, detail: 2 }));
    expect(writeText).toHaveBeenCalledTimes(2);
    act(() => vi.advanceTimersByTime(1500));
    expect(screen.getByRole("status").textContent).toContain("已复制到本机剪贴板");
    act(() => vi.advanceTimersByTime(2500));
    expect(screen.queryByText(/已复制到本机剪贴板/)).toBeNull();
  } finally { view.unmount(); vi.useRealTimers(); Reflect.deleteProperty(navigator, "clipboard"); }
});

it("writes remote OSC 52 clipboard text on the active terminal", async () => {
  const callbacks = listenToTerminal();
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const view = render(<TerminalView {...props} />);
  try {
    await settle();
    const data = callbacks.get("ssh://backend/data")!;
    const payload = clipboardOsc("tmux 选区");
    await act(async () => data({ payload }));
    expect(writeText).toHaveBeenCalledExactlyOnceWith("tmux 选区");
    expect(mocks.instances[0].write.mock.calls.flat().join("")).toContain(payload);
    expect(screen.getByRole("status").textContent).toContain("已复制到本机剪贴板");
  } finally { view.unmount(); Reflect.deleteProperty(navigator, "clipboard"); }
});

it("ignores remote OSC 52 clipboard text on a background terminal", async () => {
  const callbacks = listenToTerminal();
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const view = render(<TerminalView {...props} active={false} />);
  try {
    await settle();
    const data = callbacks.get("ssh://backend/data")!;
    const payload = clipboardOsc("background copy");
    await act(async () => data({ payload }));
    expect(writeText).not.toHaveBeenCalled();
    expect(mocks.instances[0].write.mock.calls.flat().join("")).toContain(payload);
  } finally { view.unmount(); Reflect.deleteProperty(navigator, "clipboard"); }
});

it("does not copy empty selections or mouse-tracked terminal clicks", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const view = render(<TerminalView {...props} />); await settle();
  const canvas = view.container.querySelector("canvas")!;
  mocks.instances[0].getSelection.mockReturnValue("");
  fireEvent.mouseDown(canvas, { button: 0, shiftKey: true }); fireEvent.mouseUp(document, { button: 0 });
  mocks.instances[0].getSelection.mockReturnValue("old selection");
  mocks.instances[0].hasMouseTracking.mockReturnValue(true);
  fireEvent.mouseDown(canvas, { button: 0 }); fireEvent.mouseUp(document, { button: 0 });
  expect(writeText).not.toHaveBeenCalled();
  Reflect.deleteProperty(navigator, "clipboard");
});

it("replaces canvas browser menus and pastes through terminal bracketed-paste handling", async () => {
  const readText = vi.fn().mockResolvedValue("synthetic paste");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { readText, writeText: vi.fn().mockResolvedValue(undefined) },
  });
  const view = render(<TerminalView {...props} />);
  await settle();
  const canvas = view.container.querySelector("canvas")!;
  const nativeHandler = vi.fn();
  canvas.addEventListener("contextmenu", nativeHandler);
  fireEvent.contextMenu(canvas, { clientX: 30, clientY: 30 });
  expect(nativeHandler).not.toHaveBeenCalled();
  expect(screen.getByRole("menu", { name: "终端操作" })).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitem", { name: "粘贴" }));
  await settle();
  expect(mocks.instances[0].pastedData).toHaveBeenCalledWith("synthetic paste");
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.contextMenu(canvas);
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  Reflect.deleteProperty(navigator, "clipboard");
});

it("focuses the hidden textarea when a pane becomes active", async () => {
  const view = render(<TerminalView {...props} active={false} />);
  await settle();
  const other = document.createElement("input");
  document.body.append(other);
  other.focus();
  view.rerender(<TerminalView {...props} />);
  await settle();
  expect(document.activeElement).toBe(screen.getByLabelText("Terminal input"));
  other.remove();
});

it("late background initialization cannot steal focus", async () => {
  let ready!: () => void;
  mocks.init.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        ready = resolve;
      }),
  );
  const view = render(<TerminalView {...props} />);
  view.rerender(<TerminalView {...props} active={false} />);
  const other = document.createElement("input");
  document.body.append(other);
  other.focus();
  await act(async () => ready());
  await settle();
  expect(document.activeElement).toBe(other);
  expect(mocks.instances[0].options.cursorBlink).toBe(false);
  other.remove();
});

it("opening a dialog suspends terminal input and closing it restores focus", async () => {
  const view = render(<TerminalView {...props} />);
  await settle();
  screen.getByLabelText("Terminal input").focus();
  view.rerender(<TerminalView {...props} inputEnabled={false} />);
  await settle();
  expect(document.activeElement).not.toBe(
    screen.getByLabelText("Terminal input"),
  );
  mocks.invoke.mockClear();
  fireEvent.paste(screen.getByLabelText("Terminal input"));
  expect(mocks.invoke).not.toHaveBeenCalled();
  view.rerender(<TerminalView {...props} />);
  await settle();
  expect(document.activeElement).toBe(screen.getByLabelText("Terminal input"));
});

it("continues sending protocol replies for background and dialog-covered terminals", async () => {
  const view = render(<TerminalView {...props} />);
  await settle();
  view.rerender(
    <TerminalView {...props} active={false} inputEnabled={false} />,
  );
  mocks.invoke.mockClear();
  await act(async () => mocks.instances[0].data("\x1b[1;1R"));
  expect(mocks.invoke).toHaveBeenCalledWith("ssh_write", {
    sessionId: "backend",
    data: "\x1b[1;1R",
  });
});

const statusOsc = (body: string) => `\x1b]7501;${body}\x1b\\`;
const clipboardOsc = (text: string, terminator = "\x07") => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `\x1b]52;c;${btoa(binary)}${terminator}`;
};
const listenToTerminal = () => {
  const callbacks = new Map<string, (event: { payload: any }) => void>();
  mocks.listen.mockImplementation(async (event: string, callback: (event: { payload: any }) => void) => {
    callbacks.set(event, callback);
    return () => {};
  });
  return callbacks;
};
const finishShellInitialization = (data: (event: { payload: string }) => void) => {
  const command = mocks.invoke.mock.calls.find(([name, args]) => name === "ssh_write" && args.data.includes("__dssh_osc7"))?.[1].data;
  const marker = command?.match(/dssh-init-[a-f0-9-]+/)?.[0];
  if (marker) act(() => data({ payload: `\x1b]1337;${marker}\x07` }));
};

it.each([false, true])("shows suppressed hook errors when SSH exits before the echo timeout (synchronized output: %s)", async synchronized => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const callbacks = listenToTerminal();
  const onStateChange = vi.fn();
  const onCwdChange = vi.fn();
  const view = render(<TerminalView {...props} onStateChange={onStateChange} onCwdChange={onCwdChange}/>);
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(onStateChange).toHaveBeenLastCalledWith("pane", "connected");
    const write = mocks.instances[0].write;
    const error = "sh: directory hook rejected: syntax error";
    const pending = "__dssh_osc7\r\n" + (synchronized ? "\x1b[?2026h" : "") +
      "\x1b]7;file://example.com/stale\x07" + error + "\r\n";
    act(() => callbacks.get("ssh://backend/data")!({ payload: pending }));
    // No completion marker arrives. The echoed command and its error remain
    // held by the real suppressor until exit, before its six-second fallback.
    expect(write).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(write).not.toHaveBeenCalled();
    act(() => callbacks.get("ssh://backend/exit")!({ payload: 2 }));
    const writes = write.mock.calls.map(([text]: [string]) => text);
    expect(writes.join("")).toContain(error);
    expect(writes.findIndex((text: string) => text.includes(error))).toBeLessThan(
      writes.findIndex((text: string) => text.includes("进程退出")),
    );
    expect(onStateChange).toHaveBeenLastCalledWith("pane", "disconnected");
    // Cleanup renders the pending bytes directly; it must not publish a stale
    // directory report from a connection that has already ended.
    expect(onCwdChange).not.toHaveBeenCalled();
    const renderedCount = writes.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(write).toHaveBeenCalledTimes(renderedCount);
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});

it("cancels the old initialization timer without prematurely flushing the new connection's echo", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const callbacks = listenToTerminal();
  let connects = 0;
  mocks.invoke.mockImplementation(async command => command === "ssh_connect" ? `backend-${++connects}` : undefined);
  const onStateChange = vi.fn();
  const view = render(<TerminalView {...props} onStateChange={onStateChange}/>);
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(onStateChange).toHaveBeenLastCalledWith("pane", "connected");
    const write = mocks.instances[0].write;
    act(() => callbacks.get("ssh://backend-1/data")!({ payload: "__dssh_osc7\r\nold pending output" }));
    expect(write).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    act(() => callbacks.get("ssh://backend-1/exit")!({ payload: 0 }));
    expect(write.mock.calls.flat().join("")).toContain("old pending output");
    fireEvent.click(screen.getByRole("button", { name: /点此重连/ }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(onStateChange.mock.calls.filter(([, state]) => state === "connected")).toHaveLength(2);
    write.mockClear();
    const newPending = "__dssh_osc7\r\nnew pending output";
    act(() => callbacks.get("ssh://backend-2/data")!({ payload: newPending }));
    expect(write).not.toHaveBeenCalled();
    // The old timer's deadline is t=6000, but this new timer ends at t=7000.
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(onStateChange).toHaveBeenLastCalledWith("pane", "connected");
    expect(write).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(write).toHaveBeenCalledExactlyOnceWith(newPending);
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});

it.each(["ssh", "local"] as const)("answers OSC 7501 before renderer DA replies in a background, dialog-covered %s terminal", async (protocol) => {
  const callbacks = listenToTerminal();
  const sessionId = protocol === "ssh" ? "backend" : "local-test";
  mocks.invoke.mockImplementation(async command => command === `${protocol}_connect` ? sessionId : undefined);
  const session = protocol === "ssh" ? props.session : { id: "local-pane", server: LOCAL_SHELL };
  const view = render(<TerminalView {...props} session={session} active={false} inputEnabled={false} />);
  await settle();
  const data = callbacks.get(`${protocol}://${sessionId}/data`)!;
  finishShellInitialization(data);
  const terminal = mocks.instances[0];
  terminal.write.mockImplementation((text: string) => {
    if (text.includes("\x1b[c")) terminal.data("\x1b[?1;2c");
  });
  mocks.invoke.mockClear();
  let finishProbe!: () => void;
  mocks.invoke.mockImplementation((command, args) => {
    if (command === `${protocol}_write` && args.data === PROGRAM_STATUS_REPLY) {
      return new Promise<void>(resolve => { finishProbe = resolve; });
    }
    return Promise.resolve();
  });
  await act(async () => data({ payload: `${statusOsc("?")}\x1b[c` }));
  expect(mocks.invoke.mock.calls.filter(([command]) => command.endsWith("_write"))).toEqual([
    [`${protocol}_write`, { sessionId, data: PROGRAM_STATUS_REPLY }],
  ]);
  await act(async () => finishProbe());
  expect(mocks.invoke.mock.calls.filter(([command]) => command.endsWith("_write"))).toEqual([
    [`${protocol}_write`, { sessionId, data: PROGRAM_STATUS_REPLY }],
    [`${protocol}_write`, { sessionId, data: "\x1b[?1;2c" }],
  ]);
  view.unmount();
});

it.each(["ssh", "local"] as const)("retains completed OSC 7501 results but drops active records when the %s PTY exits", async (protocol) => {
  const callbacks = listenToTerminal();
  const sessionId = protocol === "ssh" ? "backend" : "local-test";
  mocks.invoke.mockImplementation(async command => command === `${protocol}_connect` ? sessionId : undefined);
  const session = protocol === "ssh" ? props.session : { id: "local-pane", server: LOCAL_SHELL };
  const view = render(<TerminalView {...props} session={session} active={false} />);
  await settle();
  const data = callbacks.get(`${protocol}://${sessionId}/data`)!;
  act(() => data({ payload: ["working", "blocked", "done", "error"].map(state => statusOsc(`state=${state}:id=${state}:app=cargo`)).join("") }));
  expect(taskSnapshot().filter(task => task.protocol === "osc7501")).toHaveLength(4);
  act(() => callbacks.get(`${protocol}://${sessionId}/exit`)!({ payload: 0 }));
  expect(taskSnapshot().filter(task => task.protocol === "osc7501").map(task => task.programState).sort()).toEqual(["done", "error"]);
  expect(taskSnapshot().filter(task => task.protocol === "osc7501").every(task => task.unread)).toBe(true);
  expect(screen.getByRole("button", { name: /点此重连/ })).toBeTruthy();
  view.unmount();
});

it("retains only completed OSC 7501 results when initialization fails after output listeners are registered", async () => {
  const callbacks = listenToTerminal();
  mocks.invoke.mockImplementation(async command => {
    if (command === "ssh_connect") return "backend";
    if (command === "ssh_start") {
      const data = callbacks.get("ssh://backend/data");
      expect(data).toBeTypeOf("function");
      data!({ payload: `${statusOsc("state=working:id=active:app=cargo")}${statusOsc("state=done:id=finished:app=cargo")}` });
      throw new Error("PTY startup failed");
    }
  });
  const view = render(<TerminalView {...props} active={false} />);
  await settle();
  expect(mocks.invoke).toHaveBeenCalledWith("ssh_disconnect", { sessionId: "backend" });
  expect(mocks.instances[0].write.mock.calls.flat().join("")).toContain("初始化终端失败");
  expect(taskSnapshot().filter(task => task.protocol === "osc7501")).toMatchObject([
    { recordId: "finished", programState: "done", unread: true },
  ]);
  expect(taskSnapshot().filter(task => task.protocol === "osc7501")).toHaveLength(1);
  expect(screen.getByRole("button", { name: /点此重连/ })).toBeTruthy();
  view.unmount();
});

it("clears old OSC 7501 results and partial sequences when reconnecting to a new PTY", async () => {
  const callbacks = listenToTerminal();
  let connections = 0;
  mocks.invoke.mockImplementation(async command => command === "ssh_connect" ? `backend-${++connections}` : undefined);
  const view = render(<TerminalView {...props} />);
  await settle();
  const oldData = callbacks.get("ssh://backend-1/data")!;
  act(() => oldData({ payload: `${statusOsc("state=done:id=old")}\x1b]7501;state=blocked:id=fragment` }));
  act(() => callbacks.get("ssh://backend-1/exit")!({ payload: 0 }));
  expect(taskSnapshot().filter(task => task.protocol === "osc7501")).toMatchObject([{ recordId: "old", programState: "done" }]);
  fireEvent.click(screen.getByRole("button", { name: /点此重连/ }));
  await settle();
  expect(taskSnapshot().filter(task => task.protocol === "osc7501")).toHaveLength(0);
  const newData = callbacks.get("ssh://backend-2/data")!;
  act(() => newData({ payload: "\x07" }));
  act(() => oldData({ payload: statusOsc("state=error:id=late-old-event") }));
  expect(taskSnapshot().filter(task => task.protocol === "osc7501")).toHaveLength(0);
  act(() => newData({ payload: statusOsc("state=working:id=new") }));
  expect(taskSnapshot().filter(task => task.protocol === "osc7501")).toMatchObject([{ recordId: "new", programState: "working" }]);
  view.unmount();
});

it("accepts tmux passthrough reports at client scope without sending probe replies into an unknown pane", async () => {
  const callbacks = listenToTerminal();
  const session = { ...props.session, tmux: { id: "$2", created: 123, name: "work" } };
  const view = render(<TerminalView {...props} session={session} active={false} />);
  await settle();
  mocks.invoke.mockClear();
  // tmux has already removed its DCS wrapper from the outer PTY output.
  await act(async () => callbacks.get("ssh://backend/data")!({ payload: `${statusOsc("?")}${statusOsc("state=blocked:kind=permission:app=terraform")}` }));
  expect(mocks.invoke.mock.calls.filter(([command]) => command === "ssh_write")).toHaveLength(0);
  expect(taskSnapshot().filter(task => task.protocol === "osc7501")).toMatchObject([{
    sourcePaneId: "pane", protocolScope: "tmux-client", programState: "blocked", kind: "permission", app: "terraform", unread: true,
  }]);
  view.unmount();
});

it("acknowledges an OSC 7501 completion when the user returns and presses a key", async () => {
  const callbacks = listenToTerminal();
  const view = render(<TerminalView {...props} active={false} />);
  await settle();
  act(() => callbacks.get("ssh://backend/data")!({ payload: statusOsc("state=done:app=cargo") }));
  expect(taskSnapshot().find(task => task.protocol === "osc7501")?.unread).toBe(true);
  view.rerender(<TerminalView {...props} />);
  await settle();
  // A new completion while focus remains on the same pane also needs a key acknowledgement.
  const windowFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  act(() => callbacks.get("ssh://backend/data")!({ payload: statusOsc("state=error:app=cargo") }));
  windowFocus.mockRestore();
  expect(taskSnapshot().find(task => task.protocol === "osc7501")?.unread).toBe(true);
  fireEvent.keyDown(screen.getByLabelText("Terminal input"), { key: "a" });
  expect(taskSnapshot().find(task => task.protocol === "osc7501")).toMatchObject({ programState: "error", unread: false });
  view.unmount();
});

it("does not restart an SSH session when only focus changes", async () => {
  const view = render(<TerminalView {...props} />);
  await settle();
  view.rerender(<TerminalView {...props} active={false} />);
  view.rerender(<TerminalView {...props} />);
  await settle();
  expect(
    mocks.invoke.mock.calls.filter(([command]) => command === "ssh_connect"),
  ).toHaveLength(1);
});

it("shows connecting only as transient UI, never in terminal history", async () => {
  let connected!: (value: string) => void;
  mocks.invoke.mockImplementation((command: string) =>
    command === "ssh_connect"
      ? new Promise<string>((resolve) => {
          connected = resolve;
        })
      : Promise.resolve(),
  );
  render(<TerminalView {...props} />);
  await settle();
  expect(screen.getByRole("status").textContent).toContain("正在连接");
  await act(async () => connected("backend"));
  expect(screen.queryByRole("status")).toBeNull();
  expect(mocks.instances[0].write.mock.calls.flat().join("")).not.toContain(
    "正在连接",
  );
});

it("subscribes to output before injecting the directory hook", async () => {
  let output: ((event: { payload: string }) => void) | undefined;
  mocks.listen.mockImplementation(
    async (event: string, callback: typeof output) => {
      if (event.endsWith("/data")) output = callback;
      return () => {};
    },
  );
  let subscribedAtWrite = false;
  mocks.invoke.mockImplementation(
    async (command: string, args?: { data: string }) => {
      if (command === "ssh_connect") return "backend";
      if (command === "ssh_write" && args?.data.includes("__dssh_osc7")) {
        subscribedAtWrite = Boolean(output);
        const marker = args.data.match(/dssh-init-[a-f0-9-]+/)?.[0];
        output?.({
          payload:
            args.data.replace(/.{95}/g, "$&\r\n") +
            `\x1b]1337;${marker}\x07` +
            "ready$ ",
        });
      }
    },
  );
  render(<TerminalView {...props} />);
  await settle();
  expect(subscribedAtWrite).toBe(true);
  const visible = mocks.instances[0].write.mock.calls.flat().join("");
  expect(visible).not.toContain("__dssh_osc7");
  expect(visible).toContain("ready$ ");
});

it("restores an ordinary shell directory after the echo marker and reports its cwd", async () => {
  render(<TerminalView {...props} session={{ ...props.session, restoreCwd: "/repo/中文 folder" }} />);
  await settle();
  const command = mocks.invoke.mock.calls.find(c => c[0] === "ssh_write")?.[1].data;
  expect(command).toContain("cd -- '/repo/中文 folder'");
  expect(command).toContain("export DSSH_PANE_ID='pane' DSSH_CONNECTION_ID='backend'");
  expect(command.indexOf("dssh-init-")).toBeLessThan(command.indexOf("cd --"));
  expect(command.endsWith("; __dssh_osc7\r")).toBe(true);
});

it("starts tmux only after subscribing and never types a shell hook into its pane", async () => {
  const tmux = { id: "$2", created: 123, name: "work" };
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "ssh_connect") return "backend";
    if (command === "ssh_start")
      expect(mocks.listen.mock.calls.map((c) => c[0])).toEqual([
        "ssh://backend/exit",
        "ssh://backend/data",
      ]);
  });
  render(<TerminalView {...props} session={{ ...props.session, tmux, restoreCwd: "/repo" }} />);
  await settle();
  expect(mocks.invoke).toHaveBeenCalledWith(
    "ssh_connect",
    expect.objectContaining({
      params: expect.objectContaining({ tmux: { id: "$2", created: 123 } }),
    }),
  );
  expect(
    mocks.invoke.mock.calls.filter((c) => c[0] === "ssh_write"),
  ).toHaveLength(0);
  expect(screen.queryByRole("status")).toBeNull();
});
it("reattaches the same tmux identity on manual reconnect without shell injection", async () => {
  let exit!: (event: { payload: number }) => void;
  mocks.listen.mockImplementation(
    async (name: string, handler: typeof exit) => {
      if (name.endsWith("/exit")) exit = handler;
      return () => {};
    },
  );
  render(
    <TerminalView
      {...props}
      session={{
        ...props.session,
        tmux: { id: "$2", created: 123, name: "work" },
        tmuxWorkdir: "/repo/member",
      }}
    />,
  );
  await settle();
  act(() => exit({ payload: 0 }));
  fireEvent.click(screen.getByRole("button", { name: /点此重连/ }));
  await settle();
  const calls = mocks.invoke.mock.calls.filter((c) => c[0] === "ssh_connect");
  expect(calls).toHaveLength(2);
  expect(calls[1][1].params.tmux).toEqual({ id: "$2", created: 123 });
  expect(calls[0][1].params.tmuxWorkdir).toBe("/repo/member");
  expect(calls[1][1].params.tmuxWorkdir).toBe("/repo/member");
  expect(
    mocks.invoke.mock.calls.filter((c) => c[0] === "ssh_write"),
  ).toHaveLength(0);
});

it("keeps an unavailable restored tmux target disconnected without falling back to a shell", async () => {
  mocks.invoke.mockRejectedValue(new Error("tmux session no longer exists"));
  render(<TerminalView {...props} session={{ ...props.session, tmux: { id: "$2", created: 123, name: "work" }, restoreCwd: "/repo" }} />);
  await settle();
  expect(screen.getByRole("button", { name: /点此重连/ })).toBeTruthy();
  expect(mocks.invoke.mock.calls.filter(c => c[0] === "ssh_connect")).toHaveLength(1);
  expect(mocks.invoke.mock.calls.some(c => c[0] === "ssh_write")).toBe(false);
});

it("uses the latest observed cwd when a restored ordinary shell reconnects", async () => {
  const callbacks = new Map<string, (event: { payload: any }) => void>();
  mocks.listen.mockImplementation(async (event: string, callback: (event: { payload: any }) => void) => {
    callbacks.set(event, callback);
    return () => {};
  });
  render(<TerminalView {...props} session={{ ...props.session, restoreCwd: "/old" }} />);
  await settle();
  const command = mocks.invoke.mock.calls.find(c => c[0] === "ssh_write")![1].data;
  const marker = command.match(/dssh-init-[a-f0-9-]+/)![0];
  act(() => callbacks.get("ssh://backend/data")!({ payload: `\x1b]1337;${marker}\x07\x1b]7;file://host/new\x07` }));
  act(() => callbacks.get("ssh://backend/exit")!({ payload: 0 }));
  fireEvent.click(screen.getByRole("button", { name: /点此重连/ }));
  await settle();
  expect(mocks.invoke.mock.calls.filter(c => c[0] === "ssh_write").at(-1)![1].data).toContain("cd -- '/new'");
});

it("automatically recovers network loss but does not reattach after an intentional detach", async () => {
  let exit!: (event: { payload: number }) => void;
  mocks.listen.mockImplementation(
    async (name: string, handler: typeof exit) => {
      if (name.endsWith("/exit")) exit = handler;
      return () => {};
    },
  );
  const view = render(
    <TerminalView
      {...props}
      session={{
        ...props.session,
        tmux: { id: "$2", created: 123, name: "work" },
      }}
    />,
  );
  await settle();
  vi.useFakeTimers();
  try {
    act(() => exit({ payload: -1 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(
      mocks.invoke.mock.calls.filter((c) => c[0] === "ssh_connect"),
    ).toHaveLength(2);
    act(() => exit({ payload: 0 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16000);
    });
    expect(
      mocks.invoke.mock.calls.filter((c) => c[0] === "ssh_connect"),
    ).toHaveLength(2);
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});

it("uploads copied local files on Ctrl+V and quotes paths without executing them", async () => {
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "ssh_connect") return "backend";
    if (command === "clipboard_file_paths") return ["C:\\报告.pdf", "C:\\data.csv"];
    if (command === "sftp_clipboard_upload") return ["/home/demo/报告.pdf", "/home/demo/a'$(id).csv"];
  });
  render(<TerminalView {...props} />); await settle();
  fireEvent.keyDown(screen.getByLabelText("Terminal input"), { key: "v", ctrlKey: true });
  await settle();
  expect(mocks.invoke).toHaveBeenCalledWith("sftp_clipboard_upload", { sessionId: "backend", paths: ["C:\\报告.pdf", "C:\\data.csv"] });
  expect(mocks.instances[0].pastedData).toHaveBeenCalledWith("'/home/demo/报告.pdf' '/home/demo/a'\"'\"'$(id).csv' ");
});

it("leaves Command+V to the native paste event and sends its text once", async () => {
  const read = vi.fn().mockRejectedValue(new Error("NotAllowedError"));
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { read } });
  const view = render(<TerminalView {...props} />);
  await settle();
  try {
    const input = screen.getByLabelText("Terminal input");
    expect(fireEvent.keyDown(input, { key: "v", code: "KeyV", metaKey: true })).toBe(true);
    fireEvent.paste(input, { clipboardData: { files: [], items: [] } });
    await settle();
    expect(read).not.toHaveBeenCalled();
    expect(mocks.invoke.mock.calls.filter(([command, args]) =>
      command === "ssh_write" && args.data === "pasted text")).toHaveLength(1);
  } finally {
    view.unmount();
    Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("starts clipboard reads before native IPC and falls back from image reads to text", async () => {
  const read = vi.fn().mockRejectedValue(new Error("NotAllowedError"));
  const readText = vi.fn().mockResolvedValue("Mac clipboard text");
  let finishPaths!: (paths: string[]) => void;
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "ssh_connect") return "backend";
    if (command === "clipboard_file_paths") return new Promise<string[]>((resolve) => { finishPaths = resolve; });
  });
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { read, readText } });
  const view = render(<TerminalView {...props} />);
  await settle();
  try {
    fireEvent.keyDown(screen.getByLabelText("Terminal input"), { key: "v", ctrlKey: true });
    expect(read).toHaveBeenCalledTimes(1);
    expect(readText).toHaveBeenCalledTimes(1);
    await act(async () => { finishPaths([]); });
    expect(mocks.instances[0].pastedData).toHaveBeenCalledExactlyOnceWith("Mac clipboard text");
  } finally {
    view.unmount();
    Reflect.deleteProperty(navigator, "clipboard");
  }
});

it.each(["MacIntel", "Linux x86_64"])("pastes %s event text even when clipboard APIs and native file lookup fail", async (os) => {
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue(os);
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "ssh_connect") return "backend";
    if (command === "clipboard_file_paths") throw new Error("Clipboard busy");
  });
  const view = render(<TerminalView {...props} />);
  await settle();
  try {
    fireEvent.paste(screen.getByLabelText("Terminal input"), {
      clipboardData: { files: [], items: [], getData: () => "中文 text\nsecond line" },
    });
    await settle();
    expect(mocks.instances[0].pastedData).toHaveBeenCalledExactlyOnceWith("中文 text\nsecond line");
    expect(mocks.invoke.mock.calls.some(([command, args]) => command === "ssh_write" && args.data === "pasted text")).toBe(false);
  } finally { view.unmount(); platform.mockRestore(); }
});

it("preserves Linux native paste shortcuts when browser clipboard reads are denied", async () => {
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  const readText = vi.fn().mockRejectedValue(new Error("NotAllowedError"));
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText } });
  const view = render(<TerminalView {...props} />);
  await settle();
  try {
    const input = screen.getByLabelText("Terminal input");
    for (const shiftKey of [false, true]) {
      expect(fireEvent.keyDown(input, { key: "v", code: "KeyV", ctrlKey: true, shiftKey })).toBe(true);
    }
    fireEvent.paste(input, { clipboardData: { files: [], items: [], getData: () => "中文\ntext" } });
    await settle();
    expect(readText).not.toHaveBeenCalled();
    expect(mocks.instances[0].pastedData).toHaveBeenCalledExactlyOnceWith("中文\ntext");
  } finally {
    view.unmount();
    platform.mockRestore();
    Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("uses the Linux native paste command from the context menu", async () => {
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  const original = Object.getOwnPropertyDescriptor(document, "execCommand");
  const execCommand = vi.fn(() => {
    fireEvent.paste(screen.getByLabelText("Terminal input"), {
      clipboardData: { files: [], items: [], getData: () => "系统剪贴板" },
    });
    return true;
  });
  Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
  const view = render(<TerminalView {...props} />);
  await settle();
  try {
    fireEvent.contextMenu(screen.getByLabelText("Terminal input"));
    fireEvent.click(screen.getByRole("menuitem", { name: "粘贴" }));
    await settle();
    expect(execCommand).toHaveBeenCalledWith("paste");
    expect(mocks.instances[0].pastedData).toHaveBeenCalledExactlyOnceWith("系统剪贴板");
  } finally {
    view.unmount();
    platform.mockRestore();
    if (original) Object.defineProperty(document, "execCommand", original);
    else Reflect.deleteProperty(document, "execCommand");
  }
});

it("uploads a Mac screenshot from its native paste event without reading the browser clipboard", async () => {
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  const png = { type: "image/png", size: 4, arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer };
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "ssh_connect") return "backend";
    if (command === "clipboard_file_paths") return [];
    if (command === "sftp_clipboard_image") return "/tmp/screenshot.png";
  });
  const view = render(<TerminalView {...props} />);
  await settle();
  try {
    fireEvent.paste(screen.getByLabelText("Terminal input"), {
      clipboardData: { files: [png], items: [{ type: "image/png", getAsFile: () => png }], getData: () => "" },
    });
    await settle();
    expect(mocks.invoke).toHaveBeenCalledWith("sftp_clipboard_image", { sessionId: "backend", data: [137, 80, 78, 71] });
    expect(mocks.instances[0].pastedData).toHaveBeenCalledExactlyOnceWith('"/tmp/screenshot.png" ');
  } finally { view.unmount(); platform.mockRestore(); }
});

it("uploads Finder paths hidden from the Mac paste event instead of pasting filenames", async () => {
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "ssh_connect") return "backend";
    if (command === "clipboard_file_paths") return ["/Users/demo/报告.pdf", "/Users/demo/project"];
    if (command === "sftp_clipboard_upload") return ["/tmp/报告.pdf", "/tmp/project"];
  });
  const view = render(<TerminalView {...props} />);
  await settle();
  try {
    fireEvent.paste(screen.getByLabelText("Terminal input"), {
      clipboardData: { files: [], items: [], getData: () => "报告.pdf\nproject" },
    });
    await settle();
    expect(mocks.invoke).toHaveBeenCalledWith("sftp_clipboard_upload", {
      sessionId: "backend", paths: ["/Users/demo/报告.pdf", "/Users/demo/project"],
    });
    expect(mocks.instances[0].pastedData).toHaveBeenCalledExactlyOnceWith("'/tmp/报告.pdf' '/tmp/project' ");
  } finally { view.unmount(); platform.mockRestore(); }
});

it("uploads non-image paste files instead of sending clipboard text to the terminal", async () => {
  mocks.invoke.mockImplementation(async (command: string) => command === "ssh_connect" ? "backend" : command === "sftp_clipboard_file" ? "/home/demo/report.pdf" : undefined);
  render(<TerminalView {...props} />); await settle();
  const file = { name: "report.pdf", type: "application/pdf", size: 3, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
  fireEvent.paste(screen.getByLabelText("Terminal input"), { clipboardData: { files: [file], items: [] } });
  await settle();
  expect(mocks.invoke).toHaveBeenCalledWith("sftp_clipboard_file", { sessionId: "backend", name: "report.pdf", data: [1, 2, 3] });
  expect(mocks.instances[0].pastedData).toHaveBeenCalledWith("'/home/demo/report.pdf' ");
  expect(mocks.invoke.mock.calls.some(([command, args]) => command === "ssh_write" && args.data === "pasted text")).toBe(false);
});

it("does not insert uploaded file paths after the terminal becomes inactive", async () => {
  let finish!: (paths: string[]) => void;
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "ssh_connect") return "backend";
    if (command === "clipboard_file_paths") return ["C:\\data.csv"];
    if (command === "sftp_clipboard_upload") return new Promise<string[]>((resolve) => { finish = resolve; });
  });
  const view = render(<TerminalView {...props} />); await settle();
  fireEvent.keyDown(screen.getByLabelText("Terminal input"), { key: "v", ctrlKey: true });
  await settle();
  view.rerender(<TerminalView {...props} active={false} />);
  await act(async () => finish(["/home/demo/data.csv"]));
  expect(mocks.instances[0].pastedData).not.toHaveBeenCalled();
});

it("uploads a clipboard screenshot and inserts only its remote path", async () => {
  const png = {size:8,arrayBuffer:async()=>new Uint8Array([137,80,78,71,13,10,26,10]).buffer};
  const remotePath = "/home/demo/.cache/dssh/clipboard/image-0123456789abcdef0123456789abcdef/screenshot.png";
  Object.defineProperty(navigator,"clipboard",{configurable:true,value:{read:vi.fn().mockResolvedValue([{types:["image/png"],getType:async()=>png}])}});
  mocks.invoke.mockImplementation(async(command:string)=>command === "ssh_connect" ? "backend" : command === "sftp_clipboard_image" ? remotePath : undefined);
  const view=render(<TerminalView {...props}/>); await settle();
  fireEvent.contextMenu(view.container.querySelector("canvas")!);
  fireEvent.click(screen.getByRole("menuitem",{name:"粘贴截图（上传到远程）"})); await settle();
  expect(mocks.invoke).toHaveBeenCalledWith("sftp_clipboard_image",{sessionId:"backend",data:[137,80,78,71,13,10,26,10]});
  expect(mocks.instances[0].pastedData).toHaveBeenCalledWith(`"${remotePath}" `);
  Reflect.deleteProperty(navigator,"clipboard");
});

it("copies the latest tmux buffer to the local clipboard on an explicit menu action",async()=>{
 const writeText=vi.fn().mockResolvedValue(undefined);
 Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText}});
 mocks.invoke.mockImplementation(async(command:string)=>command === "ssh_connect" ? "backend" : command === "tmux_copy_buffer" ? "中文 buffer\n" : undefined);
 const view=render(<TerminalView {...props}/>);await settle();
 fireEvent.contextMenu(view.container.querySelector("canvas")!);
 fireEvent.click(screen.getByRole("menuitem",{name:"复制 tmux 最近内容到本机"}));await settle();
 expect(mocks.invoke).toHaveBeenCalledWith("tmux_copy_buffer",{sessionId:"backend"});
 expect(writeText).toHaveBeenCalledWith("中文 buffer\n");
 Reflect.deleteProperty(navigator,"clipboard");
});

it("Ctrl Shift C fetches tmux text only when no local selection exists",async()=>{
 const writeText=vi.fn().mockResolvedValue(undefined);
 Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText}});
 mocks.invoke.mockImplementation(async(command:string)=>command === "ssh_connect" ? "backend" : command === "tmux_copy_buffer" ? "remote selection" : undefined);
 const view=render(<TerminalView {...props}/>);await settle();
 mocks.instances[0].getSelection.mockReturnValue("");
 fireEvent.keyDown(view.container.querySelector("canvas")!,{key:"C",ctrlKey:true,shiftKey:true});await settle();
 expect(writeText).toHaveBeenCalledWith("remote selection");
 Reflect.deleteProperty(navigator,"clipboard");
});

/** Gives the mocked terminal one OSC 8 link on row 0, columns 2-5, in 10x20 cells. */
const addHiddenLink = (terminal: any, href: string) => {
  terminal.element = terminal.root;
  terminal.renderer = { charWidth: 10, charHeight: 20 };
  terminal.wasmTerm = {
    getHyperlinkUri: (row: number, col: number) => row === 0 && col >= 2 && col <= 5 ? href : null,
    getScrollbackHyperlinkUri: () => null,
    getScrollbackLength: () => 0,
    getCursor: () => null,
  };
};
const onLink = { clientX: 35, clientY: 10 };
const offLink = { clientX: 75, clientY: 10 };

const renderWithClipboard = async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const view = render(<TerminalView {...props} />);
  await settle();
  mocks.instances[0].getSelection.mockReturnValue("");
  return { writeText, canvas: view.container.querySelector("canvas")! };
};

it("copies the address of a hidden link from the context menu, fixed at click time", async () => {
  const { writeText, canvas } = await renderWithClipboard();
  addHiddenLink(mocks.instances[0], "https://example.com/hidden?a=1");
  fireEvent.contextMenu(canvas, onLink);
  expect(screen.getByRole("menuitem", { name: "在浏览器中打开" })).toBeTruthy();
  fireEvent.mouseMove(canvas, offLink);
  fireEvent.click(screen.getByRole("menuitem", { name: "复制链接" }));
  await settle();
  expect(writeText).toHaveBeenCalledExactlyOnceWith("https://example.com/hidden?a=1");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(screen.getByText("已复制到本机剪贴板，可直接 Ctrl+V 粘贴。")).toBeTruthy();
  Reflect.deleteProperty(navigator, "clipboard");
});

it("copies a visible address from the context menu, and a hidden link wins over it", async () => {
  const { writeText, canvas } = await renderWithClipboard();
  const terminal = mocks.instances[0];
  const visible = "https://example.com/visible";
  terminal.buffer = { active: { length: 1, getLine: () => ({
    length: visible.length,
    isWrapped: false,
    translateToString: () => visible,
    getCell: (x: number) => ({ getChars: () => visible[x], getWidth: () => 1, getCodepoint: () => visible.charCodeAt(x), getHyperlinkId: () => 0 }),
  }) } };
  const provider = terminal.providers.at(-2);
  let links: any[] = [];
  provider.provideLinks(0, (found: any[]) => { links = found; });
  expect(links).toHaveLength(1);
  act(() => links[0].hover(true));
  fireEvent.contextMenu(canvas, offLink);
  fireEvent.click(screen.getByRole("menuitem", { name: "复制链接" }));
  await settle();
  expect(writeText).toHaveBeenLastCalledWith(visible);

  addHiddenLink(terminal, "https://example.com/hidden");
  act(() => links[0].hover(true));
  fireEvent.contextMenu(canvas, onLink);
  fireEvent.click(screen.getByRole("menuitem", { name: "复制链接" }));
  await settle();
  expect(writeText).toHaveBeenLastCalledWith("https://example.com/hidden");
  Reflect.deleteProperty(navigator, "clipboard");
});

it("offers no link entry without a link, even for a selected address", async () => {
  const { canvas } = await renderWithClipboard();
  addHiddenLink(mocks.instances[0], "https://example.com/hidden");
  mocks.instances[0].getSelection.mockReturnValue("https://example.com/selected");
  fireEvent.contextMenu(canvas, offLink);
  expect(screen.getByRole("menuitem", { name: "在浏览器中打开" })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "复制链接" })).toBeNull();
  Reflect.deleteProperty(navigator, "clipboard");
});

it("keeps the right button from the program only on a hidden link", async () => {
  render(<TerminalView {...props} />);
  await settle();
  const terminal = mocks.instances[0];
  addHiddenLink(terminal, "https://example.com/hidden");
  const suppressed = (init: MouseEventInit) => terminal.options.suppressMouseReport(new MouseEvent("mousedown", init));
  expect(suppressed({ button: 2, ...onLink })).toBe(true);
  expect(suppressed({ button: 2, ...offLink })).toBe(false);
  expect(suppressed({ button: 0, ...onLink })).toBe(false);
});

it("lets the terminal registry fill the input only while connected and input is enabled", async () => {
  mocks.invoke.mockImplementation(async (command: string) =>
    command === "ssh_connect" || command === "tab_connect" ? "backend" : undefined);
  const view = render(<TerminalView {...props} />);
  expect(insertIntoTerminal("pane", "early")).toBe(false);
  await settle();
  const paste = mocks.instances[0].pastedData;
  paste.mockClear();
  expect(insertIntoTerminal("other", "x")).toBe(false);
  expect(insertIntoTerminal("pane", "reply")).toBe(true);
  expect(paste.mock.calls).toEqual([["reply"]]);
  view.rerender(<TerminalView {...props} inputEnabled={false} />);
  expect(insertIntoTerminal("pane", "blocked")).toBe(false);
  view.rerender(<TerminalView {...props} active={false} />);
  expect(insertIntoTerminal("pane", "blocked")).toBe(false);
  expect(paste).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(insertIntoTerminal("pane", "gone")).toBe(false);
});
