/** App, TerminalView and the real ghostty-web key encoder together. */
import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import App from "../src/App";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), terminals: 0 }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {}, close: vi.fn() }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../src/components/MonitorBar", () => ({ default: () => null }));
vi.mock("ghostty-web/ghostty-vt.wasm?url", () => ({ default: "test.wasm" }));
vi.mock("ghostty-web", async (importActual) => {
  const actual = await importActual<typeof import("ghostty-web")>();
  let ghostty: Awaited<ReturnType<typeof actual.Ghostty.load>>;
  return {
    init: async () => { ghostty = await actual.Ghostty.load("http://test.invalid/ghostty-vt.wasm"); },
    FitAddon: class { observeResize() {} fit() {} },
    Terminal: class {
      cols = 80;
      rows = 24;
      data?: (text: string) => void;
      input?: InstanceType<typeof actual.InputHandler>;
      constructor(public options: unknown) { mocks.terminals++; }
      open(root: HTMLElement) {
        root.innerHTML = '<textarea aria-label="Terminal input"></textarea><canvas></canvas>';
        this.input = new actual.InputHandler(ghostty, root, (text) => this.data?.(text), () => {});
      }
      attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) {
        this.input!.setCustomKeyEventHandler(handler);
      }
      onData(callback: (text: string) => void) { this.data = callback; return { dispose() {} }; }
      onResize() { return { dispose() {} }; }
      onRender() { return { dispose() {} }; }
      onScroll() { return { dispose() {} }; }
      focus() {}
      loadAddon() {}
      registerLinkProvider() {}
      attachCustomWheelEventHandler() {}
      getMode() { return false; }
      getSelection() { return ""; }
      hasMouseTracking() { return false; }
      scrollToBottom() {}
      write() {}
      paste() {}
      dispose() { this.input?.dispose(); }
    },
  };
});

it("sends Ctrl+B to the terminal until it is assigned, without recreating the terminal", async () => {
  const wasm = readFileSync(`${process.cwd()}/../../vendor/ghostty-web/ghostty-vt.wasm`);
  vi.stubGlobal("fetch", async () => new Response(wasm, { headers: { "content-type": "application/wasm" } }));
  mocks.invoke.mockImplementation(async (command: string) =>
    command === "local_connect" ? "local-test" : command === "servers_list" ? [] : undefined);
  const view = render(<App />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "打开本地终端" }));
  await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("local_start", expect.anything()));

  const press = async (init: KeyboardEventInit) => {
    mocks.invoke.mockClear();
    await act(async () => { fireEvent.keyDown(screen.getByLabelText("Terminal input"), init); });
    return mocks.invoke.mock.calls.filter(([command]) => command === "local_write").map(([, args]) => args.data);
  };
  const ctrlB = { key: "b", code: "KeyB", ctrlKey: true };
  const leftOpen = () => view.container.querySelector('.icon-rail-left [aria-pressed="true"]') !== null;
  const openShortcuts = () => {
    fireEvent.click(screen.getByTitle("设置"));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "快捷键" }), { button: 0 });
  };
  const done = () => fireEvent.click(screen.getByRole("button", { name: "完成" }));

  const open = leftOpen();
  expect(await press(ctrlB)).toEqual(["\x02"]);
  expect(await press({ key: "w", code: "KeyW", ctrlKey: true })).toEqual(["\x17"]);
  expect(await press({ key: "t", code: "KeyT", ctrlKey: true })).toEqual(["\x14"]);
  expect(await press({ key: "Tab", code: "Tab", ctrlKey: true })).toEqual(["\x1b[27;5;9~"]);
  expect(await press({ key: "1", code: "Digit1", ctrlKey: true })).toEqual(["1"]);
  expect(leftOpen()).toBe(open);

  openShortcuts();
  fireEvent.click(screen.getByRole("button", { name: "显示或隐藏左侧栏：未设置" }));
  fireEvent.keyDown(document.activeElement!, ctrlB);
  done();
  expect(await press(ctrlB)).toEqual([]);
  expect(leftOpen()).toBe(!open);

  openShortcuts();
  fireEvent.click(screen.getByRole("button", { name: "清除“显示或隐藏左侧栏”的快捷键" }));
  done();
  expect(await press(ctrlB)).toEqual(["\x02"]);
  expect(mocks.terminals).toBe(1);
});
