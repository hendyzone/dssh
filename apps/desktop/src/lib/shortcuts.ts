import { isComposingKey } from "./keyboard";

/**
 * The only place that knows app actions and their keys. No action has a default key: whatever
 * the user has not assigned goes to the terminal.
 *
 * A binding is a string such as "Ctrl+Alt+B" or "F5". `switchTab` stores only the modifiers
 * ("Ctrl+Alt") and matches them with any digit 1-9.
 */
export const SHORTCUT_ACTIONS = [
  { id: "toggleLeftSidebar", label: "显示或隐藏左侧栏" },
  { id: "toggleRightSidebar", label: "显示或隐藏右侧栏" },
  { id: "closePane", label: "关闭当前窗格或标签" },
  { id: "newTab", label: "新建标签" },
  { id: "nextTab", label: "下一个标签" },
  { id: "previousTab", label: "上一个标签" },
  { id: "switchTab", label: "切换到第 1–9 个标签" },
] as const;

export type ShortcutAction = (typeof SHORTCUT_ACTIONS)[number]["id"];
export type Shortcuts = Partial<Record<ShortcutAction, string>>;

/** Copy, paste, undo, select-all and quit, which the terminal, text fields and the OS need. */
const RESERVED = new Set([
  "Ctrl+C", "Ctrl+V", "Ctrl+Shift+C", "Ctrl+Shift+V",
  "Meta+C", "Meta+V", "Shift+Meta+C", "Shift+Meta+V",
  "Meta+A", "Meta+X", "Meta+Z", "Shift+Meta+Z", "Meta+Q",
]);

type KeyEvent = Pick<KeyboardEvent,
  "key" | "code" | "keyCode" | "isComposing" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "getModifierState">;

function eventModifiers(event: KeyEvent): string {
  return [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Meta"]
    .filter(Boolean).join("+");
}

/** ASCII letters and digits follow the layout; anything else (e.g. ⌥ symbols) the physical key. */
function eventKey(event: KeyEvent): string | null {
  if (/^[a-z0-9]$/i.test(event.key)) return event.key.toUpperCase();
  if (/^F([1-9]|1[0-2])$/.test(event.key)) return event.key;
  if (!event.code || /^(Control|Shift|Alt|AltGraph|Meta|OS|CapsLock)$/.test(event.key)) return null;
  return event.code.replace(/^(Key|Digit)(?=.$)/, "");
}

const combine = (modifiers: string, key: string) => (modifiers ? `${modifiers}+${key}` : key);

const MODIFIER_ORDER = ["Ctrl", "Alt", "Shift", "Meta"];

function isValidBinding(action: ShortcutAction, binding: unknown): binding is string {
  if (typeof binding !== "string") return false;
  const modifiers = binding ? binding.split("+") : [];
  const key = action === "switchTab" ? "" : modifiers.pop()!;
  // Only the canonical spelling can ever match an event.
  if (modifiers.join("+") !== MODIFIER_ORDER.filter((name) => modifiers.includes(name)).join("+")) return false;
  // Shift alone only changes what is typed.
  const held = modifiers.some((name) => name !== "Shift");
  if (action === "switchTab") return held;
  if (/^F([1-9]|1[0-2])$/.test(key)) return true;
  return held && /^([A-Z0-9]|[A-Z][A-Za-z0-9]+)$/.test(key) && !MODIFIER_ORDER.includes(key) && !RESERVED.has(binding);
}

/** Stored settings are untrusted: anything invalid counts as unassigned. */
export function readShortcuts(stored: unknown): Shortcuts {
  const result: Shortcuts = {};
  if (!stored || typeof stored !== "object") return result;
  for (const { id } of SHORTCUT_ACTIONS) {
    const binding = (stored as Record<string, unknown>)[id];
    if (isValidBinding(id, binding)) result[id] = binding;
  }
  return result;
}

export function matchShortcut(event: KeyEvent, stored: unknown): { action: ShortcutAction; tab?: number } | null {
  // AltGr arrives as Ctrl+Alt on Windows but types a character.
  if (isComposingKey(event) || event.getModifierState("AltGraph")) return null;
  const key = eventKey(event);
  if (!key) return null;
  const shortcuts = readShortcuts(stored);
  const modifiers = eventModifiers(event);
  for (const { id } of SHORTCUT_ACTIONS) {
    if (id === "switchTab") {
      if (shortcuts.switchTab === modifiers && /^[1-9]$/.test(key)) return { action: id, tab: Number(key) };
    } else if (shortcuts[id] === combine(modifiers, key)) return { action: id };
  }
  return null;
}

/** What a key press means while recording; null for presses to keep waiting through. */
export function recordShortcut(
  action: ShortcutAction,
  event: KeyEvent,
): { binding: string } | { error: "invalid" | "reserved" } | null {
  if (isComposingKey(event) || event.getModifierState("AltGraph")) return null;
  const key = eventKey(event);
  if (!key) return null;
  const modifiers = eventModifiers(event);
  const combination = combine(modifiers, key);
  if (RESERVED.has(combination)) return { error: "reserved" };
  const binding = action === "switchTab" ? (/^[1-9]$/.test(key) ? modifiers : "") : combination;
  return isValidBinding(action, binding) ? { binding } : { error: "invalid" };
}

/** The other action that already answers to some key of `binding`. */
export function conflictingAction(shortcuts: Shortcuts, action: ShortcutAction, binding: string) {
  return SHORTCUT_ACTIONS.find(({ id }) => {
    const other = shortcuts[id];
    if (id === action || !other) return false;
    if (action === "switchTab") return other.replace(/\+[1-9]$/, "") === binding && /\+[1-9]$/.test(other);
    if (id === "switchTab") return /\+[1-9]$/.test(binding) && binding.replace(/\+[1-9]$/, "") === other;
    return other === binding;
  });
}

export function shortcutLabel(action: ShortcutAction, binding: string): string {
  const label = /Mac/.test(navigator.platform) ? binding.replace("Meta", "⌘") : binding;
  return action === "switchTab" ? `${label}+1–9` : label;
}
