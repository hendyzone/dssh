import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { X } from "lucide-react";

const oneDay = 24 * 60 * 60 * 1000;

type AndroidUpdate = { version: string };
type UpdateStatus = {
  state: "idle" | "downloading" | "ready" | "permission" | "installer" | "failed";
  received: number;
  total: number;
  error?: string;
};
type UpdateAction = { type: "download"; version: string }
  | { type: "status" | "cancel" | "install" | "openSettings" };

function updateAction<T>(action: UpdateAction) {
  return invoke<T>("android_update_action", { action });
}

export function useMobileUpdate() {
  const [latest, setLatest] = useState<AndroidUpdate | null>(null);
  const [selected, setSelected] = useState<AndroidUpdate | null>(null);
  const [dismissedVersions, setDismissedVersions] = useState<Set<string>>(() => new Set());
  const [status, setStatus] = useState<UpdateStatus>({ state: "idle", received: 0, total: 0 });
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const acting = useRef(false);
  const actionRevision = useRef(0);
  const checking = useRef(false);
  const lastCheck = useRef<number>();

  const check = useCallback(async () => {
    if (checking.current) return;
    checking.current = true;
    lastCheck.current = Date.now();
    try {
      setLatest(await invoke<AndroidUpdate | null>("android_check_update"));
    } catch {
      // Keep the connection screen usable while offline.
    } finally {
      checking.current = false;
    }
  }, []);

  useEffect(() => {
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      const remaining = lastCheck.current === undefined ? 0 : oneDay - (Date.now() - lastCheck.current);
      if (remaining <= 0) void check();
      timer = window.setTimeout(schedule, remaining > 0 ? remaining : oneDay);
    };
    schedule();
    document.addEventListener("visibilitychange", schedule);
    window.addEventListener("focus", schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
      window.removeEventListener("focus", schedule);
    };
  }, [check]);

  const run = useCallback(async (action: UpdateAction) => {
    if (acting.current) return;
    acting.current = true;
    actionRevision.current += 1;
    setPending(true);
    setError("");
    try {
      if (action.type === "download") {
        await updateAction<void>(action);
        setStatus({ state: "downloading", received: 0, total: 0 });
      } else if (action.type === "openSettings") {
        await updateAction<void>(action);
      } else {
        setStatus(await updateAction<UpdateStatus>(action));
      }
    } catch (reason) {
      setError(String(reason));
    } finally {
      acting.current = false;
      setPending(false);
    }
  }, []);

  useEffect(() => {
    if (status.state !== "downloading") return;
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      const revision = actionRevision.current;
      try {
        if (!acting.current) {
          const next = await updateAction<UpdateStatus>({ type: "status" });
          if (!stopped && revision === actionRevision.current) setStatus(next);
        }
      } catch (reason) {
        if (!stopped && revision === actionRevision.current) setError(String(reason));
      }
      if (!stopped) timer = window.setTimeout(poll, 250);
    };
    timer = window.setTimeout(poll, 250);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [status.state]);

  useEffect(() => {
    if (status.state !== "ready") return;
    const installWhenVisible = () => {
      if (document.visibilityState !== "hidden") void run({ type: "install" });
    };
    installWhenVisible();
    document.addEventListener("visibilitychange", installWhenVisible);
    return () => document.removeEventListener("visibilitychange", installWhenVisible);
  }, [run, status.state]);

  const update = selected ?? latest;
  const banner = update && !dismissedVersions.has(update.version) && (
    <div className="mobile-update">
      <div className="mobile-update-content">
        <span role="status">新版本 v{update.version} 可用</span>
        {status.state === "downloading" && (
          <progress
            aria-label="更新下载进度"
            max={status.total > 0 ? status.total : undefined}
            value={status.total > 0 ? status.received : undefined}
          />
        )}
        {status.state === "permission" && (
          <span>系统需要授权 dssh 安装未知应用。开启权限后，返回这里继续安装。</span>
        )}
        {(error || status.error) && <span role="alert">{error || status.error}</span>}
        <div className="mobile-update-actions">
          {(status.state === "idle" || status.state === "failed") && (
            <button type="button" disabled={pending} onClick={() => {
              setSelected(update);
              void run({ type: "download", version: update.version });
            }}>
              {status.state === "failed" || error ? "重试下载" : "下载并安装"}
            </button>
          )}
          {status.state === "downloading" && (
            <button type="button" disabled={pending} onClick={() => void run({ type: "cancel" })}>取消下载</button>
          )}
          {status.state === "permission" && (
            <button type="button" disabled={pending} onClick={() => void run({ type: "openSettings" })}>打开系统设置</button>
          )}
          {["ready", "permission", "installer"].includes(status.state) && (
            <button type="button" disabled={pending} onClick={() => void run({ type: "install" })}>继续安装</button>
          )}
        </div>
      </div>
      {status.state !== "downloading" && (
        <button type="button" aria-label="关闭更新提示" disabled={pending} onClick={() => {
          setDismissedVersions((previous) => new Set(previous).add(update.version));
          setSelected(null);
          if (selected) void run({ type: "cancel" });
        }}>
          <X size={18} aria-hidden="true" />
        </button>
      )}
    </div>
  );

  return { check, banner };
}
