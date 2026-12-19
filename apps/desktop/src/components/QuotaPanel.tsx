import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Copy, RefreshCw } from "lucide-react";
import { Button } from "./ui/button";
import { IconClose } from "./Icons";
import {
  aggregateQuota,
  channelStatus,
  maskAccount,
  parseQuotaReport,
  quotaLevel,
  quotaStale,
  type AggregateChannel,
  type QuotaChannel,
  type QuotaReport,
  type ServerQuota,
} from "../lib/quota";
import { quotaPrompt, type QuotaPromptInput } from "../lib/quotaPrompt";
import "./QuotaPanel.css";

export interface QuotaServer {
  id: string;
  name: string;
  sessionId?: string;
}

type Entry =
  | { state: "ok"; report: QuotaReport; fetchedAt: number }
  | { state: "noPython"; fetchedAt: number }
  | { state: "error"; message: string; fetchedAt: number }
  | { state: "unreachable"; message: string; fetchedAt: number };

type RemoteResult =
  | { kind: "ok"; body: string }
  | { kind: "noPython" }
  | { kind: "failed"; message: string }
  | { kind: "unreachable"; message: string };

const MAX_CONCURRENCY = 4;

/** Results survive closing the panel so reopening within 5 minutes does not re-query. */
const cache = new Map<string, Entry>();
export const resetQuotaCache = () => cache.clear();

async function fetchQuota(server: QuotaServer): Promise<Entry> {
  const fetchedAt = Date.now();
  try {
    const result = server.sessionId
      ? await invoke<RemoteResult>("quota_fetch", { sessionId: server.sessionId })
      : await invoke<RemoteResult>("quota_fetch_saved", { serverId: server.id });
    if (result.kind === "noPython") return { state: "noPython", fetchedAt };
    if (result.kind === "failed") return { state: "error", message: result.message, fetchedAt };
    if (result.kind === "unreachable") return { state: "unreachable", message: result.message, fetchedAt };
    return { state: "ok", report: parseQuotaReport(result.body), fetchedAt };
  } catch (reason) {
    return {
      state: "error",
      message: reason instanceof Error ? reason.message : String(reason),
      fetchedAt,
    };
  }
}

function promptInput(entry: Entry): QuotaPromptInput {
  if (entry.state === "ok") return { state: "ok", report: entry.report };
  if (entry.state === "noPython") return { state: "noPython" };
  return { state: "error", message: entry.message };
}

/** 「复制提示词」: copies a setup/self-check prompt for the terminal AI on that server. */
function CopyPrompt({ server, entry }: { server: QuotaServer; entry: Entry }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const prompt = quotaPrompt(promptInput(entry));
  useEffect(() => {
    if (status !== "copied") return;
    const timer = setTimeout(() => setStatus("idle"), 2000);
    return () => clearTimeout(timer);
  }, [status]);
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="quota-copy"
        title="复制给这台服务器上终端 AI 的提示词：按当前问题配置额度查询并自检"
        aria-label={`复制 ${server.name} 的额度提示词`}
        onClick={() => {
          navigator.clipboard.writeText(prompt).then(
            () => setStatus("copied"),
            () => setStatus("failed"),
          );
        }}
      >
        <Copy size={13} /> {status === "copied" ? "已复制" : "复制提示词"}
      </Button>
      {status === "failed" && (
        <div className="quota-copy-fallback" role="alert">
          复制失败，请手动复制：
          <textarea aria-label={`${server.name} 的额度提示词`} readOnly value={prompt} />
        </div>
      )}
    </>
  );
}
const QUOTA_CHECK_MS = 30_000;
const clock = (time: number) =>
  new Date(time).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });

function ChannelRow({
  channel,
  accountLabel,
}: {
  channel: AggregateChannel;
  accountLabel?: string;
}) {
  const primary = channel.windows.filter((w) => w.primary);
  const secondary = channel.windows.filter((w) => !w.primary && w.leftPct !== null);
  const serversText =
    channel.servers.length > 1
      ? `${channel.servers.length} 台：${channel.servers.join("、")}`
      : channel.servers[0] ?? "";
  const notes = [serversText, ...channel.notes].filter(Boolean).join(" · ");
  return (
    <li className={`quota-channel quota-${channel.level}`} data-channel={channel.name}>
      <div className="quota-channel-head">
        <strong>{channel.name}</strong>
        {accountLabel && <small className="quota-account">{accountLabel}</small>}
        {channel.plan && <small>{channel.plan}</small>}
        <span className="quota-status">{channelStatus(channel)}</span>
      </div>
      {channel.error && <p className="quota-error">{channel.error}</p>}
      {primary.map((w) => (
        <div key={w.id} className="quota-window">
          <span className="quota-window-label" title={w.label}>{w.label}</span>
          <span
            className="quota-bar"
            role="meter"
            aria-label={`${channel.name} ${w.label} 剩余`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={w.leftPct ?? undefined}
          >
            <span
              className={`quota-fill quota-fill-${quotaLevel(w.leftPct)}`}
              style={{ width: `${w.leftPct ?? 0}%` }}
            />
          </span>
          <span className={`quota-window-value quota-value-${quotaLevel(w.leftPct)}`}>{w.leftPct === null ? "未知" : `${w.leftPct}%`}</span>
          {w.reset && <small className="quota-reset">{w.reset} 重置</small>}
        </div>
      ))}
      {secondary.length > 0 && (
        <small className="quota-secondary">
          {secondary.map((w) => `${w.label} 剩 ${w.leftPct}%`).join(" · ")}
        </small>
      )}
      {channel.summary.length > 0 && <small className="quota-summary">{channel.summary.join(" · ")}</small>}
      {notes && <small className="quota-notes">{notes}</small>}
    </li>
  );
}

function accountLabel(account: string): string {
  return account.startsWith("key-") ? `Key ${account.slice(4, 8)}` : maskAccount(account);
}

export default function QuotaPanel({
  servers,
  visible,
  onClose,
}: {
  servers: QuotaServer[];
  visible: boolean;
  onClose: () => void;
}) {
  const [, setRevision] = useState(0);
  const [loading, setLoading] = useState<Set<string>>(() => new Set());
  const inflight = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const targetsRef = useRef(servers);
  targetsRef.current = servers;
  const targetsKey = servers.map((s) => `${s.id}:${s.sessionId ?? ""}`).join("|");

  const refresh = useCallback(async (force: boolean) => {
    const now = Date.now();
    const due = targetsRef.current.filter(
      (s) => !inflight.current.has(s.id) && (force || quotaStale(cache.get(s.id)?.fetchedAt, now)),
    );
    if (!due.length) return;
    due.forEach((s) => inflight.current.add(s.id));
    setLoading(new Set(inflight.current));
    let next = 0;
    const run = async () => {
      while (next < due.length) {
        const server = due[next++];
        const entry = await fetchQuota(server);
        cache.set(server.id, entry);
        inflight.current.delete(server.id);
        if (mounted.current) {
          setLoading(new Set(inflight.current));
          setRevision((v) => v + 1);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENCY, due.length) }, run));
  }, []);

  // Poll only while the panel is shown and the window is visible.
  useEffect(() => {
    if (!visible) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    };
    const start = () => {
      stop();
      if (document.visibilityState === "hidden") return;
      void refresh(false);
      // Cheap local check; a server is only queried once its result is 5 minutes old.
      timer = setInterval(() => void refresh(false), QUOTA_CHECK_MS);
    };
    const onVisibility = () => (document.visibilityState === "hidden" ? stop() : start());
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [visible, targetsKey, refresh]);

  const inputs: ServerQuota[] = servers.flatMap((s): ServerQuota[] => {
    const entry = cache.get(s.id);
    if (!entry) return [];
    if (entry.state === "ok") {
      return [{ server: s.id, name: s.name, fetchedAt: entry.fetchedAt, state: "ok" as const, report: entry.report }];
    }
    if (entry.state === "noPython") {
      return [{ server: s.id, name: s.name, fetchedAt: entry.fetchedAt, state: "noPython" as const }];
    }
    if (entry.state === "unreachable") {
      return [{ server: s.id, name: s.name, fetchedAt: entry.fetchedAt, state: "unreachable" as const, message: entry.message }];
    }
    return [{ server: s.id, name: s.name, fetchedAt: entry.fetchedAt, state: "error" as const, message: entry.message }];
  });
  const { channels, failures, unreachable } = aggregateQuota(inputs);
  const accountsByName = new Map<string, Set<string>>();
  for (const channel of channels) {
    if (!channel.account) continue;
    const set = accountsByName.get(channel.name) ?? new Set<string>();
    set.add(channel.account);
    accountsByName.set(channel.name, set);
  }
  const latest = Math.max(0, ...inputs.map((i) => i.fetchedAt));
  const failedServerIds = [...new Set(failures.map((f) => f.serverId))];
  const failureGroups = failedServerIds.flatMap((id) => {
    const server = servers.find((s) => s.id === id);
    const entry = cache.get(id);
    if (!server || !entry) return [];
    const items = failures.filter((f) => f.serverId === id);
    return [{ server, entry, items, noProxy: items.some((f) => f.proxy === "none") }];
  });

  return (
    <aside className="workspace-panel quota-panel">
      <header data-panel-drag-handle tabIndex={0}>
        <strong>模型额度</strong>
        <small className="quota-header-summary">
          {loading.size > 0
            ? `查询中 ${loading.size}/${servers.length}…`
            : `${servers.length} 台服务器${latest ? ` · 更新于 ${clock(latest)}` : ""}`}
        </small>
        <span className="quota-header-actions">
          <Button
            variant="ghost"
            size="icon-sm"
            title="刷新"
            aria-label="刷新额度"
            disabled={loading.size > 0 || servers.length === 0}
            onClick={() => void refresh(true)}
          >
            <RefreshCw size={14} className={loading.size ? "quota-spin" : ""} />
          </Button>
          <Button variant="ghost" size="icon-sm" title="关闭" onClick={onClose}>
            <IconClose />
          </Button>
        </span>
      </header>
      <div className="workspace-scroll">
        {servers.length === 0 && <p>连接服务器后查看额度。</p>}
        {servers.length > 0 && inputs.length === 0 && loading.size > 0 && (
          <p className="workspace-hint">正在查询各家接口，约需十几秒…</p>
        )}
        {servers.length > 0 && inputs.length > 0 && channels.length === 0 && failures.length === 0 && unreachable.length === 0 && (
          <p className="quota-empty">已连接的服务器没有可查的额度通道</p>
        )}
        {channels.length > 0 && (
          <ul className="quota-list">
            {channels.map((channel) => {
              const multiAccount = (accountsByName.get(channel.name)?.size ?? 0) > 1;
              return (
                <ChannelRow
                  key={`${channel.name}:${channel.account ?? channel.servers.join(",")}`}
                  channel={channel}
                  accountLabel={multiAccount && channel.account ? accountLabel(channel.account) : undefined}
                />
              );
            })}
          </ul>
        )}
        {(failureGroups.length > 0 || unreachable.length > 0) && (
          <section className="quota-exceptions" aria-label="异常">
            <h5>异常</h5>
            {unreachable.length > 0 && (
              <p className="quota-unreachable">连不上：{unreachable.join("、")}</p>
            )}
            {failureGroups.map(({ server, entry, items, noProxy }) => (
              <div key={server.id} className="quota-exception-group">
                <div className="quota-exception-server">
                  <span className="quota-exception-server-name">{server.name}</span>
                  {noProxy && <small className="quota-exception-proxy">未设代理</small>}
                  <CopyPrompt server={server} entry={entry} />
                </div>
                <ul className="quota-exception-failures">
                  {items.map((failure, index) => (
                    <li key={`${failure.serverId}:${failure.channel}:${index}`}>
                      {failure.channel ? `${failure.channel}：${failure.message}` : failure.message}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        )}
      </div>
    </aside>
  );
}
