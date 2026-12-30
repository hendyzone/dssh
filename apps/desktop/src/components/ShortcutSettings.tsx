import { useEffect, useState } from "react";
import { Button } from "./ui/button";
import {
  SHORTCUT_ACTIONS, conflictingAction, readShortcuts, recordShortcut, shortcutLabel,
  type ShortcutAction, type Shortcuts,
} from "../lib/shortcuts";
import "./ShortcutSettings.css";

/** Settings section: one row per action; press the key button, then the combination. */
export default function ShortcutSettings({ shortcuts: stored, onChange }: {
  shortcuts: unknown;
  onChange: (next: Shortcuts) => void;
}) {
  const shortcuts = readShortcuts(stored);
  const [recording, setRecording] = useState<ShortcutAction | null>(null);
  const [error, setError] = useState<{ action: ShortcutAction; text: string } | null>(null);

  const stop = () => {
    setRecording(null);
    setError(null);
  };

  useEffect(() => {
    if (!recording) return;
    // Window capture runs before the dialog's own Esc handling, so no key leaks out.
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (event.key === "Escape") {
        if (!event.isComposing && event.keyCode !== 229) stop();
        return;
      }
      const result = recordShortcut(recording, event);
      if (!result) return;
      if ("error" in result) {
        setError({
          action: recording,
          text: result.error === "reserved" ? "保留给复制粘贴等系统操作" : "需要包含 Ctrl、Alt 或 ⌘，或使用 F1–F12",
        });
        return;
      }
      const other = conflictingAction(shortcuts, recording, result.binding);
      if (other) {
        setError({ action: recording, text: `已用于“${other.label}”` });
        return;
      }
      onChange({ ...shortcuts, [recording]: result.binding });
      stop();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  });

  return (
    <ul className="shortcut-settings" aria-label="快捷键">
      {SHORTCUT_ACTIONS.map(({ id, label }) => {
        const binding = shortcuts[id];
        const text = recording === id ? "按下组合键…" : binding ? shortcutLabel(id, binding) : "未设置";
        const note = error?.action === id ? error.text
          : binding && /^Ctrl\+[A-Z]$/.test(binding) ? `终端里的程序将收不到 ${binding}` : null;
        return (
          <li key={id} data-shortcut-row={id} className="shortcut-settings-row">
            <span className="shortcut-settings-name">{label}</span>
            <Button
              variant={recording === id ? "secondary" : "outline"}
              size="sm"
              className={`shortcut-settings-key${binding || recording === id ? "" : " is-unset"}`}
              aria-label={`${label}：${text}`}
              aria-pressed={recording === id}
              onClick={(event) => {
                // WebKit does not focus a clicked button, and blur is what cancels recording.
                event.currentTarget.focus();
                setError(null);
                setRecording(id);
              }}
              onBlur={() => { if (recording === id) setRecording(null); }}
            >
              {text}
            </Button>
            {binding && (
              <Button
                variant="ghost"
                size="sm"
                aria-label={`清除“${label}”的快捷键`}
                onClick={() => {
                  const next = { ...shortcuts };
                  delete next[id];
                  stop();
                  onChange(next);
                }}
              >
                清除
              </Button>
            )}
            {note && <span role="status" className="shortcut-settings-note">{note}</span>}
          </li>
        );
      })}
    </ul>
  );
}
