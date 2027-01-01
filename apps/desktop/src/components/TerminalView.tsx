import MobileTerminalKeys from "./MobileTerminalKeys";
import { encodeTerminalButton, encodeTerminalText, type ControlMode, type MobileTerminalKey } from "../lib/mobileTerminalKeys";
import { desktopFeatures } from "../lib/platform";
import { ArrowDownToLine } from "lucide-react";
import { Button } from "./ui/button";
import {
  focusTask,
  ingestTaskOutput,
  endTaskTerminal,
  reportTask,
  removeTask,
} from "../lib/taskStatus";
import { registerTerminal } from "../lib/terminalRegistry";
import { IconClose } from "./Icons";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { FitAddon, Terminal, init } from "ghostty-web";
import wasmUrl from "ghostty-web/ghostty-vt.wasm?url";
import { findImageAtPoint } from "../lib/kittyPreview";
import { createEchoSuppressor, type EchoSuppressor } from "../lib/echoSuppress";
import { isComposingKey } from "../lib/keyboard";
import { matchShortcut } from "../lib/shortcuts";
import { isLocalShell, quoteLocalPath } from "../lib/localShell";
import { OSC7_HOOK } from "../lib/shellIntegration";
import { restoreDirectoryCommand } from "../lib/workspaceRestore";
import { trackTerminalIme } from "../lib/terminalIme";
import { trackTerminalInputScroll } from "../lib/terminalInputScroll";
import { attachTerminalTouch } from "../lib/terminalTouch";
import { attachTerminalWheel } from "../lib/terminalWheel";
import { createTerminalOutput } from "../lib/terminalOutput";
import { createOsc52Scanner } from "../lib/osc52";
import { getTheme } from "../themes";
import type { AppSettings, SessionInfo } from "../types";
import { useTaskIndex, type BoardSource, type IndexTask } from "../lib/taskLookup";
import ImageThumbnail, { type ImageHover } from "./ImageThumbnail";
import { configureImageRefs, type ImageRefs } from "../lib/imageRefLinks";
import { isPluginEnabled } from "../lib/plugins";
import { createTaskLinkProvider } from "../lib/taskLinks";
import { createPathLinkProvider } from "../lib/pathLinks";
import { createHttpUrlLinkProvider } from "../lib/httpUrlLinks";
import { openExternalHttpUrl, sanitizeHttpUrl } from "../lib/openExternalHttpUrl";
import { selectedPage, type PageTarget } from "../lib/webPages";
import { hiddenLinkAt } from "../lib/terminalLinkAt";
import { createTransfer, formatTransferSize, subscribeTransfers, transferPercent, waitForTransferListener } from "../lib/transfers";
import { downloadCandidate, isRemoteFile, parentPath, type RemoteDownloadCandidate, type RemoteEntry } from "../lib/terminalDownload";
import TerminalDownloadNotice, { type TerminalDownloadNotice as DownloadNotice } from "./TerminalDownloadNotice";
import TerminalTaskLayer, { type TaskHover } from "./TerminalTaskLayer";
import ConnectionDiagnosticsDialog from "./ConnectionDiagnosticsDialog";
import TerminalContextMenu, {
  type TerminalMenuPosition,
} from "./TerminalContextMenu";

type ConnectionState = "connecting" | "connected" | "disconnected";

// 连接成功后注入的 OSC 7 钩子（仅当前会话生效，不写远端任何文件）：
// 每次出现提示符时 shell 上报当前目录，SFTP 面板据此定位/跟随终端目录。
// 覆盖 bash/zsh；前导空格配合
// HISTCONTROL=ignorespace 避免进历史记录。

const OSC7_RE =
  /\x1b\]7;file:\/\/[^\x07\x1b]*?(\/[^\x07\x1b]*?)(?:\x07|\x1b\\)/g;

/**
 * 从输出流中解析 OSC 7 路径。序列可能跨事件被截断，
 * 用 carry 保留末尾不完整的片段与下一块拼接。
 */
function scanOsc7(
  carry: string,
  chunk: string,
): { path: string | null; carry: string } {
  const text = carry + chunk;
  let path: string | null = null;
  let lastEnd = 0;
  OSC7_RE.lastIndex = 0;
  for (let m = OSC7_RE.exec(text); m; m = OSC7_RE.exec(text)) {
    try {
      path = decodeURIComponent(m[1]);
    } catch {
      path = m[1];
    }
    lastEnd = m.index + m[0].length;
  }
  const tailStart = text.lastIndexOf("\x1b]7;");
  const nextCarry =
    tailStart >= lastEnd ? text.slice(tailStart, tailStart + 512) : "";
  return { path, carry: nextCarry };
}

interface Props {
  session: SessionInfo;
  mobile?: boolean;
  detachedId?: string;
  active: boolean;
  /** 弹窗、重命名期间暂停终端键盘输入和自动聚焦。 */
  inputEnabled?: boolean;
  settings: AppSettings;
  onMobileFontSizeChange?: (size: number) => void;
  /** 后端 SSH 会话建立/销毁时回调（侧面板、监控需要 backendId） */
  onBackendReady: (paneId: string, backendId: string | null) => void;
  /** SSH 连接状态变化回调（供标签状态点等外部 UI 使用） */
  onStateChange?: (paneId: string, state: ConnectionState) => void;
  /** 远端 shell 当前目录变化回调（OSC 7，供 SFTP 定位/跟随使用） */
  onCwdChange?: (paneId: string, cwd: string) => void;
  /** 识别该项目看板上真实存在的任务编号；未设置则不识别。 */
  taskLinks?: { source: BoardSource; project: string };
  onOpenPage?: (target: PageTarget, sessionId: string) => void;
}

// ghostty-web 终端组件，经 Electron IPC 与 Rust SSH 后台（russh）交互
// 注意：固定使用 Canvas 渲染器（WebGL 路径暂不支持 Kitty graphics）
export default function TerminalView({
  session,
  mobile = false,
  detachedId,
  active,
  inputEnabled = true,
  settings,
  onMobileFontSizeChange,
  onBackendReady,
  onStateChange,
  onCwdChange,
  taskLinks,
  onOpenPage,
}: Props) {
  const [modifiers, setModifiers] = useState<{ ctrl: ControlMode; alt: boolean }>({ ctrl: "off", alt: false });
  const [scrolledBack, setScrolledBack] = useState(false);
  const stopTouchMomentum = useRef<() => void>();
  const modifierRef = useRef(modifiers);
  const sendMobileKey = useRef<(key: MobileTerminalKey) => void>();
  const updateModifiers = (ctrl: ControlMode, alt: boolean) => {
    modifierRef.current = { ctrl, alt };
    setModifiers(modifierRef.current);
  };
  const local = isLocalShell(session.server);
  const protocol = local ? "local" : "ssh";
  const terminalCommand = (action: string) => `${protocol}_${action}`;
  const taskName =
    session.server.name + (session.tmux ? " · " + session.tmux.name : "");
  useEffect(() => {
    if (active) focusTask(session.id);
  }, [active, session.id]);
  useEffect(() => () => removeTask(session.id), [session.id]);
  const backendRef = useRef<string | null>(null);
  const onOpenPageRef = useRef(onOpenPage);
  onOpenPageRef.current = onOpenPage;
  // 滚轮处理每个事件都读最新设置，灵敏度/惯性过滤改动即时生效。
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  // Only the main window acts on shortcuts; elsewhere every key belongs to the terminal.
  const shortcuts = () => (mobile || detachedId ? undefined : settingsRef.current.shortcuts);
  const onMobileFontSizeChangeRef = useRef(onMobileFontSizeChange);
  onMobileFontSizeChangeRef.current = onMobileFontSizeChange;
  const clipboardWriteRevision = useRef(0);
  const writeClipboardText = async (text: string) => {
    const revision = ++clipboardWriteRevision.current;
    setClipboardError("正在复制…");
    try {
      await navigator.clipboard.writeText(text);
      if (revision === clipboardWriteRevision.current) {
        setClipboardError("已复制到本机剪贴板，可直接 Ctrl+V 粘贴。");
        setClipboardNoticeVersion((value) => value + 1);
      }
    } catch {
      if (revision === clipboardWriteRevision.current)
        setClipboardError(
          "复制失败，未写入本机剪贴板。请重试选中，或按 Ctrl+Shift+C。",
        );
    }
  };
  const copyBusy = useRef(false);
  const copyText = async (remoteOnly = false) => {
    if (copyBusy.current || !activeRef.current || !inputEnabledRef.current)
      return;
    const target = backendRef.current;
    copyBusy.current = true;
    try {
      let text = remoteOnly ? "" : (termRef.current?.getSelection() ?? "");
      if (!text) {
        if (local && !session.tmux) throw new Error("请先选中要复制的终端文本");
        if (!target) throw new Error("SSH 连接已断开");
        text = await invoke<string>("tmux_copy_buffer", { sessionId: target });
      }
      if (!text) throw new Error("tmux 复制缓冲区为空");
      if (
        target !== backendRef.current ||
        !activeRef.current ||
        !inputEnabledRef.current
      )
        return;
      await writeClipboardText(text);
    } catch (reason) {
      setClipboardError(String(reason));
    } finally {
      copyBusy.current = false;
    }
  };
  const previewEnabled = !local && isPluginEnabled(settings, "imagePreview");
  const imageRefs = useRef<ImageRefs>();
  const togglePreview = useRef<(enabled: boolean) => void>();
  const [imageHover, setImageHover] = useState<ImageHover | null>(null);
  useEffect(() => { togglePreview.current?.(previewEnabled); }, [previewEnabled]);
  useEffect(() => { if (!active) setImageHover(null); }, [active]);

  const imageBusy = useRef(false);
  const pasteImage = async (blob?: Blob) => {
    if (local) { setClipboardError("本地终端暂不支持截图粘贴，请粘贴文本或文件路径。"); return; }
    const target = backendRef.current;
    if (
      !target ||
      imageBusy.current ||
      !activeRef.current ||
      !inputEnabledRef.current
    )
      return;
    imageBusy.current = true;
    setClipboardError("正在上传截图…");
    try {
      if (!blob) {
        const items = await navigator.clipboard.read();
        const item = items.find((item) => item.types.includes("image/png"));
        if (!item) throw new Error("剪贴板没有 PNG 截图，请先截图复制。");
        blob = await item.getType("image/png");
      }
      if (blob.size > 20 * 1024 * 1024) throw new Error("截图超过 20 MB");
      const path = await invoke<string>("sftp_clipboard_image", {
        sessionId: target,
        data: Array.from(new Uint8Array(await blob.arrayBuffer())),
      });
      if (
        backendRef.current === target &&
        activeRef.current &&
        inputEnabledRef.current && termRef.current
      ) {
        termRef.current.paste(JSON.stringify(path) + " ");
        imageRefs.current?.enqueue([path]);
        setClipboardError("截图已上传并插入路径，确认后按回车发送。");
      } else
        setClipboardError("截图已上传：" + path + "（焦点已切换，未插入）");
    } catch (reason) {
      setClipboardError(String(reason));
    } finally {
      imageBusy.current = false;
    }
  };
  const pasteFiles = async (files: File[] = [], localPaths: string[] = []) => {
    if (local) {
      if (localPaths.length) termRef.current?.paste(localPaths.map(p => quoteLocalPath(p)).join(" ") + " ");
      else setClipboardError("请从文件管理器复制文件路径，再粘贴到本地终端。");
      return;
    }
    const target = backendRef.current;
    if (!target || imageBusy.current || !activeRef.current || !inputEnabledRef.current) return;
    imageBusy.current = true;
    setClipboardError("正在上传文件…");
    try {
      const paths: string[] = [];
      if (localPaths.length) {
        paths.push(...await invoke<string[]>("sftp_clipboard_upload", { sessionId: target, paths: localPaths }));
      } else {
        for (const file of files) {
          if (file.size > 100 * 1024 * 1024) throw new Error("文件超过 100 MB，请从资源管理器复制或使用 SFTP 上传");
          paths.push(await invoke<string>("sftp_clipboard_file", {
            sessionId: target, name: file.name,
            data: Array.from(new Uint8Array(await file.arrayBuffer())),
          }));
        }
      }
      if (backendRef.current === target && activeRef.current && inputEnabledRef.current && termRef.current) {
        // Single-quote paths so spaces, $, backticks and quotes remain literal shell input.
        termRef.current.paste(paths.map((path) => "'" + path.replace(/'/g, "'\"'\"'") + "'").join(" ") + " ");
        imageRefs.current?.enqueue(paths);
        setClipboardError("文件已上传并插入路径，确认后按回车发送。");
      } else setClipboardError("文件已上传：" + paths.join("、") + "（焦点已切换，未插入）");
    } catch (reason) {
      setClipboardError(String(reason));
    } finally {
      imageBusy.current = false;
    }
  };
  const pasteClipboard = async () => {
    const terminal = termRef.current;
    const target = backendRef.current;
    if (!target || imageBusy.current || !activeRef.current || !inputEnabledRef.current) return;
    try {
      // WebKitGTK can deny the async Clipboard API. Its native paste command
      // supplies ClipboardEvent data without requesting browser read permission.
      if (/Linux/i.test(navigator.platform)) {
        terminal?.focus();
        if (document.execCommand?.("paste")) return;
      }
      // Start browser reads in the user gesture, before awaiting native IPC.
      // WebKit may reject image reads even when plain text can be read.
      const [itemsResult, textResult, pathsResult] = await Promise.allSettled([
        navigator.clipboard?.read?.() ?? Promise.resolve([]),
        navigator.clipboard?.readText?.() ?? Promise.reject(new Error("Text clipboard unavailable")),
        invoke<string[]>("clipboard_file_paths"),
      ]);
      if (target !== backendRef.current || !activeRef.current || !inputEnabledRef.current) return;
      const paths = pathsResult.status === "fulfilled" ? pathsResult.value : [];
      if (paths?.length) {
        await pasteFiles([], paths);
        return;
      }
      if (itemsResult.status === "fulfilled") {
        const items = itemsResult.value;
        const item = items.find((item) => item.types.includes("image/png"));
        if (item) {
          let image: Blob | undefined;
          try { image = await item.getType("image/png"); }
          catch { /* A denied image representation may still contain readable text. */ }
          if (target !== backendRef.current || !activeRef.current || !inputEnabledRef.current) return;
          if (image) {
            await pasteImage(image);
            return;
          }
        }
      }
      if (textResult.status === "rejected") throw textResult.reason;
      const text = textResult.value;
      if (
        terminal === termRef.current &&
        target === backendRef.current &&
        activeRef.current &&
        inputEnabledRef.current
      )
        terminal?.paste(text);
    } catch {
      setClipboardError("无法读取剪贴板，请使用系统“编辑 → 粘贴”重试。");
    }
  };
  const pasteNativeData = async (files: File[], image: Blob | null, text: string) => {
    const terminal = termRef.current;
    const target = backendRef.current;
    if (!target || imageBusy.current || !activeRef.current || !inputEnabledRef.current) return;
    // Finder file URLs may be hidden from WebKit's ClipboardEvent. Capture the
    // event's other formats before awaiting the native pasteboard lookup.
    let paths: string[] = [];
    try { paths = await invoke<string[]>("clipboard_file_paths") ?? []; }
    catch { /* Native file lookup must not block event-provided text/images. */ }
    if (terminal !== termRef.current || target !== backendRef.current || !activeRef.current || !inputEnabledRef.current) return;
    if (paths.length) await pasteFiles([], paths);
    else if (files.length && !(files.length === 1 && files[0].type === "image/png")) await pasteFiles(files);
    else if (image) await pasteImage(image);
    else terminal?.paste(text);
  };
  const containerRef = useRef<HTMLDivElement>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const [menu, setMenu] = useState<TerminalMenuPosition | null>(null);
  // Right-click 「下载」: only after the selected text stats as an existing remote file.
  const [download, setDownload] = useState<(RemoteDownloadCandidate & {pending: boolean}) | null>(null);
  const [downloadNotice, setDownloadNotice] = useState<DownloadNotice | null>(null);
  const cwdRef = useRef<string | undefined>(session.restoreCwd);
  const menuGeneration = useRef(0);
  const menuPage = menu ? selectedPage(menu.selection) : null;
  // Task codes: the provider reads refs so the terminal is not rebuilt when the index refreshes.
  const taskIndex = useTaskIndex(taskLinks?.source, taskLinks?.project, !!taskLinks);
  const taskIndexRef = useRef<Map<string, IndexTask> | undefined>(undefined);
  taskIndexRef.current = taskLinks && taskIndex?.project === taskLinks.project ? taskIndex.byCode : undefined;
  const pointerRef = useRef({ x: 0, y: 0, width: 0 });
  const hoveredHttpUrlRef = useRef<string | null>(null);
  const hoveredPathTargetRef = useRef<PageTarget | null>(null);
  const [taskHover, setTaskHover] = useState<TaskHover | null>(null);
  const [taskOpened, setTaskOpened] = useState<{ code: string; seq: number } | null>(null);
  useEffect(() => { setTaskHover(null); setTaskOpened(null); }, [taskLinks?.project, taskLinks?.source.key]);
  const [clipboardError, setClipboardError] = useState<string | null>(null);
  const [clipboardNoticeVersion, setClipboardNoticeVersion] = useState(0);
  const clipboardSuccess =
    clipboardError === "文件已上传并插入路径，确认后按回车发送。" ||
    clipboardError === "截图已上传并插入路径，确认后按回车发送。" ||
    clipboardError === "已复制到本机剪贴板，可直接 Ctrl+V 粘贴。";
  const clipboardPending =
    clipboardError === "正在上传文件…" || clipboardError === "正在上传截图…" || clipboardError === "正在复制…";
  useEffect(() => {
    if (!clipboardSuccess) return;
    const timer = window.setTimeout(() => setClipboardError(null), 4000);
    return () => window.clearTimeout(timer);
  }, [clipboardError, clipboardSuccess, clipboardNoticeVersion]);
  const closeMenu = () => {
    menuGeneration.current++;
    setMenu(null);
    setDownload(null);
    hoveredHttpUrlRef.current = null;
    hoveredPathTargetRef.current = null;
    // Return focus after the menu's focus scope has unmounted.
    requestAnimationFrame(() => termRef.current?.focus());
  };
  /** Resolve the selection against the pane cwd, then stat it (read-only); the menu opens immediately. */
  const prepareDownload = async (selection: string) => {
    const generation = ++menuGeneration.current;
    setDownload(null);
    const pathHover = hoveredPathTargetRef.current?.kind !== "url" ? hoveredPathTargetRef.current?.path : undefined;
    const candidate = downloadCandidate(selection, cwdRef.current)
      ?? (pathHover ? downloadCandidate(pathHover, cwdRef.current) : null);
    const backend = backendRef.current;
    if (local || !candidate || !backend) return;
    setDownload({...candidate, pending: true});
    const entries = await invoke<RemoteEntry[]>("sftp_list", {sessionId: backend, path: parentPath(candidate.path)})
      .catch(() => null);
    if (generation !== menuGeneration.current) return;
    setDownload(isRemoteFile(entries, candidate.path) ? {...candidate, pending: false} : null);
  };
  /** Same transfer path as the SFTP panel: native save dialog, progress events, completion notice. */
  const startDownload = (candidate: RemoteDownloadCandidate) => {
    const backend = backendRef.current;
    if (!backend) return;
    closeMenu();
    const transferId = createTransfer(backend, candidate.name, "download");
    setDownloadNotice({phase: "progress", name: candidate.name, percent: 0, detail: ""});
    const unsubscribe = subscribeTransfers(backend, list => {
      const item = list.find(transfer => transfer.transferId === transferId);
      if (!item || item.status === "error") return;
      if (item.status === "active") {
        setDownloadNotice({phase: "progress", name: candidate.name, percent: transferPercent(item),
          detail: [formatTransferSize(item.transferredBytes), formatTransferSize(item.totalBytes)].filter(Boolean).join(" / ")});
      }
    });
    void (async () => {
      try {
        await waitForTransferListener(backend);
        const localPath = await invoke<string>("sftp_download", {sessionId: backend, remotePath: candidate.path, transferId});
        setDownloadNotice({phase: "done", name: candidate.name, localPath});
      } catch (reason) {
        setDownloadNotice({phase: "error", name: candidate.name, detail: String(reason)});
      } finally {
        unsubscribe();
      }
    })();
  };
  const [initError, setInitError] = useState<string | null>(null);
  const [lastConnectError, setLastConnectError] = useState<string | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);
  const [retrySeed, setRetrySeed] = useState(0);
  const terminalInputEnabled = inputEnabled && !diagnosing;
  useEffect(() => {
    if (!active || !terminalInputEnabled) { setMenu(null); setDownload(null); }
  }, [active, terminalInputEnabled, mobile]);
  useEffect(() => {
    setDiagnosing(false);
  }, [session]);
  const activeRef = useRef(active);
  const inputEnabledRef = useRef(terminalInputEnabled);
  activeRef.current = active;
  inputEnabledRef.current = terminalInputEnabled;
  const onStateChangeRef = useRef(onStateChange);
  const onCwdChangeRef = useRef(onCwdChange);
  const reconnectRef = useRef<(() => void) | null>(null);
  const [connectionState, setConnectionState] =
    useState<ConnectionState>("connecting");

  const connectionStateValue = useRef(connectionState);
  connectionStateValue.current = connectionState;
  useEffect(() => registerTerminal(session.id, text => {
    const terminal = termRef.current;
    if (!terminal || !backendRef.current || connectionStateValue.current !== "connected"
      || !activeRef.current || !inputEnabledRef.current) return false;
    terminal.paste(text);
    terminal.focus();
    return true;
  }), [session.id]);

  useEffect(() => {
    onStateChangeRef.current = onStateChange;
    onCwdChangeRef.current = onCwdChange;
  }, [onStateChange, onCwdChange]);

  // 标签重新激活时重新 fit（display:none 时尺寸为 0）
  useEffect(() => {
    const t = termRef.current;
    if (t) {
      // 非聚焦窗格的光标不闪烁，避免分屏时多个光标一起闪
      t.options.cursorBlink = active && terminalInputEnabled;
    }
    if (!active || !terminalInputEnabled) {
      const textarea = containerRef.current?.querySelector("textarea");
      if (textarea === document.activeElement) textarea?.blur();
      return;
    }
    // 等显示状态与分屏布局提交后再测量，并聚焦真正的文本输入框。
    const frame = requestAnimationFrame(() => {
      fitRef.current?.fit();
      if (!mobile) termRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [active, terminalInputEnabled]);

  // 设置变更热更新（主题/字号/字体）。注意必须逐键赋值：
  // ghostty-web 的 options 是 Proxy，整体替换会绕过 change 处理不触发重绘
  useEffect(() => {
    const t = termRef.current;
    if (!t) return;
    const theme = getTheme(settings.themeId).term;
    // Ghostty merges themes; reset first so old ANSI colors cannot leak into another preset.
    t.options.theme = {};
    t.options.theme = theme;
    if (t.options.fontSize !== settings.fontSize) t.options.fontSize = settings.fontSize;
    t.options.fontFamily = settings.fontFamily;
    fitRef.current?.fit();
  }, [settings]);

  useEffect(() => {
    let disposed = false;
    let term: Terminal | null = null;
    let backendId: string | null = null;
    let terminalWrites: Promise<unknown> = Promise.resolve();
    let lastCwd = session.restoreCwd;
    // session 变化时，先把外部状态点恢复为连接中。
    setInitError(null);
    setLastConnectError(null);
    setConnectionState("connecting");
    onStateChangeRef.current?.(session.id, "connecting");
    let connecting = false;
    let connectionStateRef: ConnectionState = "connecting";
    // 注入钩子后抑制其回显：远端 tty/ZLE 会把我们写入的命令回显回来
    //（常夹杂转义序列），在数据流中识别并剔除，超时兜底放行不丢数据。
    let echoSuppressor: EchoSuppressor | null = null;
    let echoFlushTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnect: () => Promise<void> = async () => {};
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let retryCount = 0;
    let recovering = false;
    const scheduleRecovery = () => {
      if (!session.tmux || disposed || !recovering || retryCount >= 3) return;
      const delay = 2000 * 2 ** retryCount++;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void reconnect();
      }, delay);
    };
    const cleanups: Array<() => void> = [];
    const backendListeners: UnlistenFn[] = [];
    let output: ReturnType<typeof createTerminalOutput> | null = null;

    const updateState = (next: ConnectionState) => {
      if (next === "connected") {
        setLastConnectError(null);
        setInitError(null);
      }
      if (connectionStateRef === next) return;
      connectionStateRef = next;
      if (next !== "connected") setImageHover(null);
      setConnectionState(next);
      onStateChangeRef.current?.(session.id, next);
    };

    const detachBackendListeners = () => {
      backendListeners.splice(0).forEach((unlisten) => unlisten());
      if (echoFlushTimer) clearTimeout(echoFlushTimer);
      echoFlushTimer = null;
      // Preserve pending output before retiring this connection's echo filter.
      const pending = echoSuppressor?.flush();
      echoSuppressor = null;
      if (pending) output?.push(pending);
      output?.flush();
    };

    (async () => {
      try {
      await init(wasmUrl);
      if (disposed || !containerRef.current) return;

      const currentSettings = settingsRef.current;
      const theme = getTheme(currentSettings.themeId).term;
      let t: Terminal;
      t = new Terminal({
        copyOnSelect: false,
        plainTextUrlLinks: false,
        cursorBlink: activeRef.current && inputEnabledRef.current,
        fontSize: currentSettings.fontSize,
        fontFamily: currentSettings.fontFamily,
        theme,
        suppressMouseReport: (event: MouseEvent) => {
          if (event.ctrlKey || event.metaKey) return true;
          if (event.button === 2 && (hoveredHttpUrlRef.current || hoveredPathTargetRef.current || hiddenLinkAt(t, event))) return true;
          return false;
        },
        onLinkClick: (url, event: MouseEvent) => {
          if (event.button !== 0 || !(event.ctrlKey || event.metaKey) || event.detail > 1 || t.getSelection()) return false;
          const href = sanitizeHttpUrl(url);
          if (!href) return false;
          void openExternalHttpUrl(href);
          return true;
        },
      });
      term = t;
      const fit = new FitAddon();
      fitRef.current = fit;
      t.loadAddon(fit);
      let lastMobileFocus = 0;
      // ghostty 的默认 focus 会在 open 时聚焦容器并排队再次聚焦。
      // 在 open 前替换本实例的入口，避免后台异步初始化抢焦点。
      t.focus = () => {
        if (!disposed && activeRef.current && inputEnabledRef.current) {
          const textarea = containerRef.current?.querySelector("textarea");
          if (!textarea) return;
          if (mobile) lastMobileFocus = Date.now();
          textarea.focus({ preventScroll: true });
        }
      };
      t.open(containerRef.current);
      termRef.current = t;
      let linkGeneration = 0;
      {
        const root = containerRef.current;
        const track = (event: MouseEvent) => {
          const rect = root.getBoundingClientRect();
          pointerRef.current = { x: event.clientX - rect.left, y: event.clientY - rect.top, width: rect.width };
        };
        root.addEventListener("mousemove", track, { passive: true });
        cleanups.push(() => root.removeEventListener("mousemove", track));
        // ghostty checks providers in registration order: a path wins over a
        // task code inside it; built-in OSC 8 and URL links keep their priority.
        if (!local && onOpenPageRef.current) {
          const generation = () => linkGeneration;
          const enabled = () => !disposed && connectionStateRef === "connected" && !!backendRef.current && !!onOpenPageRef.current;
          const open = (target: PageTarget, event: MouseEvent) => {
            if (event.button !== 0 || !(event.ctrlKey || event.metaKey) || event.detail > 1 || t.getSelection()) return;
            setTaskHover(null);
            setImageHover(null);
            onOpenPageRef.current?.(target, backendRef.current!);
          };
          let cache: Map<string, string> | undefined;
          const hover = (path: string | null) => {
            if (!cache || !enabled()) return;
            const rect = root.getBoundingClientRect();
            const { x, y } = pointerRef.current;
            setImageHover(path ? { path, sessionId: backendRef.current!, cache, x: rect.left + x, y: rect.top + y } : null);
          };
          const paths = createPathLinkProvider(t, {
            generation, enabled, onActivate: open,
            onHover: target => {
              hoveredPathTargetRef.current = target;
              if (cache) hover(target?.kind === "image" ? target.path : null);
            },
          });
          const provider = { ...paths };
          togglePreview.current = enable => {
            if (enable === !!cache) return;
            cache = enable ? new Map() : undefined;
            if (!enable) setImageHover(null);
            imageRefs.current = configureImageRefs(enable, t, provider, paths, {
              generation, refs: () => enabled() ? imageRefs.current : undefined,
              onHover: hover, onActivate: (path, event) => open({ kind: "image", path }, event),
            });
          };
          togglePreview.current(isPluginEnabled(settingsRef.current, "imagePreview"));
          t.registerLinkProvider?.(provider);
          cleanups.push(() => {
            togglePreview.current?.(false);
            togglePreview.current = undefined;
          });
        }
        t.registerLinkProvider?.(createHttpUrlLinkProvider(t, {
          generation: () => linkGeneration,
          enabled: () => !disposed && connectionStateRef === "connected" && (local ? !!backendRef.current : true),
          onHover: (href) => { hoveredHttpUrlRef.current = href; },
        }));
        t.registerLinkProvider?.(createTaskLinkProvider(t, {
          index: () => taskIndexRef.current,
          onHover: (task) => {
            if (disposed) return;
            const { x, y, width } = pointerRef.current;
            setTaskHover(task ? { task, x: Math.max(8, Math.min(x + 12, width - 340)), y: y + 18 } : null);
          },
          onActivate: (task, event) => {
            // A drag selection ending on a code is a copy, not a click.
            if (disposed || event.button !== 0 || t.getSelection()) return;
            setTaskHover(null);
            setTaskOpened((prev) => ({ code: task.code, seq: (prev?.seq ?? 0) + 1 }));
          },
        }));
      }
      // 滚轮/触摸板：按像素累积换算行数，tmux 等鼠标模式下按行数节流发送滚动报告。
      cleanups.push(attachTerminalWheel(t, containerRef.current, () => settingsRef.current));
      let touch: ReturnType<typeof attachTerminalTouch> | undefined;
      let resizePending = false;
      const sendSize = (cols: number, rows: number) => {
        resizePending = false;
        if (backendId) {
          invoke(terminalCommand("resize"), { sessionId: backendId, cols, rows }).catch(() => {});
        }
      };
      if (mobile) {
        setScrolledBack(false);
        touch = attachTerminalTouch(
          t,
          containerRef.current,
          () => !disposed && activeRef.current && inputEnabledRef.current,
          (size) => {
            fit.fit();
            if (resizePending) sendSize(t.cols, t.rows);
            if (size !== settingsRef.current.fontSize) onMobileFontSizeChangeRef.current?.(size);
          },
        );
        stopTouchMomentum.current = touch.stop;
        const scrollSub = t.onScroll((offset) => setScrolledBack(offset > 0));
        cleanups.push(() => {
          touch?.dispose();
          scrollSub.dispose();
          stopTouchMomentum.current = undefined;
        });
      }
      cleanups.push(trackTerminalInputScroll(t, containerRef.current, () =>
        !disposed && activeRef.current && inputEnabledRef.current && connectionStateRef === "connected", shortcuts));
      const osc52 = createOsc52Scanner((text) => {
        if (!disposed && activeRef.current) void writeClipboardText(text);
      });
      output = createTerminalOutput((data) => {
        t.write(data);
        osc52.push(data);
        imageRefs.current?.afterWrite();
      });
      cleanups.push(() => output?.dispose());
      cleanups.push(trackTerminalIme(t, containerRef.current, () =>
        !disposed && activeRef.current && inputEnabledRef.current));
      {
        const root = containerRef.current;
        let selectionStarted = false;
        const start = (event: MouseEvent) => {
          selectionStarted =
            event.button === 0 &&
            event.target instanceof HTMLCanvasElement &&
            activeRef.current &&
            inputEnabledRef.current &&
            (event.shiftKey || !t.hasMouseTracking());
        };
        const copySelection = () => {
          if (disposed || !activeRef.current || !inputEnabledRef.current)
            return;
          const text = t.getSelection();
          if (text) void writeClipboardText(text);
        };
        // Registered after the terminal's mouseup handler, so selection is finalized.
        const finish = (event: MouseEvent) => {
          const started = selectionStarted;
          selectionStarted = false;
          if (started && event.button === 0 && event.detail < 2)
            copySelection();
        };
        const multiClick = (event: MouseEvent) => {
          if (
            event.button === 0 &&
            event.detail >= 2 &&
            event.target instanceof HTMLCanvasElement &&
            (event.shiftKey || !t.hasMouseTracking())
          )
            copySelection();
        };
        root.addEventListener("mousedown", start, true);
        root.addEventListener("click", multiClick);
        document.addEventListener("mouseup", finish);
        cleanups.push(() => {
          root.removeEventListener("mousedown", start, true);
          root.removeEventListener("click", multiClick);
          document.removeEventListener("mouseup", finish);
          clipboardWriteRevision.current++;
        });
      }
      fit.fit();
      fit.observeResize();

      // 将点击统一引导到 textarea，让 Chromium 原生输入法接管组合输入。
      {
        const root = containerRef.current;
        root.removeAttribute("contenteditable");
        const textarea = root.querySelector("textarea");
        if (mobile && textarea) {
          textarea.autocapitalize = "off";
          textarea.autocomplete = "off";
          textarea.spellcheck = false;
          textarea.setAttribute("autocorrect", "off");
          const releaseInputAfterImeDismiss = (event: Event) => {
            const dismissedAt = (event as CustomEvent<number>).detail;
            // Android may keep the editable focused after Back and reopen its IME
            // during a swipe. Ignore dismissal events queued before a newer tap.
            if (dismissedAt > lastMobileFocus && document.activeElement === textarea) {
              textarea.blur();
            }
          };
          window.addEventListener("dssh-android-ime-hidden", releaseInputAfterImeDismiss);
          cleanups.push(() => window.removeEventListener("dssh-android-ime-hidden", releaseInputAfterImeDismiss));
        }
        const focusHandler = (e: MouseEvent) => {
          if (e.button !== 0 || !inputEnabledRef.current) return;
          e.preventDefault();
          textarea?.focus({ preventScroll: true });
        };
        if (!mobile) {
          root.addEventListener("mousedown", focusHandler);
          cleanups.push(() => root.removeEventListener("mousedown", focusHandler));
        }

        // 粘贴/文本输入在 DOM 入口拦截。onData 还承载 DSR 等协议回复，
        // 不能按窗格焦点整体截断，否则后台 shell 可能一直等待回复。
        const guardInput = (event: Event) => {
          if (activeRef.current && inputEnabledRef.current) return;
          event.preventDefault();
          event.stopImmediatePropagation();
        };
        for (const type of ["paste", "beforeinput", "input"]) {
          root.addEventListener(type, guardInput, true);
          cleanups.push(() => root.removeEventListener(type, guardInput, true));
        }

        // 双击图片 → 单独窗口预览（单击仍留给文本选择）
        const canvas = root.querySelector("canvas");
        if (desktopFeatures && canvas) {
          const dblHandler = (e: MouseEvent) => {
            const img = findImageAtPoint(t, canvas, e.clientX, e.clientY);
            if (img) {
              invoke("open_image_preview", {
                dataUrl: img.dataUrl,
                width: img.width,
                height: img.height,
              }).catch(() => {});
            }
          };
          canvas.addEventListener("dblclick", dblHandler);
          cleanups.push(() =>
            canvas.removeEventListener("dblclick", dblHandler),
          );
        }
        if (!mobile) t.focus();
      }

      // 断线时只消费 R/r，其余按键全部拦截，避免写入已经失效的会话。
      t.attachCustomKeyEventHandler((event: KeyboardEvent) => {
        if (!inputEnabledRef.current || !activeRef.current) return true;
        if (isComposingKey(event)) return undefined;
        if (matchShortcut(event, shortcuts())) return false;
        if (connectionStateRef !== "disconnected") return undefined;
        if (
          event.type === "keydown" &&
          event.key.toLowerCase() === "r" &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          !event.repeat
        ) {
          event.preventDefault();
          reconnectRef.current?.();
        }
        return true;
      });

      // 输入和 resize 回调始终复用这个 Terminal；连接断开时 backendId 会被清空。
      const writeTerminal = (data: string) => {
        if (backendId) {
          const sessionId = backendId;
          terminalWrites = terminalWrites.then(() => disposed || backendId !== sessionId ? undefined :
            invoke(terminalCommand("write"), { sessionId, data })).catch(() => {});
        }
      };
      const consumeModifiers = () => {
        const { ctrl, alt } = modifierRef.current;
        if (ctrl === "once" || alt) updateModifiers(ctrl === "locked" ? ctrl : "off", false);
      };
      if (mobile) {
        sendMobileKey.current = (key) => {
          if (!backendId || connectionStateRef !== "connected" || !activeRef.current || !inputEnabledRef.current) return;
          const { ctrl, alt } = modifierRef.current;
          t.focus();
          if (key === "Ctrl") updateModifiers(ctrl === "off" ? "once" : "off", alt);
          else if (key === "Alt") updateModifiers(ctrl, !alt);
          else {
            t.scrollToBottom();
            writeTerminal(encodeTerminalButton(key, ctrl !== "off", alt, t.getMode(1)));
            consumeModifiers();
          }
        };
        cleanups.push(() => { sendMobileKey.current = undefined; });
      }
      const dataSub = t.onData((data) => {
        const { ctrl, alt } = modifierRef.current;
        if (mobile && (ctrl !== "off" || alt)) {
          const modified = encodeTerminalText(data, ctrl !== "off", alt);
          if (modified !== null) {
            consumeModifiers();
            writeTerminal(modified);
            return;
          }
        }
        writeTerminal(data);
      });
      cleanups.push(() => dataSub.dispose());
      const resizeSub = t.onResize(
        ({ cols, rows }: { cols: number; rows: number }) => {
          // Reflow changes absolute row coordinates and does not clear ghostty's link cache.
          linkGeneration++;
          if (touch?.isPinching()) {
            resizePending = true;
          } else {
            sendSize(cols, rows);
          }
        },
      );
      cleanups.push(() => resizeSub.dispose());

      const { server } = session;
      const connect = async (): Promise<void> => {
        if (disposed || connecting) return;
        connecting = true;
        linkGeneration++;
        updateState("connecting");

        let newBackendId: string;
        try {
          newBackendId = detachedId ? await invoke<string>("tab_connect", { id: detachedId, cols: t.cols, rows: t.rows }) : local ? await invoke<string>("local_connect", { cols: t.cols, rows: t.rows, cwd: lastCwd ?? null, tmux: session.tmux ? { id: session.tmux.id, created: session.tmux.created } : null, tmuxWorkdir: session.tmuxWorkdir ?? null }) : await invoke<string>("ssh_connect", {
            params: {
              host: server.host,
              port: server.port,
              username: server.username,
              authMethod: server.authMethod,
              // 密码不在前端持有：后端按 serverId 从 keyring 取；私钥模式传路径
              secret:
                server.authMethod === "publicKey"
                  ? (server.keyPath ?? null)
                  : null,
              passphrase: null,
              serverId: server.id,
              cols: t.cols,
              rows: t.rows,
              tmux: session.tmux
                ? { id: session.tmux.id, created: session.tmux.created }
                : null,
              tmuxWorkdir: session.tmuxWorkdir ?? null,
            },
          });
        } catch (e) {
          connecting = false;
          if (disposed) return;
          setLastConnectError(String(e));
          backendId = null;
          backendRef.current = null;
          onBackendReady(session.id, null);
          updateState("disconnected");
          t.write(`\x1b[31m✗ ${String(e)}\x1b[0m\r\n`);
          scheduleRecovery();
          return;
        }

        if (disposed) {
          invoke(terminalCommand("disconnect"), { sessionId: newBackendId }).catch(() => {});
          return;
        }

        // A reconnect creates a new PTY, unlike a process exit on the old one.
        // Retain old results while disconnected, but never transplant them.
        removeTask(session.id);
        backendId = newBackendId;
        backendRef.current = newBackendId;
        onBackendReady(session.id, newBackendId);

        // 先注册 exit，再注册 data，确保连接刚建立就断开时仍能反馈给 UI。
        try {
          const exitUnlisten = await listen<number>(
            `${protocol}://${newBackendId}/exit`,
            (e: { payload: number }) => {
              // 旧连接排队中的事件不能影响新连接。
              if (backendId !== newBackendId || disposed) return;
              backendId = null;
              backendRef.current = null;
              detachBackendListeners();
              onBackendReady(session.id, null);
              updateState("disconnected");
              endTaskTerminal(session.id);
              reportTask(
                session.id,
                taskName,
                "disconnected",
                local ? "本地 shell 已退出" : "SSH 终端连接已断开，远程任务可能仍在运行",
              );
              const msg =
                e.payload >= 0 ? `进程退出 (exit=${e.payload})` : "连接已断开";
              t.write(
                `\r\n\x1b[33m⟫ ${msg}\r\n⟫ [已断开] 按 R 或点此重连\x1b[0m\r\n`,
              );
              // 从后端会话表移除已失效句柄，避免重连留下旧连接。
              invoke(terminalCommand("disconnect"), { sessionId: newBackendId }).catch(
                () => {},
              );
              if (session.tmux && e.payload < 0) {
                recovering = true;
                scheduleRecovery();
              }
            },
          );
          if (disposed || backendId !== newBackendId) {
            exitUnlisten();
            return;
          }
          backendListeners.push(exitUnlisten);

          let oscCarry = "";
          const handleChunk = (chunk: string) => {
            const scanned = scanOsc7(oscCarry, chunk);
            oscCarry = scanned.carry;
            if (scanned.path) {
              lastCwd = scanned.path;
              cwdRef.current = scanned.path;
              onCwdChangeRef.current?.(session.id, scanned.path);
            }
            output!.push(chunk);
          };
          const dataUnlisten = await listen<string>(
            `${protocol}://${newBackendId}/data`,
            (e: { payload: string }) => {
              if (backendId !== newBackendId || disposed) return;
              // Run before the VT renderer: a 7501 probe reply must precede a
              // following device-attributes reply, including in background tabs.
              for (const reply of ingestTaskOutput(session.id, taskName, e.payload, { tmux: !!session.tmux })) {
                writeTerminal(reply);
              }
              let payload = e.payload;
              // 剔除注入钩子的回显（可跨事件截断、可夹杂转义序列）
              if (echoSuppressor) {
                payload = echoSuppressor.process(payload);
                if (!echoSuppressor.active) {
                  echoSuppressor = null;
                  if (echoFlushTimer) {
                    clearTimeout(echoFlushTimer);
                    echoFlushTimer = null;
                  }
                }
              }
              if (payload) handleChunk(payload);
            },
          );
          if (disposed || backendId !== newBackendId) {
            dataUnlisten();
            return;
          }
          backendListeners.push(dataUnlisten);

          await invoke(terminalCommand("start"), { sessionId: newBackendId });
          if (disposed || backendId !== newBackendId) return;
          // An attached tmux pane may be running vim, a REPL or a foreground job.
          // Never inject shell initialization into it.
          if (session.tmux || local || mobile) {
            recovering = false;
            retryCount = 0;
            updateState("connected");
            return;
          }

          // 监听准备好后再注入，避免快速回显丢失前缀，导致过滤失效。
          // 使用 shell 实际输出的 OSC 标记结束过滤，不依赖整行回显一致。
          const marker = `dssh-init-${crypto.randomUUID()}`;
          echoSuppressor = createEchoSuppressor(
            "__dssh_osc7",
            `\x1b]1337;${marker}\x07`,
          );
          if (echoFlushTimer) clearTimeout(echoFlushTimer);
          echoFlushTimer = setTimeout(() => {
            echoFlushTimer = null;
            if (echoSuppressor && !disposed) {
              const pending = echoSuppressor.flush();
              echoSuppressor = null;
              if (pending) handleChunk(pending);
            }
          }, 6000);
          const command =
            OSC7_HOOK.slice(0, -1) + `; export DSSH_PANE_ID='${session.id.replace(/'/g, "'\"'\"'")}'` +
            ` DSSH_CONNECTION_ID='${newBackendId.replace(/'/g, "'\"'\"'")}'` +
            `; printf '\\033]1337;${marker}\\007'` +
            restoreDirectoryCommand(lastCwd) + "; __dssh_osc7\r";
          await invoke(terminalCommand("write"), { sessionId: newBackendId, data: command });
          if (!disposed && backendId === newBackendId) updateState("connected");
        } catch (e) {
          detachBackendListeners();
          if (backendId === newBackendId) {
            setLastConnectError(String(e));
            backendId = null;
            backendRef.current = null;
            onBackendReady(session.id, null);
            updateState("disconnected");
            endTaskTerminal(session.id);
            t.write(`\x1b[31m✗ 初始化终端失败：${String(e)}\x1b[0m\r\n`);
            invoke(terminalCommand("disconnect"), { sessionId: newBackendId }).catch(
              () => {},
            );
          }
        } finally {
          connecting = false;
        }
      };

      reconnect = async () => {
        if (connectionStateRef !== "disconnected") return;
        await connect();
      };
      reconnectRef.current = () => {
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = null;
        recovering = false;
        retryCount = 0;
        void reconnect();
      };

      await connect();
      } catch (e) {
        if (disposed) return;
        const msg = String(e);
        setInitError(msg);
        setLastConnectError(msg);
        updateState("disconnected");
        void invoke("desktop_report_error", {
          message: `Terminal init failed: ${msg}`,
          stack: e instanceof Error ? (e.stack ?? "") : "",
        }).catch(() => {});
        if (term) {
          try {
            term.write(`\x1b[31m✗ 终端初始化失败：${msg}\x1b[0m\r\n`);
          } catch {
            // Terminal failed before canvas mount; error alert block is rendered instead.
          }
        }
      }
    })();

    const onWindowResize = () => fitRef.current?.fit();
    window.addEventListener("resize", onWindowResize);

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectRef.current = null;
      window.removeEventListener("resize", onWindowResize);
      detachBackendListeners();
      cleanups.forEach((fn) => fn());
      if (backendId) {
        endTaskTerminal(session.id);
        onBackendReady(session.id, null);
        invoke(terminalCommand("disconnect"), { sessionId: backendId }).catch(() => {});
      }
      backendRef.current = null;
      fitRef.current = null;
      termRef.current = null;
      term?.dispose();
    };
    // settings 有独立的热更新 effect，这里只需会话变化时重建
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, mobile, retrySeed]);

  const isDisconnected = connectionState === "disconnected";
  const terminalView = (
    <div className="terminal-view" style={{ position: "relative" }}>
      <div
        ref={containerRef}
        style={{ width: "100%", height: "100%" }}
        onKeyDownCapture={(event) => {
          if (mobile) return;
          if (active && inputEnabled) focusTask(session.id);
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            active &&
            inputEnabled
          )
            reportTask(
              session.id,
              taskName,
              "running",
              "已发送输入，等待终端响应",
              true,
            );
          if (
            (event.ctrlKey || event.metaKey) &&
            event.shiftKey &&
            event.key.toLowerCase() === "c" &&
            active &&
            inputEnabled
          ) {
            event.preventDefault();
            event.stopPropagation();
            void copyText();
            return;
          }
          if (
            (event.ctrlKey || event.metaKey) &&
            event.key.toLowerCase() === "v" &&
            active &&
            inputEnabled
          ) {
            // WebKit must keep its native paste event on macOS and Linux. The paste
            // capture below routes the event's text, files and images.
            if ((event.metaKey && !event.ctrlKey) || /Linux/i.test(navigator.platform)) return;
            event.preventDefault();
            event.stopPropagation();
            void pasteClipboard();
          }
        }}
        onPasteCapture={(event) => {
          if (mobile) return;
          const files = Array.from(event.clipboardData?.files ?? []);
          if (/Mac|Linux/i.test(navigator.platform) && active && inputEnabled) {
            event.preventDefault();
            event.stopPropagation();
            const image = [...(event.clipboardData?.items ?? [])]
              .find((item) => item.type === "image/png")?.getAsFile()
              ?? files.find((file) => file.type === "image/png") ?? null;
            void pasteNativeData(files, image, event.clipboardData?.getData("text/plain") ?? "");
            return;
          }
          if (files.length && !(files.length === 1 && files[0].type === "image/png") && active && inputEnabled) {
            event.preventDefault();
            event.stopPropagation();
            void pasteFiles(files);
            return;
          }
          const image = [...(event.clipboardData?.items ?? [])]
            .find((item) => item.type === "image/png")
            ?.getAsFile();
          if (image && active && inputEnabled) {
            event.preventDefault();
            event.stopPropagation();
            void pasteImage(image);
          }
        }}
        onContextMenuCapture={(event) => {
          event.preventDefault();
          // Intercept before ghostty's canvas handler attempts a native image menu.
          event.stopPropagation();
          if (mobile || !inputEnabled || !termRef.current) return;
          setClipboardError(null);
          const selection = termRef.current.getSelection();
          setMenu({
            x: event.clientX,
            y: event.clientY,
            selection,
            // Fixed at click time: a later mouse move must not change the target.
            link: hiddenLinkAt(termRef.current, event.nativeEvent) ?? hoveredHttpUrlRef.current,
          });
          void prepareDownload(selection);
        }}
      />
      {taskLinks && (
        <TerminalTaskLayer
          source={taskLinks.source}
          project={taskLinks.project}
          hover={taskHover}
          opened={taskOpened}
          onClose={() => setTaskOpened(null)}
        />
      )}
      {menu && (() => {
        const browserRaw = menu.link ?? menu.selection ?? (menuPage?.kind === "url" ? menuPage.url : "");
        const browserHref = sanitizeHttpUrl(browserRaw);
        return (
        <TerminalContextMenu
          position={menu}
          onOpenInBrowser={browserHref ? () => {
            closeMenu();
            void openExternalHttpUrl(browserHref);
          } : undefined}
          onCopyLink={menu.link ? () => {
            const link = menu.link!;
            closeMenu();
            void writeClipboardText(link);
          } : undefined}
          onOpenPage={onOpenPage && menuPage && menuPage.kind !== "url" &&
            (!local && connectionState === "connected")
            ? () => {
              closeMenu();
              onOpenPage(menuPage, backendRef.current ?? "");
            } : undefined}
          download={download ? {pending: download.pending, onClick: () => startDownload(download)} : undefined}
          canPaste={connectionState === "connected" && terminalInputEnabled}
          onCopyTmux={() => {
            closeMenu();
            void copyText(true);
          }}
          onPasteImage={() => {
            closeMenu();
            void pasteImage();
          }}
          onClose={closeMenu}
          onCopy={async () => {
            const text = menu.selection;
            closeMenu();
            if (text) await writeClipboardText(text);
          }}
          onPaste={() => {
            closeMenu();
            void pasteClipboard();
          }}
          onSelectAll={() => {
            termRef.current?.selectAll();
            closeMenu();
          }}
        />
        );
      })()}
      {mobile && scrolledBack && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mobile-terminal-bottom"
          onClick={() => {
            stopTouchMomentum.current?.();
            termRef.current?.scrollToBottom();
          }}
        >
          <ArrowDownToLine size={16} aria-hidden="true" />
          回到底部
        </Button>
      )}
      {downloadNotice && <TerminalDownloadNotice notice={downloadNotice} onClose={() => setDownloadNotice(null)}/>}
      {clipboardError && (
        <div
          className={`terminal-clipboard-error${clipboardSuccess ? " is-success" : ""}`}
          role={clipboardSuccess || clipboardPending ? "status" : "alert"}
        >
          <span
            className={`terminal-notice-icon${clipboardPending ? " is-pending" : ""}`}
            aria-hidden="true"
          >
            {clipboardPending ? "" : clipboardSuccess ? "✓" : "!"}
          </span>
          <span className="terminal-notice-text">{clipboardError}</span>
          <Button
            variant="ghost"
            size="icon-sm"
            type="button"
            title="关闭提示"
            aria-label="关闭剪贴板提示"
            onClick={() => setClipboardError(null)}
          >
            <IconClose size={14} />
          </Button>
        </div>
      )}
      {previewEnabled && imageHover && <ImageThumbnail key={imageHover.path} {...imageHover}/>}
      {initError && !termRef.current && (
        <div className="terminal-init-error" role="alert">
          ✗ 终端初始化失败：{initError}
        </div>
      )}
      {connectionState === "connecting" && (
        <div className="terminal-connection-status" role="status">
          {mobile ? "正在连接…" : local ? "正在启动本地 shell…" : `正在连接 ${session.server.username}@${session.server.host}:${session.server.port}…`}
        </div>
      )}
      {isDisconnected && (
        <div
          style={{
            position: "absolute",
            left: "50%",
            bottom: "18px",
            transform: "translateX(-50%)",
            zIndex: 2,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexWrap: "wrap",
            gap: "8px",
            maxWidth: "calc(100% - 24px)",
          }}
        >
          <Button
            variant="outline"
            size="sm"
            type="button"
            onClick={() => {
              if (reconnectRef.current) reconnectRef.current();
              else setRetrySeed((value) => value + 1);
            }}
            style={{
              padding: "7px 16px",
              border: "1px solid #d8a31a",
              borderRadius: "4px",
              background: "rgba(45, 35, 10, 0.95)",
              color: "#ffd866",
              font: "inherit",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            [已断开] 点此重连
          </Button>
          {!local && !detachedId && (
            <Button
              variant="outline"
              size="sm"
              type="button"
              onClick={() => setDiagnosing(true)}
              style={{
                padding: "7px 14px",
                border: "1px solid var(--ui-border)",
                borderRadius: "4px",
                background: "var(--ui-panelAlt)",
                color: "var(--ui-fg)",
                font: "inherit",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              诊断连接
            </Button>
          )}
        </div>
      )}
      {diagnosing && !local && !detachedId && (
        <ConnectionDiagnosticsDialog
          server={session.server}
          lastError={lastConnectError ?? undefined}
          onClose={() => setDiagnosing(false)}
        />
      )}
    </div>
  );

  return mobile ? (
    <div className="mobile-terminal-stack">
      {terminalView}
      <MobileTerminalKeys
        {...modifiers}
        disabled={connectionState !== "connected" || !active || !terminalInputEnabled}
        onKey={(key) => sendMobileKey.current?.(key)}
        onLock={() => updateModifiers("locked", modifierRef.current.alt)}
      />
    </div>
  ) : terminalView;
}
