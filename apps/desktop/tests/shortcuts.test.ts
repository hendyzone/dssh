import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SHORTCUT_ACTIONS, conflictingAction, matchShortcut, readShortcuts, recordShortcut, shortcutLabel,
} from "../src/lib/shortcuts";
import { defaultSettings, loadSettings } from "../src/store";

const press = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);
const ctrlB = { key: "b", code: "KeyB", ctrlKey: true };

afterEach(() => vi.restoreAllMocks());

describe("defaults", () => {
  it("assign nothing, for new users and for stored settings without shortcuts", () => {
    expect(defaultSettings().shortcuts).toBeUndefined();
    localStorage.setItem("dssh.settings", JSON.stringify({ themeId: "tokyo-night", fontSize: 14 }));
    expect(readShortcuts(loadSettings().shortcuts)).toEqual({});
    for (const init of [ctrlB, { ...ctrlB, altKey: true }, { key: "w", code: "KeyW", metaKey: true },
      { key: "t", code: "KeyT", ctrlKey: true }, { key: "Tab", code: "Tab", ctrlKey: true },
      { key: "1", code: "Digit1", ctrlKey: true }, { key: "F5", code: "F5" }])
      expect(matchShortcut(press(init), loadSettings().shortcuts)).toBeNull();
  });

  it("treats bad stored data as unassigned", () => {
    for (const stored of [null, 3, "Ctrl+B", [], { newTab: 5 }, { newTab: "B" }, { newTab: "Shift+B" },
      { newTab: "Alt+Ctrl+B" }, { newTab: "Ctrl+Ctrl+B" }, { newTab: "Ctrl+" }, { newTab: "Ctrl+Shift" },
      { newTab: "Ctrl+C" }, { newTab: "Meta+Q" }, { switchTab: "Shift" }, { switchTab: "" },
      { switchTab: "Ctrl+1" }, { unknown: "Ctrl+B" }]) {
      expect(readShortcuts(stored)).toEqual({});
      expect(matchShortcut(press(ctrlB), stored)).toBeNull();
    }
    expect(readShortcuts({ newTab: "F5", closePane: "Shift+Meta+W", switchTab: "Ctrl+Alt", nextTab: "Ctrl+Tab" }))
      .toEqual({ newTab: "F5", closePane: "Shift+Meta+W", switchTab: "Ctrl+Alt", nextTab: "Ctrl+Tab" });
  });
});

describe("matching", () => {
  const stored = { toggleLeftSidebar: "Ctrl+B", toggleRightSidebar: "Ctrl+Alt+B", newTab: "F5", switchTab: "Ctrl" };

  it("requires exactly the assigned modifiers", () => {
    expect(matchShortcut(press(ctrlB), stored)).toEqual({ action: "toggleLeftSidebar" });
    expect(matchShortcut(press({ ...ctrlB, altKey: true }), stored)).toEqual({ action: "toggleRightSidebar" });
    expect(matchShortcut(press({ ...ctrlB, shiftKey: true }), stored)).toBeNull();
    expect(matchShortcut(press({ ...ctrlB, metaKey: true }), stored)).toBeNull();
    expect(matchShortcut(press({ key: "b", code: "KeyB" }), stored)).toBeNull();
    expect(matchShortcut(press({ key: "F5", code: "F5" }), stored)).toEqual({ action: "newTab" });
    expect(matchShortcut(press({ key: "F5", code: "F5", ctrlKey: true }), stored)).toBeNull();
  });

  it("never matches while composing or with AltGr", () => {
    expect(matchShortcut(press({ ...ctrlB, isComposing: true }), stored)).toBeNull();
    expect(matchShortcut(press({ ...ctrlB, keyCode: 229 } as KeyboardEventInit), stored)).toBeNull();
    expect(matchShortcut(press({ ...ctrlB, altKey: true, modifierAltGraph: true }), stored)).toBeNull();
  });

  it("follows the layout for ASCII keys and the physical key otherwise", () => {
    const alt = { toggleLeftSidebar: "Alt+B" };
    expect(matchShortcut(press({ key: "∫", code: "KeyB", altKey: true }), alt)).toEqual({ action: "toggleLeftSidebar" });
    // Dvorak: the key labelled B sits where QWERTY has N.
    expect(matchShortcut(press({ key: "b", code: "KeyN", altKey: true }), alt)).toEqual({ action: "toggleLeftSidebar" });
    expect(matchShortcut(press({ key: "x", code: "KeyB", altKey: true }), alt)).toBeNull();
  });

  it("switches to tabs 1-9 with the recorded modifiers", () => {
    expect(matchShortcut(press({ key: "7", code: "Digit7", ctrlKey: true }), stored)).toEqual({ action: "switchTab", tab: 7 });
    expect(matchShortcut(press({ key: "0", code: "Digit0", ctrlKey: true }), stored)).toBeNull();
    expect(matchShortcut(press({ key: "7", code: "Digit7", ctrlKey: true, shiftKey: true }), stored)).toBeNull();
    expect(matchShortcut(press({ key: "!", code: "Digit1", ctrlKey: true, shiftKey: true }), { switchTab: "Ctrl+Shift" }))
      .toEqual({ action: "switchTab", tab: 1 });
  });
});

describe("recording", () => {
  it("waits through modifier keys and rejects unusable or reserved presses", () => {
    expect(recordShortcut("newTab", press({ key: "Control", code: "ControlLeft", ctrlKey: true }))).toBeNull();
    expect(recordShortcut("newTab", press({ key: "Control", code: "CapsLock", ctrlKey: true }))).toBeNull();
    expect(recordShortcut("newTab", press({ key: "b", code: "KeyB" }))).toEqual({ error: "invalid" });
    expect(recordShortcut("switchTab", press({ key: "b", code: "KeyB", ctrlKey: true }))).toEqual({ error: "invalid" });
    expect(recordShortcut("switchTab", press({ key: "3", code: "Digit3", altKey: true }))).toEqual({ binding: "Alt" });
    for (const init of [{ key: "c", ctrlKey: true }, { key: "v", metaKey: true }, { key: "V", ctrlKey: true, shiftKey: true },
      { key: "a", metaKey: true }, { key: "x", metaKey: true }, { key: "z", metaKey: true }, { key: "q", metaKey: true }])
      expect(recordShortcut("newTab", press(init))).toEqual({ error: "reserved" });
  });

  it("finds overlaps, including with the 1-9 tab keys", () => {
    expect(conflictingAction({ newTab: "Ctrl+B" }, "closePane", "Ctrl+B")?.id).toBe("newTab");
    expect(conflictingAction({ newTab: "Ctrl+B" }, "newTab", "Ctrl+B")).toBeUndefined();
    expect(conflictingAction({ newTab: "Ctrl+3" }, "switchTab", "Ctrl")?.id).toBe("newTab");
    expect(conflictingAction({ switchTab: "Ctrl" }, "newTab", "Ctrl+3")?.id).toBe("switchTab");
    expect(conflictingAction({ switchTab: "Ctrl" }, "newTab", "Ctrl+B")).toBeUndefined();
  });

  it("labels the tab range and uses ⌘ only on macOS", () => {
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    expect(shortcutLabel("switchTab", "Ctrl")).toBe("Ctrl+1–9");
    expect(shortcutLabel("newTab", "Meta+T")).toBe("Meta+T");
    platform.mockReturnValue("MacIntel");
    expect(shortcutLabel("newTab", "Meta+T")).toBe("⌘+T");
    expect(SHORTCUT_ACTIONS).toHaveLength(7);
  });
});
