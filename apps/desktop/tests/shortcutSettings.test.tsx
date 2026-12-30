import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import SettingsModal from "../src/components/SettingsModal";
import { defaultSettings } from "../src/store";
import type { AppSettings } from "../src/types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));

function setup(initial: Partial<AppSettings> = {}) {
  const onClose = vi.fn();
  const saved: AppSettings[] = [];
  function Harness() {
    const [settings, setSettings] = useState({ ...defaultSettings(), ...initial });
    return <SettingsModal settings={settings} onClose={onClose}
      onChange={(next) => { saved.push(next); setSettings(next); }}/>;
  }
  render(<Harness />);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "快捷键" }), { button: 0 });
  const row = (id: string) => document.querySelector(`[data-shortcut-row="${id}"]`)!;
  const button = (id: string) => row(id).querySelector("button")!;
  const record = (id: string, init?: KeyboardEventInit) => {
    fireEvent.click(button(id));
    if (init) fireEvent.keyDown(document.activeElement!, init);
  };
  return { onClose, saved, row, button, record };
}

it("shows every action unassigned and records a combination", () => {
  const ui = setup();
  expect(screen.getAllByText("未设置")).toHaveLength(7);
  expect(screen.queryByRole("button", { name: /清除/ })).toBeNull();
  ui.record("newTab");
  expect(ui.button("newTab").textContent).toBe("按下组合键…");
  expect(document.activeElement).toBe(ui.button("newTab"));
  fireEvent.keyDown(document.activeElement!, { key: "Control", code: "ControlLeft", ctrlKey: true });
  expect(ui.button("newTab").textContent).toBe("按下组合键…");
  fireEvent.keyDown(document.activeElement!, { key: "b", code: "KeyB", ctrlKey: true, altKey: true });
  expect(ui.saved.at(-1)!.shortcuts).toEqual({ newTab: "Ctrl+Alt+B" });
  expect(ui.button("newTab").textContent).toBe("Ctrl+Alt+B");
  expect(ui.row("newTab").querySelector('[role="status"]')).toBeNull();
  ui.record("switchTab", { key: "2", code: "Digit2", altKey: true });
  expect(ui.button("switchTab").textContent).toBe("Alt+1–9");
});

it("warns that a Ctrl+letter binding takes the key from terminal programs, and clears it", () => {
  const ui = setup();
  ui.record("toggleLeftSidebar", { key: "b", code: "KeyB", ctrlKey: true });
  expect(ui.row("toggleLeftSidebar").textContent).toContain("终端里的程序将收不到 Ctrl+B");
  fireEvent.click(screen.getByRole("button", { name: "清除“显示或隐藏左侧栏”的快捷键" }));
  expect(ui.saved.at(-1)!.shortcuts).toEqual({});
  expect(ui.button("toggleLeftSidebar").textContent).toBe("未设置");
  expect(ui.row("toggleLeftSidebar").textContent).not.toContain("收不到");
});

it("keeps the old state on conflicts, reserved and unusable keys", () => {
  const ui = setup({ shortcuts: { newTab: "Ctrl+Alt+T" } });
  ui.record("closePane", { key: "t", code: "KeyT", ctrlKey: true, altKey: true });
  expect(ui.row("closePane").textContent).toContain("已用于“新建标签”");
  fireEvent.keyDown(document.activeElement!, { key: "c", code: "KeyC", ctrlKey: true });
  expect(ui.row("closePane").textContent).toContain("保留给复制粘贴等系统操作");
  fireEvent.keyDown(document.activeElement!, { key: "x", code: "KeyX" });
  expect(ui.row("closePane").textContent).toContain("需要包含 Ctrl、Alt 或 ⌘，或使用 F1–F12");
  expect(ui.saved).toHaveLength(0);
});

it("cancels recording on Esc without closing the dialog, and on blur", () => {
  const ui = setup();
  ui.record("newTab", { key: "Escape", code: "Escape" });
  expect(ui.button("newTab").textContent).toBe("未设置");
  expect(ui.onClose).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog")).toBeTruthy();
  ui.record("newTab");
  fireEvent.blur(ui.button("newTab"));
  expect(ui.button("newTab").textContent).toBe("未设置");
  fireEvent.keyDown(ui.button("newTab"), { key: "F5", code: "F5" });
  expect(ui.saved).toHaveLength(0);
  // Not recording: Esc closes the dialog as before.
  fireEvent.keyDown(ui.button("newTab"), { key: "Escape", code: "Escape" });
  expect(ui.onClose).toHaveBeenCalled();
});
