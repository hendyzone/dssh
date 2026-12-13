import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  FileText,
  RefreshCw,
  SkipForward,
  XCircle,
} from "lucide-react";
import type { ServerEntry } from "../types";
import { AppDialog } from "./ui/app-dialog";
import { Button } from "./ui/button";
import "./ConnectionDiagnosticsDialog.css";

export interface DiagnoseStep {
  key: string;
  title: string;
  status: "ok" | "warn" | "error" | "skipped" | string;
  durationMs: number;
  detail: string;
}

export interface DiagnoseReport {
  target: string;
  authMethod: string;
  appVersion: string;
  os: string;
  ok: boolean;
  summary: string;
  steps: DiagnoseStep[];
}

interface Props {
  server?: ServerEntry;
  lastError?: string;
  onClose: () => void;
}

const STATUS_META = {
  ok: { label: "通过", className: "is-ok", Icon: CheckCircle2 },
  warn: { label: "注意", className: "is-warn", Icon: AlertTriangle },
  error: { label: "失败", className: "is-error", Icon: XCircle },
  skipped: { label: "跳过", className: "is-skipped", Icon: SkipForward },
} as const;

function getStatusMeta(status: string) {
  return STATUS_META[status as keyof typeof STATUS_META] ?? STATUS_META.skipped;
}

export async function copyTextWithFallback(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // WebView may deny navigator.clipboard outside desktop secure context; fall back below.
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "-9999px";
    textarea.style.left = "-9999px";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const copied = document.execCommand?.("copy") ?? false;
    textarea.remove();
    return copied;
  } catch {
    return false;
  }
}

function formatReportText({
  server,
  lastError,
  diagnoseError,
  report,
  logs,
}: {
  server: ServerEntry;
  lastError?: string;
  diagnoseError: string | null;
  report: DiagnoseReport | null;
  logs: string | null;
}): string {
  const lines: string[] = [
    `时间: ${new Date().toISOString()}`,
    `版本: ${report ? `dssh v${report.appVersion} (${report.os})` : "dssh"}`,
    `目标: ${report?.target ?? `${server.username}@${server.host}:${server.port}`}`,
    `认证方式: ${report?.authMethod ?? server.authMethod}`,
  ];
  if (lastError) lines.push(`上次报错: ${lastError}`);
  if (diagnoseError) lines.push(`诊断调用失败: ${diagnoseError}`);
  if (report) {
    lines.push(`诊断结论: ${report.ok ? "通过" : "失败"} — ${report.summary}`);
    lines.push("分步结果:");
    for (const step of report.steps) {
      const label = getStatusMeta(step.status).label;
      lines.push(`- [${label}] ${step.title} (${step.durationMs} ms): ${step.detail}`);
    }
  }
  if (logs && logs.trim() && logs.trim() !== "暂无诊断日志记录") {
    const tail = logs.trimEnd().split("\n").slice(-20).join("\n");
    lines.push("", "--- 最近应用日志（末尾 20 行）---", tail);
  }
  return lines.join("\n");
}

export default function ConnectionDiagnosticsDialog({
  server,
  lastError,
  onClose,
}: Props) {
  const [view, setView] = useState<"diagnose" | "logs">(server ? "diagnose" : "logs");
  const [diagnoseLoading, setDiagnoseLoading] = useState(Boolean(server));
  const [report, setReport] = useState<DiagnoseReport | null>(null);
  const [diagnoseError, setDiagnoseError] = useState<string | null>(null);

  const [logsLoading, setLogsLoading] = useState(!server);
  const [logs, setLogs] = useState<string | null>(null);
  const [logsError, setLogsError] = useState<string | null>(null);

  const [copiedKind, setCopiedKind] = useState<"report" | "logs" | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);

  const diagnoseSeq = useRef(0);
  const logsSeq = useRef(0);
  const copyTimer = useRef<number | undefined>();

  useEffect(() => () => {
    if (copyTimer.current !== undefined) window.clearTimeout(copyTimer.current);
  }, []);

  const markCopied = (kind: "report" | "logs") => {
    setCopiedKind(kind);
    setCopyError(null);
    if (copyTimer.current !== undefined) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => {
      copyTimer.current = undefined;
      setCopiedKind(null);
    }, 2500);
  };

  const runDiagnose = useCallback(async () => {
    if (!server) return;
    const seq = ++diagnoseSeq.current;
    setDiagnoseLoading(true);
    setDiagnoseError(null);
    setCopiedKind(null);
    setCopyError(null);
    try {
      const result = await invoke<DiagnoseReport>("ssh_diagnose", {
        params: {
          host: server.host,
          port: server.port,
          username: server.username,
          authMethod: server.authMethod,
          secret: server.authMethod === "publicKey" ? (server.keyPath ?? null) : null,
          passphrase: null,
          serverId: server.id,
        },
      });
      if (seq === diagnoseSeq.current) setReport(result);
    } catch (reason) {
      if (seq === diagnoseSeq.current) {
        setReport(null);
        setDiagnoseError(String(reason));
      }
    } finally {
      if (seq === diagnoseSeq.current) setDiagnoseLoading(false);
    }
  }, [server]);

  const loadLogs = useCallback(async () => {
    const seq = ++logsSeq.current;
    setLogsLoading(true);
    setLogsError(null);
    setCopiedKind(null);
    setCopyError(null);
    try {
      const text = await invoke<string>("diagnostics_read");
      if (seq === logsSeq.current) setLogs(text);
    } catch (reason) {
      if (seq === logsSeq.current) setLogsError(String(reason));
    } finally {
      if (seq === logsSeq.current) setLogsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (server) {
      setView("diagnose");
      void runDiagnose();
    } else {
      setView("logs");
      void loadLogs();
    }
  }, [server, runDiagnose, loadLogs]);

  const openLogsView = () => {
    setCopiedKind(null);
    setCopyError(null);
    setView("logs");
    if (logs === null && !logsLoading) {
      void loadLogs();
    }
  };

  const handleCopyReport = async () => {
    if (!server) return;
    const text = formatReportText({
      server,
      lastError,
      diagnoseError,
      report,
      logs,
    });
    if (await copyTextWithFallback(text)) markCopied("report");
    else setCopyError("复制失败，请手动选中文本复制。");
  };

  const handleCopyLogs = async () => {
    if (!logs) return;
    if (await copyTextWithFallback(logs)) markCopied("logs");
    else setCopyError("复制失败，请手动选中文本复制。");
  };

  const dialogTitle = server ? `连接诊断 · ${server.name}` : "诊断日志";

  return (
    <AppDialog title={dialogTitle} onClose={onClose}>
      <div className="modal diag-dialog">
        <div className="diag-header">
          <h3>{dialogTitle}</h3>
          {server && (
            <div className="diag-target">
              {server.username}@{server.host}:{server.port} ·{" "}
              {server.authMethod === "publicKey" ? "公钥认证" : "密码认证"}
            </div>
          )}
        </div>

        <div className="diag-body">
          {view === "diagnose" && server && (
            <>
              {lastError && (
                <div className="diag-last-error" role="alert">
                  上次报错：{lastError}
                </div>
              )}
              {diagnoseLoading && (
                <div className="diag-loading" role="status">
                  正在分步检测连接…
                </div>
              )}
              {diagnoseError && (
                <div className="diag-error" role="alert">
                  诊断失败：{diagnoseError}
                </div>
              )}
              {!diagnoseLoading && report && (
                <>
                  <div className={`diag-summary ${report.ok ? "is-ok" : "is-error"}`}>
                    <span className={`diag-badge ${report.ok ? "is-ok" : "is-error"}`}>
                      {report.ok ? (
                        <CheckCircle2 size={14} aria-hidden="true" />
                      ) : (
                        <XCircle size={14} aria-hidden="true" />
                      )}
                      <span>{report.ok ? "通过" : "失败"}</span>
                    </span>
                    <span>{report.summary}</span>
                  </div>
                  <ul className="diag-steps">
                    {report.steps.map((step) => {
                      const { label, className, Icon } = getStatusMeta(step.status);
                      return (
                        <li key={step.key} className={`diag-step ${className}`}>
                          <div className="diag-step-head">
                            <span className={`diag-badge ${className}`}>
                              <Icon size={14} aria-hidden="true" />
                              <span>{label}</span>
                            </span>
                            <span className="diag-step-title">{step.title}</span>
                            <span className="diag-step-duration">{step.durationMs} ms</span>
                          </div>
                          <div className="diag-step-detail">{step.detail}</div>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </>
          )}

          {view === "logs" && (
            <>
              {logsLoading && (
                <div className="diag-loading" role="status">
                  正在读取诊断日志…
                </div>
              )}
              {logsError && (
                <div className="diag-error" role="alert">
                  读取日志失败：{logsError}
                </div>
              )}
              {!logsLoading && logs !== null && (
                <pre className="diag-logs-pre">{logs}</pre>
              )}
            </>
          )}

          {copyError && (
            <div className="diag-error" role="alert">
              {copyError}
            </div>
          )}
        </div>

        <div className="diag-footer">
          {view === "diagnose" && server ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={diagnoseLoading}
                onClick={() => void runDiagnose()}
              >
                <RefreshCw size={14} aria-hidden="true" />
                {diagnoseLoading ? "诊断中…" : "重新诊断"}
              </Button>
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={diagnoseLoading || (!report && !diagnoseError && !lastError)}
                onClick={() => void handleCopyReport()}
              >
                {copiedKind === "report" ? (
                  <Check size={14} aria-hidden="true" />
                ) : (
                  <Copy size={14} aria-hidden="true" />
                )}
                {copiedKind === "report" ? "已复制" : "复制诊断报告"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={openLogsView}
              >
                <FileText size={14} aria-hidden="true" />
                查看日志
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={onClose}>
                关闭
              </Button>
            </>
          ) : (
            <>
              {server && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setCopiedKind(null);
                    setCopyError(null);
                    setView("diagnose");
                  }}
                >
                  <ArrowLeft size={14} aria-hidden="true" />
                  返回诊断
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={logsLoading}
                onClick={() => void loadLogs()}
              >
                <RefreshCw size={14} aria-hidden="true" />
                {logsLoading ? "读取中…" : "刷新日志"}
              </Button>
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={logsLoading || !logs}
                onClick={() => void handleCopyLogs()}
              >
                {copiedKind === "logs" ? (
                  <Check size={14} aria-hidden="true" />
                ) : (
                  <Copy size={14} aria-hidden="true" />
                )}
                {copiedKind === "logs" ? "已复制" : "复制诊断日志"}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={onClose}>
                关闭
              </Button>
            </>
          )}
        </div>
      </div>
    </AppDialog>
  );
}
