import { useEffect, useRef } from "react";
import { LockKeyhole } from "lucide-react";
import {
  mobileTerminalKeys,
  type ControlMode,
  type MobileTerminalKey,
} from "../lib/mobileTerminalKeys";

export default function MobileTerminalKeys({ ctrl, alt, disabled, onKey, onLock }: {
  ctrl: ControlMode;
  alt: boolean;
  disabled: boolean;
  onKey: (key: MobileTerminalKey) => void;
  onLock: () => void;
}) {
  const timer = useRef<number>();
  const longPress = useRef(false);
  const cancel = () => window.clearTimeout(timer.current);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <div className="mobile-terminal-keys" role="toolbar" aria-label="终端按键">
      {mobileTerminalKeys.map((key) => (
        <button
          key={key}
          type="button"
          disabled={disabled}
          aria-pressed={key === "Ctrl" ? ctrl !== "off" : key === "Alt" ? alt : undefined}
          aria-label={key === "Ctrl" && ctrl === "locked" ? "Ctrl 常锁" : undefined}
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={key === "Ctrl" ? (event) => {
            if (event.button !== 0) return;
            longPress.current = false;
            cancel();
            timer.current = window.setTimeout(() => {
              longPress.current = true;
              onLock();
            }, 500);
          } : undefined}
          onPointerUp={key === "Ctrl" ? cancel : undefined}
          onPointerLeave={key === "Ctrl" ? cancel : undefined}
          onPointerCancel={key === "Ctrl" ? cancel : undefined}
          onContextMenu={(event) => event.preventDefault()}
          onClick={(event) => {
            if (key === "Ctrl" && longPress.current && event.detail !== 0) {
              longPress.current = false;
              return;
            }
            onKey(key);
          }}
        >
          {key}{key === "Ctrl" && ctrl === "locked" && <LockKeyhole size={11} aria-hidden="true" />}
        </button>
      ))}
    </div>
  );
}
