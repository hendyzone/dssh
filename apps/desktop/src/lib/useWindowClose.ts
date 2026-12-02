import { desktopFeatures } from "./platform";
import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { confirm } from "@tauri-apps/plugin-dialog";

/** Own the close request end-to-end; never recursively request another close. */
export function useWindowClose(hasActiveSession: boolean, hasDetachedTabs = false): string | null {
  const activeRef = useRef(hasActiveSession || hasDetachedTabs);
  const detachedRef = useRef(hasDetachedTabs); detachedRef.current=hasDetachedTabs;
  activeRef.current = hasActiveSession || hasDetachedTabs;
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!desktopFeatures) return;
    const appWindow = getCurrentWindow();
    let disposed = false;
    let pending = false;
    let unlisten: (() => void) | undefined;
    appWindow
      .onCloseRequested(async (event) => {
        // Tauri's default continuation also calls destroy(), so prevent it before awaiting.
        event.preventDefault();
        if (disposed || pending) return;
        pending = true;
        setError(null);
        try {
          if (
            activeRef.current &&
            !(await confirm("仍有终端会话运行中，确定要退出 dssh 吗？", {
              title: "退出 dssh",
              kind: "warning",
              okLabel: "退出",
              cancelLabel: "取消",
            }))
          )
            return;
          if (!disposed) {
            if(detachedRef.current) await invoke("tab_quit");
            await appWindow.destroy();
          }
        } catch (reason) {
          if (!disposed) setError(`关闭窗口失败，请重试：${String(reason)}`);
        } finally {
          pending = false;
        }
      })
      .then((off) => {
        if (disposed) off();
        else unlisten = off;
      })
      .catch((reason) => {
        if (!disposed) setError(`注册窗口关闭处理失败：${String(reason)}`);
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
  return error;
}
