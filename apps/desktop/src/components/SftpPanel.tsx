import { desktopFeatures } from "../lib/platform";
import { AppDialog } from "./ui/app-dialog";
import { confirmAction } from "../lib/confirm";
import "./SftpPanel.css";
import { Alert } from "./ui/alert";
import { PositionedMenu, MenuItem } from "./ui/positioned-menu";
import {
  X as UiX,
  Pencil as UiPencil,
  Download as UiDownload,
  RefreshCw as UiRefreshCw,
} from "lucide-react";
import { Textarea } from "./ui/textarea";
import { Input } from "./ui/input";
import { Button } from "./ui/button";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { selectedPage, type PageTarget } from "../lib/webPages";
import { IconClose, IconFolder, IconFile, IconChevronRight } from "./Icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { SFTP_SYNC_CWD_EVENT, SFTP_SYNC_CWD_KEY } from "../lib/syncUi";
import { createPortal } from "react-dom";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  createTransfer,
  dismissTransfer,
  formatTransferSize,
  subscribeTransfers,
  transferPercent,
  waitForTransferListener,
  type Transfer,
} from "../lib/transfers";
import {
  FolderConflictDialog,
  TreeTransferItem,
  type ConflictPolicy,
  type LocalConflict,
} from "./SftpTreeTransfer";

interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size?: number | null;
  mtime?: number | null;
  permissions?: number | null;
}

interface SftpPanelProps {
  sessionId: string;
  serverId?: string;
  /** 前端窗格标识：重连后不变，普通会话只在本次运行内记住目录。 */
  paneId?: string;
  /** tmux 会话按服务器与名称持久记住目录，不使用易变的后端连接 ID。 */
  tmuxSessionName?: string;
  /** 当前聚焦窗格的远端终端目录（OSC 7 上报，未知时为 undefined） */
  terminalCwd?: string;
  onClose: () => void;
  onOpenPage?: (target: PageTarget, sessionId: string) => void;
  headerActions?: ReactNode;
}

function readSyncTerminalCwd(): boolean {
  try {
    return localStorage.getItem(SFTP_SYNC_CWD_KEY) === "true";
  } catch {
    return false;
  }
}

function writeSyncTerminalCwd(enabled: boolean): void {
  try {
    localStorage.setItem(SFTP_SYNC_CWD_KEY, String(enabled));
    window.dispatchEvent(new Event(SFTP_SYNC_CWD_EVENT));
  } catch {
    /* storage is optional */
  }
}

// 普通窗格不写入持久存储，应用重启后从自己的终端目录重新打开。
const rememberedPaneDirectories = new Map<string, string>();

function validDirectory(path: string | null | undefined): path is string {
  return !!path?.startsWith("/") && !path.includes("\0");
}

interface DragDropPayload {
  paths: string[];
  position?: { x: number; y: number };
}

const panelStyle: CSSProperties = {
  boxSizing: "border-box",
  width: 320,
  height: "100%",
  minHeight: 240,
  display: "flex",
  flexDirection: "column",
  background: "var(--ui-panelAlt)",
  color: "var(--ui-fg)",
  borderLeft: "1px solid var(--ui-border)",
  fontFamily: "system-ui, sans-serif",
  fontSize: 13,
};

const buttonStyle: CSSProperties = {
  border: "1px solid var(--ui-border)",
  borderRadius: 4,
  padding: "4px 7px",
  background: "var(--ui-panel)",
  color: "var(--ui-fg)",
  cursor: "pointer",
  fontSize: 12,
};

function joinRemotePath(directory: string, name: string): string {
  if (directory === "/") return `/${name}`;
  return `${directory.replace(/\/$/, "")}/${name}`;
}

function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function formatSize(size: number | null | undefined, isDir: boolean): string {
  if (isDir || size == null) return "—";
  if (size < 1024) return `${size} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = size;
  let unit = -1;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** 去掉已被选中的祖先目录覆盖的项，避免同一文件被下载两次。 */
export function topLevelSelection<T extends { path: string; isDir: boolean }>(items: T[]): T[] {
  return items.filter(
    (item) =>
      !items.some(
        (other) =>
          other !== item && other.isDir && item.path.startsWith(`${other.path.replace(/\/$/, "")}/`),
      ),
  );
}

function readConcurrency(): number {
  try {
    const value = Number(localStorage.getItem("dssh.sftp.concurrency") ?? "8");
    return Number.isInteger(value) && value >= 1 && value <= 16 ? value : 8;
  } catch {
    return 8;
  }
}

function formatTime(mtime: number | null | undefined): string {
  if (mtime == null) return "—";
  const date = new Date(mtime * 1000);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString();
}

export default function SftpPanel({
  sessionId,
  serverId,
  paneId,
  tmuxSessionName,
  terminalCwd,
  onClose,
  onOpenPage,
  headerActions,
}: SftpPanelProps) {
  const [fileMenu, setFileMenu] = useState<{
    entry: FileEntry;
    x: number;
    y: number;
  } | null>(null);
  useEffect(() => {
    if (!fileMenu) return;
    const close = () => setFileMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, [fileMenu]);
  const panelRef = useRef<HTMLElement>(null);
  const [dropDirectory, setDropDirectory] = useState<string | null>(null);
  const remoteDrag = useRef<{
    entry: FileEntry; x: number; y: number; pointerId: number; active: boolean;
  } | null>(null);
  const suppressDragClick = useRef(false);
  const movePending = useRef(false);
  const [showHidden, setShowHidden] = useState(
    () => localStorage.getItem("dssh.sftp.hidden") !== "false",
  );
  const [treeMode, setTreeMode] = useState(true);
  const [filter, setFilter] = useState("");
  const [children, setChildren] = useState<Record<string, FileEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [pathInput, setPathInput] = useState("");
  const [application, setApplication] = useState(
    () => localStorage.getItem("dssh.sftp.application") ?? "",
  );
  const [options, setOptions] = useState(false);
  const [openingCode, setOpeningCode] = useState(false);
  const [editor, setEditor] = useState<{
    path: string;
    original: string;
    content: string;
  } | null>(null);
  const [markdownMode, setMarkdownMode] = useState<"preview" | "edit">(
    "preview",
  );
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent("dssh-file-editor", { detail: !!editor }),
    );
    return () => {
      window.dispatchEvent(
        new CustomEvent("dssh-file-editor", { detail: false }),
      );
    };
  }, [!!editor]);
  const [panePaths, setPanePaths] = useState<
    { id: string; path: string; command: string }[]
  >([]);
  const paneDirectories = useMemo(() => {
    const directories = new Map<string, { path: string; ids: string[]; commands: string[] }>();
    for (const pane of panePaths) {
      const directory = directories.get(pane.path) ?? { path: pane.path, ids: [], commands: [] };
      directory.ids.push(pane.id);
      if (!directory.commands.includes(pane.command)) directory.commands.push(pane.command);
      directories.set(pane.path, directory);
    }
    return Array.from(directories.values(), (directory) => ({
      path: directory.path,
      id: directory.ids.join(", "),
      command: directory.commands.join(" / "),
    }));
  }, [panePaths]);
  const requestId = useRef(0);
  const [currentPath, setCurrentPath] = useState("/");
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [selectedPath, setSelectedPathState] = useState<string | null>(null);
  /** 多选（Ctrl/⌘ 点击切换，Shift 点击连选）；单击时只含当前项。 */
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const setSelectedPath = (path: string | null) => {
    setSelectedPathState(path);
    setSelectedPaths(path ? [path] : []);
  };
  const [concurrency, setConcurrency] = useState(readConcurrency);
  const [conflictPrompt, setConflictPrompt] = useState<{
    localDir: string;
    conflicts: LocalConflict[];
    resolve: (policy: ConflictPolicy | null) => void;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNoticeState] = useState<{ message: string; localPath?: string } | null>(null);
  const setNotice = (message: string | null, localPath?: string) =>
    setNoticeState(message === null ? null : { message, localPath });
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  useEffect(() => {
    if (!notice || notice.localPath) return;
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  const visibleTransfers = transfers;
  /** 同步终端目录：终端 cd 时面板自动跳到同一目录（全局持久，默认关） */
  const [followTerminal, setFollowTerminal] = useState(readSyncTerminalCwd);
  useEffect(() => {
    const sync = () => setFollowTerminal(readSyncTerminalCwd());
    window.addEventListener(SFTP_SYNC_CWD_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(SFTP_SYNC_CWD_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  const toggleFollowTerminal = () => {
    setFollowTerminal((previous) => {
      const next = !previous;
      writeSyncTerminalCwd(next);
      return next;
    });
  };
  const [loading, setLoading] = useState(false);
  const activeTransfers = transfers.filter(
    (transfer) => transfer.status === "active",
  );

  useEffect(() => {
    if (!sessionId) return;
    return subscribeTransfers(sessionId, setTransfers);
  }, [sessionId]);
  const currentPathRef = useRef(currentPath);
  const directoryStorageKey = serverId && tmuxSessionName
    ? `dssh.sftp.last-directory.tmux.${JSON.stringify([serverId, tmuxSessionName])}`
    : undefined;
  const paneDirectoryKey = paneId ? JSON.stringify([serverId, paneId]) : undefined;
  // 只在会话初始化时取 cwd；普通 cd 不应覆盖用户手动选的目录。
  const terminalCwdRef = useRef(terminalCwd);
  terminalCwdRef.current = terminalCwd;

  const loadDirectory = useCallback(
    async (path: string) => {
      if (!sessionId) return; // 会话尚未建立
      const request = ++requestId.current;
      setLoading(true);
      setError(null);
      try {
        const result = await invoke<FileEntry[]>("sftp_list", {
          sessionId,
          path,
        });
        if (request !== requestId.current) return;
        setChildren({});
        setExpanded(new Set());
        setPathInput(path);
        setEntries(result);
        currentPathRef.current = path;
        setCurrentPath(path);
        setSelectedPath(null);
        if (validDirectory(path)) {
          if (directoryStorageKey) {
            try { localStorage.setItem(directoryStorageKey, path); } catch {}
          } else if (paneDirectoryKey) {
            rememberedPaneDirectories.set(paneDirectoryKey, path);
          }
        }
        return true;
      } catch (reason) {
        if (request !== requestId.current) return;
        setError(String(reason));
        return false;
      } finally {
        if (request === requestId.current) setLoading(false);
      }
    },
    [sessionId, directoryStorageKey, paneDirectoryKey],
  );

  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    const restore = async () => {
      let saved: string | null = null;
      try {
        saved = directoryStorageKey ? localStorage.getItem(directoryStorageKey)
          : paneDirectoryKey ? rememberedPaneDirectories.get(paneDirectoryKey) ?? null : null;
      } catch {}
      const cwd = terminalCwdRef.current;
      for (const path of new Set([saved, cwd])) {
        if (!validDirectory(path)) continue;
        const result = await loadDirectory(path);
        if (!live || result !== false) return;
      }
      const ticket = requestId.current;
      let home = "/";
      try { home = await invoke<string>("sftp_home", {sessionId}); } catch {}
      if (live && ticket === requestId.current) await loadDirectory(home);
    };
    void restore();
    return () => { live = false; requestId.current++; };
  }, [loadDirectory, sessionId, directoryStorageKey, paneDirectoryKey]);

  // 跟随模式：终端目录变化且与面板当前目录不同时自动跳转
  useEffect(() => {
    if (
      followTerminal &&
      terminalCwd &&
      terminalCwd !== currentPathRef.current
    ) {
      void loadDirectory(terminalCwd);
    }
  }, [followTerminal, terminalCwd, loadDirectory]);

  const uploadFiles = useCallback(
    async (paths: string[], destination = currentPathRef.current) => {
      if (paths.length === 0) return;
      setError(null);
      setNotice(null);
      try {
        const existing = await invoke<FileEntry[]>("sftp_list", {
          sessionId,
          path: destination,
        });
        const conflicts = paths
          .map(basename)
          .filter((name) => existing.some((entry) => entry.name === name));
        if (
          conflicts.length &&
          !(await confirmAction("以下文件或文件夹已存在，合并文件夹并覆盖同名文件？\n" + conflicts.join("\n")))
        )
          return;
      } catch (reason) {
        setError(String(reason));
        return;
      }
      const queued = paths.map((localPath) => ({
        localPath,
        remotePath: joinRemotePath(destination, basename(localPath)),
        transferId: createTransfer(sessionId, basename(localPath), "upload"),
      }));
      let failed = false;
      try {
        await waitForTransferListener(sessionId);
      } catch (reason) {
        setError(String(reason));
        return;
      }
      for (const transfer of queued) {
        try {
          await invoke("sftp_upload", {
            sessionId,
            remotePath: transfer.remotePath,
            localPath: transfer.localPath,
            transferId: transfer.transferId,
          });
        } catch (reason) {
          failed = true;
          setError(String(reason));
        }
      }
      if (!failed) await loadDirectory(currentPathRef.current);
    },
    [loadDirectory, sessionId],
  );

  // Both native file drops and remote moves use viewport CSS coordinates.
  const directoryAtPoint = useCallback((x: number, y: number) => {
    const panel = panelRef.current;
    const hit = document.elementFromPoint(x, y);
    if (!panel || !hit || !panel.contains(hit)) return null;
    return hit.closest<HTMLElement>("[data-sftp-drop-directory]")
      ?.dataset.sftpDropDirectory ?? currentPathRef.current;
  }, []);

  useEffect(() => {
    let disposed = false;
    const cleanups: (() => void)[] = [];
    for (const name of ["enter", "over", "leave", "drop"]) {
      void listen<DragDropPayload>(`tauri://drag-${name}`, (event) => {
        if (disposed) return;
        const point = event.payload?.position;
        const ratio = window.devicePixelRatio || 1;
        const destination = name !== "leave" && point
          ? directoryAtPoint(point.x / ratio, point.y / ratio) : null;
        setDropDirectory(name === "drop" ? null : destination);
        if (name === "drop" && destination !== null)
          void uploadFiles(event.payload.paths ?? [], destination);
      }).then((cleanup) => {
        if (disposed) cleanup();
        else cleanups.push(cleanup);
      }).catch((reason) => { if (!disposed) setError(String(reason)); });
    }
    return () => { disposed = true; cleanups.forEach((cleanup) => cleanup()); };
  }, [directoryAtPoint, uploadFiles]);

  const moveEntry = async (entry: FileEntry, destination: string) => {
    const newPath = joinRemotePath(destination, entry.name);
    if (newPath === entry.path || movePending.current) return;
    if (entry.isDir && (destination === entry.path || destination.startsWith(`${entry.path}/`))) {
      setError("不能将文件夹移动到自身或其子目录中。");
      return;
    }
    movePending.current = true;
    setError(null);
    setNotice(null);
    try {
      const existing = await invoke<FileEntry[]>("sftp_list", { sessionId, path: destination });
      if (existing.some((item) => item.name === entry.name)) {
        setError(`目标目录已存在“${entry.name}”，请先重命名后再移动。`);
        return;
      }
      await invoke("sftp_rename", { sessionId, oldPath: entry.path, newPath });
      await loadDirectory(currentPathRef.current);
      setNotice(`已将“${entry.name}”移动到 ${destination}`);
    } catch (reason) {
      setError(String(reason));
    } finally {
      movePending.current = false;
    }
  };

  const cancelRemoteDrag = () => {
    const drag = remoteDrag.current;
    remoteDrag.current = null;
    setDropDirectory(null);
    if (drag && panelRef.current?.hasPointerCapture(drag.pointerId))
      panelRef.current.releasePointerCapture(drag.pointerId);
  };

  useEffect(() => {
    const cancel = () => {
      const drag = remoteDrag.current;
      remoteDrag.current = null;
      setDropDirectory(null);
      if (drag && panelRef.current?.hasPointerCapture(drag.pointerId))
        panelRef.current.releasePointerCapture(drag.pointerId);
    };
    const keydown = (event: KeyboardEvent) => { if (event.key === "Escape") cancel(); };
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", keydown);
    return () => {
      cancel();
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", keydown);
    };
  }, [sessionId]);

  const breadcrumbs = useMemo(() => {
    const parts = currentPath.split("/").filter(Boolean);
    return [
      { label: "/", path: "/" },
      ...parts.map((part, index) => ({
        label: part,
        path: `/${parts.slice(0, index + 1).join("/")}`,
      })),
    ];
  }, [currentPath]);

  const runAction = async (action: () => Promise<void>) => {
    setError(null);
    setNotice(null);
    try {
      await action();
      await loadDirectory(currentPath);
    } catch (reason) {
      setError(String(reason));
    }
  };

  const createDirectory = () => {
    const name = window.prompt("新目录名称");
    if (!name?.trim()) return;
    void runAction(async () => {
      await invoke("sftp_mkdir", {
        sessionId,
        path: joinRemotePath(currentPath, name.trim()),
      });
    });
  };

  const download = (entry: FileEntry, openAfter = false) => {
    const transferId = createTransfer(sessionId, entry.name, "download");
    void (async () => {
      setError(null);
      setNotice(null);
      try {
        await waitForTransferListener(sessionId);
        const localPath = await invoke<string>("sftp_download", {
          sessionId,
          remotePath: entry.path,
          transferId,
        });
        setNotice(`已下载到 ${localPath}`, localPath);
        if (openAfter) {
          await invoke("sftp_open_local", {
            path: localPath,
            application: application || null,
          });
          setNotice(`已下载到 ${localPath}，已交给本地应用打开（修改不会自动回传）`, localPath);
        }
      } catch (reason) {
        setError(String(reason));
      }
    })();
  };

  /** 文件夹 / 多选下载：选本地目录 → 一次性处理冲突 → 作为一个传输项递归下载。 */
  const downloadTree = async (selected: FileEntry[]) => {
    const items = topLevelSelection(selected);
    if (!items.length) return;
    setError(null);
    setNotice(null);
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: items.length === 1 ? `将“${items[0].name}”下载到…` : `将 ${items.length} 项下载到…`,
      });
      const localDir = Array.isArray(picked) ? picked[0] : picked;
      if (!localDir) return;
      const conflicts = await invoke<LocalConflict[]>("sftp_local_conflicts", {
        localDir,
        entries: items.map((item) => ({ name: item.name, isDir: item.isDir })),
      });
      let policy: ConflictPolicy = "overwrite";
      if (conflicts.length) {
        const chosen = await new Promise<ConflictPolicy | null>((resolve) =>
          setConflictPrompt({ localDir, conflicts, resolve }),
        );
        setConflictPrompt(null);
        if (!chosen) return;
        policy = chosen;
      }
      const label = items.length === 1 ? items[0].name : `${items[0].name} 等 ${items.length} 项`;
      const transferId = createTransfer(sessionId, label, "download", "tree");
      await waitForTransferListener(sessionId);
      const summary = await invoke<{
        canceled: boolean;
        completedFiles: number;
        totalFiles: number;
        failureCount: number;
        localRoots: string[];
      }>("sftp_download_tree", {
        sessionId,
        remotePaths: items.map((item) => item.path),
        localDir,
        transferId,
        policy,
        concurrency,
      });
      if (!summary.canceled)
        setNotice(
          `已下载 ${summary.completedFiles}/${summary.totalFiles} 个文件到 ${summary.localRoots.join("、") || localDir}` +
            (summary.failureCount ? `，${summary.failureCount} 个失败（见传输列表）` : ""),
          localDir,
        );
    } catch (reason) {
      setError(String(reason));
    }
  };

  const selectEntry = (
    entry: FileEntry,
    event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
    order: string[],
  ) => {
    if (event.shiftKey && selectedPath && order.includes(selectedPath)) {
      const [a, b] = [order.indexOf(selectedPath), order.indexOf(entry.path)].sort((x, y) => x - y);
      setSelectedPaths(order.slice(a, b + 1));
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      setSelectedPathState(entry.path);
      setSelectedPaths((old) =>
        old.includes(entry.path) ? old.filter((path) => path !== entry.path) : [...old, entry.path],
      );
      return;
    }
    setSelectedPath(entry.path);
  };

  const cancelTransfer = (transfer: Transfer) => {
    void invoke("cancel_upload", { transferId: transfer.transferId }).catch(
      (reason) => setError(String(reason)),
    );
  };

  const rename = (entry: FileEntry) => {
    const name = window.prompt("新名称", entry.name);
    if (!name?.trim() || name.trim() === entry.name) return;
    void runAction(async () => {
      await invoke("sftp_rename", {
        sessionId,
        oldPath: entry.path,
        newPath: joinRemotePath(
          entry.path.slice(0, entry.path.lastIndexOf("/")) || "/",
          name.trim(),
        ),
      });
    });
  };

  const remove = async (entry: FileEntry) => {
    if (!(await confirmAction(`确定删除“${entry.name}”吗？`))) return;
    void runAction(async () => {
      await invoke("sftp_delete", {
        sessionId,
        path: entry.path,
      });
    });
  };

  const enter = (entry: FileEntry) => {
    if (entry.isDir) void loadDirectory(entry.path);
    else {
      const target = selectedPage(entry.path);
      if (onOpenPage && sessionId && target) {
        setFileMenu(null);
        onOpenPage(target, sessionId);
      } else download(entry, desktopFeatures);
    }
  };

  const toggleTree = async (entry: FileEntry) => {
    if (expanded.has(entry.path)) {
      setExpanded(
        (old) => new Set([...old].filter((path) => path !== entry.path)),
      );
      return;
    }
    try {
      const result = await invoke<FileEntry[]>("sftp_list", {
        sessionId,
        path: entry.path,
      });
      setChildren((old) => ({ ...old, [entry.path]: result }));
      setExpanded((old) => new Set([...old, entry.path]));
    } catch (reason) {
      setError(String(reason));
    }
  };
  const editFile = async (entry: FileEntry) => {
    try {
      const text = await invoke<string>("sftp_read_text", {
        sessionId,
        path: entry.path,
      });
      setMarkdownMode("preview");
      setEditor({ path: entry.path, original: text, content: text });
      setError(null);
    } catch (reason) {
      setError(String(reason));
    }
  };
  const visible: (FileEntry & { depth: number })[] = [];
  const flatten = (items: FileEntry[], depth = 0) => {
    for (const entry of items) {
      if (
        entry.name === "." ||
        entry.name === ".." ||
        (!showHidden && entry.name.startsWith("."))
      )
        continue;
      if (
        !filter ||
        entry.isDir ||
        entry.name.toLowerCase().includes(filter.toLowerCase())
      )
        visible.push({ ...entry, depth });
      if (treeMode && expanded.has(entry.path))
        flatten(children[entry.path] ?? [], depth + 1);
    }
  };
  flatten(entries);
  const knownEntries = new Map<string, FileEntry>();
  for (const entry of [...entries, ...Object.values(children).flat()])
    knownEntries.set(entry.path, entry);
  const selectedEntries = selectedPaths
    .map((path) => knownEntries.get(path))
    .filter((entry): entry is FileEntry => !!entry);
  const visibleOrder = visible.map((entry) => entry.path);
  return (
    <aside
      ref={panelRef}
      className="sftp-panel"
      style={panelStyle}
      onPointerMove={(event) => {
        const drag = remoteDrag.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        if (!drag.active && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
        drag.active = true;
        suppressDragClick.current = true;
        panelRef.current?.setPointerCapture(event.pointerId);
        setDropDirectory(directoryAtPoint(event.clientX, event.clientY));
        event.preventDefault();
      }}
      onPointerUp={(event) => {
        const drag = remoteDrag.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        const destination = drag.active ? directoryAtPoint(event.clientX, event.clientY) : null;
        cancelRemoteDrag();
        if (destination !== null) void moveEntry(drag.entry, destination);
      }}
      onPointerCancel={cancelRemoteDrag}
      onLostPointerCapture={cancelRemoteDrag}
      onClickCapture={(event) => {
        if (suppressDragClick.current) {
          suppressDragClick.current = false;
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onPointerDownCapture={() => { suppressDragClick.current = false; }}
    >
      <div
        data-panel-drag-handle
        tabIndex={0}
        title="拖动标题可停靠到左侧或右侧"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "10px 10px 7px",
          borderBottom: "1px solid var(--ui-border)",
        }}
      >
        <strong style={{ color: "var(--ui-fg)", marginRight: "auto" }}>
          SFTP
        </strong>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          onClick={() => terminalCwd && void loadDirectory(terminalCwd)}
          title={
            terminalCwd
              ? `定位到终端目录：${terminalCwd}`
              : "终端目录未知（在终端里执行一条命令后即可识别）"
          }
        >
          ⌖
        </Button>
        <Button
          variant={followTerminal ? "secondary" : "ghost"}
          size="sm"
          type="button"
          className="sftp-sync-cwd-btn"
          aria-pressed={followTerminal}
          onClick={toggleFollowTerminal}
          title="终端 cd 时面板自动跳到同一目录"
        >
          同步终端目录
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          type="button"
          onClick={() => void loadDirectory(currentPath)}
          title="刷新"
        >
          <UiRefreshCw size={14} />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          onClick={createDirectory}
          title="新建目录"
        >
          ＋目录
        </Button>
        {headerActions}
        <Button
          variant="ghost"
          size="icon-sm"
          type="button"
          onClick={onClose}
          title="关闭"
          className="close-icon-btn"
        >
          <IconClose size={14} />
        </Button>
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 2,
          overflowX: "auto",
          padding: "7px 10px",
          whiteSpace: "nowrap",
        }}
      >
        {breadcrumbs.map((crumb, index) => (
          <span key={crumb.path}>
            {index > 0 && (
              <span style={{ color: "var(--ui-muted)", margin: "0 3px" }}>
                /
              </span>
            )}
            <Button
              data-sftp-drop-directory={crumb.path}
              data-sftp-drop-active={dropDirectory === crumb.path || undefined}
              variant="outline"
              size="sm"
              type="button"
              onClick={() => void loadDirectory(crumb.path)}
              style={{
                border: 0,
                padding: 0,
                background: "transparent",
                color:
                  index === breadcrumbs.length - 1
                    ? "var(--ui-accent)"
                    : "var(--ui-fg)",
                cursor: "pointer",
              }}
            >
              {crumb.label}
            </Button>
          </span>
        ))}
      </div>

      <form
        style={{ display: "flex", gap: 4, padding: "0 10px 7px" }}
        onSubmit={(event) => {
          event.preventDefault();
          if (pathInput.startsWith("/")) void loadDirectory(pathInput);
          else setError("请输入以 / 开头的完整远程路径");
        }}
      >
        <Input
          aria-label="远程路径"
          value={pathInput}
          onChange={(event) => setPathInput(event.target.value)}
          style={{ minWidth: 0, flex: 1 }}
        />
        <Button variant="outline" size="sm">
          前往
        </Button>
      </form>
      <div
        className="sftp-toolbar"
      >
        <Button
          variant="outline"
          size="sm"
          aria-pressed={showHidden}
          onClick={() => {
            setShowHidden(!showHidden);
            localStorage.setItem("dssh.sftp.hidden", String(!showHidden));
          }}
        >
          隐藏文件 {showHidden ? "开" : "关"}
        </Button>
        <Button
          variant="outline"
          size="sm"
          aria-pressed={treeMode}
          onClick={() => setTreeMode(!treeMode)}
        >
          {treeMode ? "目录树" : "列表"}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={async () => {
            const paths = await open({ multiple: true, directory: false });
            if (paths) void uploadFiles(Array.isArray(paths) ? paths : [paths]);
          }}
        >
          上传
        </Button>
        {desktopFeatures && <Button
          variant="outline"
          size="sm"
          onClick={() => setOptions(!options)}
        >
          打开方式
        </Button>}
        <Button
          variant="outline"
          size="sm"
          aria-expanded={panePaths.length > 0}
          aria-controls="sftp-pane-picker"
          onClick={async () => {
            if (panePaths.length > 0) {
              setPanePaths([]);
              return;
            }
            try {
              const snapshot = await invoke<{
                panes: { id: string; path: string; command: string }[];
              }>("tmux_snapshot", { sessionId });
              setPanePaths(snapshot.panes);
              if (!snapshot.panes.length)
                setNotice("没有 tmux 窗格。可使用上方路径栏或终端目录定位。");
            } catch (reason) {
              setError(String(reason));
            }
          }}
        >
          tmux 工作目录
        </Button>
        {desktopFeatures && <Button
          variant="ghost"
          size="sm"
          disabled={!serverId || !currentPath || openingCode}
          title="用 VS Code Remote-SSH 打开当前目录；需要安装 Remote-SSH 扩展，密码由 VS Code 提示输入"
          onClick={async () => {
            setOpeningCode(true);
            setError(null);
            try {
              await invoke("vscode_open", { serverId, path: currentPath });
              setNotice(
                "已启动 VS Code。需要安装 Remote-SSH 扩展；如有登录提示，请在 VS Code 中完成。",
              );
            } catch (reason) {
              setError(String(reason));
            } finally {
              setOpeningCode(false);
            }
          }}
        >
          {openingCode ? "正在打开…" : "VS Code 远程打开"}
        </Button>}
      </div>
      {panePaths.length > 0 && (
        <section id="sftp-pane-picker" className="sftp-pane-picker" aria-label="tmux 工作目录">
          <div className="sftp-pane-picker-heading">
            <strong>选择工作目录 <span className="sftp-pane-count">{paneDirectories.length}</span></strong>
            <Button variant="ghost" size="icon-xs" aria-label="收起工作目录" onClick={() => setPanePaths([])}>
              <IconClose size={14} />
            </Button>
          </div>
          <p className="sftp-pane-hint">选择 Codex / Claude / pi 所在窗格，跳转到对应目录</p>
          <div className="sftp-pane-list">
          {paneDirectories.map((pane) => (
            <Button
              variant="ghost"
              className="sftp-pane-item"
              key={pane.path}
              title={`${pane.id} · ${pane.command} · ${pane.path}`}
              aria-label={`${pane.id} · ${pane.command} · ${pane.path}`}
              aria-current={pane.path === currentPath ? "location" : undefined}
              onClick={() => {
                void loadDirectory(pane.path);
                setPanePaths([]);
              }}
            >
              <IconFolder size={16} />
              <span className="sftp-pane-details">
                <span className="sftp-pane-name">{basename(pane.path)}</span>
                <span className="sftp-pane-path">{pane.path}</span>
              </span>
              <span className="sftp-pane-meta">
                <span className="sftp-pane-command">{pane.command}</span>
                <span className="sftp-pane-id">{pane.id}</span>
              </span>
            </Button>
          ))}
          </div>
        </section>
      )}
      {options && (
        <div style={{ padding: 10 }}>
          <small>
            双击文件：下载后用应用打开；本地修改不会自动回传。远程修改请用“在线编辑”。
          </small>
          <Input
            aria-label="打开文件的应用程序"
            placeholder="留空使用系统默认应用"
            value={application}
            onChange={(event) => {
              setApplication(event.target.value);
              localStorage.setItem("dssh.sftp.application", event.target.value);
            }}
            style={{ width: "100%", boxSizing: "border-box" }}
          />
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              const path = await open({ multiple: false });
              if (typeof path === "string") {
                setApplication(path);
                localStorage.setItem("dssh.sftp.application", path);
              }
            }}
          >
            选择应用程序
          </Button>
          <label className="sftp-concurrency">
            文件夹下载并发数
            <Input
              type="number"
              min={1}
              max={16}
              aria-label="文件夹下载并发数"
              value={concurrency}
              onChange={(event) => {
                const value = Math.min(16, Math.max(1, Math.round(Number(event.target.value)) || 1));
                setConcurrency(value);
                try { localStorage.setItem("dssh.sftp.concurrency", String(value)); } catch {}
              }}
              style={{ width: 64 }}
            />
          </label>
          <small>文件夹下载在同一条 SFTP 通道内并发（不额外占用 SSH 会话）；大文件自动分段并行。</small>
        </div>
      )}
      <Input
        aria-label="筛选文件"
        placeholder="筛选已展开目录中的文件…"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
        style={{ margin: "0 10px 8px" }}
      />
      {error && (
        <Alert variant="destructive" className="sftp-feedback">
          {error}
        </Alert>
      )}
      {notice && (
        <Alert role="status" className="sftp-feedback">
          <div style={{ minWidth: 0, flex: 1 }}>
            <span>{notice.message}</span>
            {desktopFeatures && notice.localPath && <Button variant="outline" size="sm" style={{ display: "flex", marginTop: 6 }}
              onClick={() => {
                void invoke("sftp_reveal_local", { path: notice.localPath })
                  .catch(reason => setError(`无法打开所在目录：${String(reason)}`));
              }}><IconFolder size={14}/>打开所在目录</Button>}
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            className="close-icon-btn"
            title="关闭提示"
            onClick={() => setNotice(null)}
          >
            <IconClose size={14} />
          </Button>
        </Alert>
      )}
      {visibleTransfers.length > 0 && (
        <div
          style={{
            margin: "0 8px 6px",
            padding: "7px 8px",
            borderRadius: 4,
            background: "var(--ui-border)",
            color: "var(--ui-fg)",
            maxHeight: 220,
            overflowY: "auto",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <strong>传输</strong>
            {activeTransfers.length > 0 && (
              <span style={{ color: "var(--ui-accent)", fontSize: 11 }}>
                进行中 {activeTransfers.length}
              </span>
            )}
          </div>
          {visibleTransfers.map((transfer) => {
            if (transfer.tree)
              return (
                <TreeTransferItem
                  key={transfer.transferId}
                  transfer={transfer}
                  onCancel={cancelTransfer}
                />
              );
            const percent = transferPercent(transfer);
            const finished = transfer.status === "done";
            const failed = transfer.status === "error";
            return (
              <div
                key={transfer.transferId}
                style={{
                  marginTop: 8,
                  paddingTop: 7,
                  borderTop: "1px solid var(--ui-panelAlt)",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                    fontSize: 12,
                  }}
                >
                  <span
                    title={transfer.fileName}
                    style={{
                      minWidth: 0,
                      flex: 1,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {transfer.direction === "upload" ? "↑" : "↓"}{" "}
                    {transfer.fileName}
                  </span>
                  {finished && <span aria-label="完成">✓</span>}
                  {failed && (
                    <span
                      title={transfer.error}
                      style={{ color: "var(--ui-danger)" }}
                    >
                      失败
                    </span>
                  )}
                  {(finished || failed) && (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      type="button"
                      aria-label={"关闭传输提示：" + transfer.fileName}
                      title="关闭传输提示"
                      onClick={() => dismissTransfer(transfer.transferId)}
                    >
                      <UiX size={14} />
                    </Button>
                  )}
                  {!finished && !failed && (
                    <Button
                      variant="destructive"
                      size="sm"
                      type="button"
                      onClick={() => cancelTransfer(transfer)}
                    >
                      取消
                    </Button>
                  )}
                </div>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    marginTop: 5,
                    fontSize: 11,
                    color: failed ? "var(--ui-danger)" : "var(--ui-muted)",
                  }}
                >
                  <div
                    style={{
                      height: 5,
                      flex: 1,
                      overflow: "hidden",
                      borderRadius: 3,
                      background: "var(--ui-panelAlt)",
                    }}
                  >
                    <div
                      style={{
                        width: `${percent}%`,
                        height: "100%",
                        background: failed
                          ? "var(--ui-danger)"
                          : "var(--ui-accent)",
                        transition: "width 120ms linear",
                      }}
                    />
                  </div>
                  <span style={{ width: 34, textAlign: "right" }}>
                    {percent}%
                  </span>
                </div>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontSize: 11,
                    color: failed ? "var(--ui-danger)" : "var(--ui-muted)",
                  }}
                >
                  <span>
                    {formatTransferSize(transfer.transferredBytes)} /{" "}
                    {formatTransferSize(transfer.totalBytes)}
                    {transfer.error ? ` · ${transfer.error}` : ""}
                  </span>
                  {!finished && !failed && (
                    <span>
                      {formatTransferSize(
                        Math.round(transfer.speedBytesPerSecond),
                      )}
                      /s
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {selectedEntries.length > 1 && (
        <div className="sftp-selection-bar" role="toolbar" aria-label="多选操作">
          <span>已选 {selectedEntries.length} 项</span>
          <Button variant="outline" size="sm" onClick={() => void downloadTree(selectedEntries)}>
            <UiDownload size={13} /> 下载所选
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setSelectedPath(null)}>
            清除
          </Button>
        </div>
      )}
      <div data-sftp-drop-directory={currentPath} style={{ flex: 1, overflowY: "auto", padding: "0 5px 8px" }}>
        {loading ? (
          <div style={{ padding: 14, color: "var(--ui-muted)" }}>
            正在读取目录…
          </div>
        ) : visible.length === 0 ? (
          <div style={{ padding: 14, color: "var(--ui-muted)" }}>
            没有可见文件（可调整隐藏文件或筛选）
          </div>
        ) : (
          visible.map((entry) => (
            <div
              key={entry.path}
              className={`sftp-tree-row${selectedPaths.includes(entry.path) ? " selected" : ""}${selectedPaths.length > 1 && selectedPaths.includes(entry.path) ? " multi-selected" : ""}`}
              aria-selected={selectedPaths.includes(entry.path)}
              data-sftp-drop-directory={entry.isDir ? entry.path : entry.path.slice(0, entry.path.lastIndexOf("/")) || "/"}
              data-sftp-drop-active={entry.isDir && dropDirectory === entry.path || undefined}
              onDragStart={(event) => event.preventDefault()}
              onPointerDown={(event) => {
                if (event.button !== 0 || event.pointerType === "touch" ||
                  (event.target as Element).closest("button, input, textarea") || movePending.current) return;
                remoteDrag.current = { entry, x: event.clientX, y: event.clientY, pointerId: event.pointerId, active: false };
              }}
              title={`${entry.name} · ${formatSize(entry.size, entry.isDir)} · ${formatTime(entry.mtime)}`}
              onClick={(event) => selectEntry(entry, event, visibleOrder)}
              onDoubleClick={() => enter(entry)}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setFileMenu({ entry, x: event.clientX, y: event.clientY });
                if (!selectedPaths.includes(entry.path)) setSelectedPath(entry.path);
              }}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                minHeight: 30,
                padding: "0 6px",
                marginLeft: entry.depth * 14,
                borderRadius: 4,
                background:
                  selectedPaths.includes(entry.path)
                    ? "var(--ui-border)"
                    : "transparent",
                cursor: "default",
                userSelect: "none",
              }}
            >
              {entry.isDir && treeMode && (
                <button
                  aria-label={
                    (expanded.has(entry.path) ? "折叠 " : "展开 ") + entry.name
                  }
                  className={`tree-chevron${expanded.has(entry.path) ? " expanded" : ""}`}
                  style={{ ...buttonStyle, padding: "1px 3px" }}
                  onDoubleClick={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    void toggleTree(entry);
                  }}
                >
                  <IconChevronRight size={12} />
                </button>
              )}
              {(!entry.isDir || !treeMode) && (
                <span className="tree-chevron-spacer" />
              )}
              <span
                className={`sftp-file-icon${entry.isDir ? " directory" : ""}`}
              >
                {entry.isDir ? (
                  <IconFolder size={15} />
                ) : (
                  <IconFile size={15} />
                )}
              </span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div
                  title={entry.name}
                  style={{
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    color: entry.isDir ? "var(--ui-fg)" : "var(--ui-fg)",
                  }}
                >
                  {entry.name}
                </div>
              </div>
              <div
                className="sftp-row-actions"
                onDoubleClick={(event) => event.stopPropagation()}
                style={{ display: "flex", gap: 2 }}
              >
                {!entry.isDir && (
                  <Button
                    variant="ghost"
                    size="sm"
                    title="在线编辑"
                    onClick={(event) => {
                      event.stopPropagation();
                      void editFile(entry);
                    }}
                  >
                    编辑
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  type="button"
                  title={entry.isDir ? "下载文件夹" : "下载"}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (entry.isDir) void downloadTree([entry]);
                    else download(entry);
                  }}
                >
                  <UiDownload size={14} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  type="button"
                  title="重命名"
                  onClick={(event) => {
                    event.stopPropagation();
                    rename(entry);
                  }}
                >
                  <UiPencil size={14} />
                </Button>
                <Button
                  variant="destructive"
                  size="icon-sm"
                  type="button"
                  title="删除"
                  onClick={(event) => {
                    event.stopPropagation();
                    remove(entry);
                  }}
                >
                  <UiX size={14} />
                </Button>
              </div>
            </div>
          ))
        )}
      </div>
      <div
        style={{
          padding: "6px 10px",
          borderTop: "1px solid var(--ui-border)",
          color: "var(--ui-muted)",
          fontSize: 11,
        }}
      >
        {dropDirectory ? `目标目录：${dropDirectory}` : "拖入本地文件上传 · 拖动远端文件移动 · 放到文件夹内或空白处当前目录"}
      </div>
      {fileMenu &&
        createPortal(
          <PositionedMenu
            x={fileMenu.x}
            y={fileMenu.y}
            onClose={() => setFileMenu(null)}
            label="文件操作"
          >
            {selectedEntries.length > 1 && selectedPaths.includes(fileMenu.entry.path) && (
              <MenuItem onClick={() => void downloadTree(selectedEntries)}>
                下载所选 {selectedEntries.length} 项…
              </MenuItem>
            )}
            {!fileMenu.entry.isDir && onOpenPage && sessionId && selectedPage(fileMenu.entry.path) && (
              <MenuItem onClick={() => enter(fileMenu.entry)}>在 dssh 新标签页打开</MenuItem>
            )}
            {(desktopFeatures || fileMenu.entry.isDir) && <MenuItem onClick={() => fileMenu.entry.isDir ? enter(fileMenu.entry) : download(fileMenu.entry, true)}>
              {fileMenu.entry.isDir ? "进入目录" : "下载并打开"}
            </MenuItem>}
            {fileMenu.entry.isDir && (
              <MenuItem onClick={() => void downloadTree([fileMenu.entry])}>
                下载文件夹…
              </MenuItem>
            )}
            {!fileMenu.entry.isDir && (
              <>
                <MenuItem onClick={() => void editFile(fileMenu.entry)}>
                  在线编辑
                </MenuItem>
                <MenuItem onClick={() => download(fileMenu.entry)}>
                  下载
                </MenuItem>
              </>
            )}
            <MenuItem
              onClick={() =>
                void navigator.clipboard
                  .writeText(fileMenu.entry.path)
                  .catch(() => setError("无法复制路径"))
              }
            >
              复制远程路径
            </MenuItem>
            <MenuItem onClick={() => rename(fileMenu.entry)}>重命名</MenuItem>
            <MenuItem
              variant="destructive"
              className="danger"
              onClick={() => remove(fileMenu.entry)}
            >
              删除
            </MenuItem>
          </PositionedMenu>,
          document.body,
        )}
      {conflictPrompt &&
        createPortal(
          <FolderConflictDialog
            localDir={conflictPrompt.localDir}
            conflicts={conflictPrompt.conflicts}
            onResolve={conflictPrompt.resolve}
          />,
          document.body,
        )}
      {editor &&
        createPortal(
          <AppDialog
            title="远程文本编辑"
            busy={saving}
            onClose={async () => {
              if (
                editor.original === editor.content ||
                await confirmAction("放弃未保存的修改？")
              )
                setEditor(null);
            }}
          >
            <div className="remote-editor">
              <strong>
                {editor.path}
                {editor.content !== editor.original ? " · 未保存" : ""}
              </strong>
              <small>UTF-8 文本 · 保存前检查远端变化并创建原文件备份</small>
              {/\.(md|markdown|mdown)$/i.test(editor.path) && (
                <div className="workspace-actions">
                  <Button
                    variant="outline"
                    size="sm"
                    aria-pressed={markdownMode === "preview"}
                    onClick={() => setMarkdownMode("preview")}
                  >
                    渲染预览
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-pressed={markdownMode === "edit"}
                    onClick={() => setMarkdownMode("edit")}
                  >
                    编辑源码
                  </Button>
                </div>
              )}
              {/\.(md|markdown|mdown)$/i.test(editor.path) &&
              markdownMode === "preview" ? (
                <article className="markdown-preview">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    skipHtml
                    components={{
                      img: ({ alt }) => (
                        <span className="workspace-hint">
                          [图片：{alt || "未加载"}]
                        </span>
                      ),
                      a: ({ children, href }) => (
                        <a href={href} target="_blank" rel="noreferrer">
                          {children}
                        </a>
                      ),
                    }}
                  >
                    {editor.content}
                  </ReactMarkdown>
                </article>
              ) : (
                <Textarea
                  autoFocus
                  aria-label="文件内容"
                  spellCheck={false}
                  value={editor.content}
                  disabled={saving}
                  onChange={(event) =>
                    setEditor({ ...editor, content: event.target.value })
                  }
                  style={{
                    flex: 1,
                    resize: "none",
                    fontFamily: "monospace",
                    background: "var(--ui-panelAlt)",
                    color: "var(--ui-fg)",
                  }}
                />
              )}
              {error && <div role="alert">{error}</div>}
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={saving || editor.original === editor.content}
                  onClick={async () => {
                    setSaving(true);
                    setError(null);
                    try {
                      const backup = await invoke<string>("sftp_save_text", {
                        sessionId,
                        ...editor,
                      });
                      setEditor({ ...editor, original: editor.content });
                      setNotice("已保存。原文件备份：" + backup);
                    } catch (reason) {
                      setError(String(reason));
                    } finally {
                      setSaving(false);
                    }
                  }}
                >
                  {saving ? "保存中…" : "保存到远程"}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={saving}
                  onClick={async () => {
                    if (
                      editor.original === editor.content ||
                      await confirmAction("放弃未保存的修改？")
                    )
                      setEditor(null);
                  }}
                >
                  关闭
                </Button>
              </div>
            </div>
          </AppDialog>,
          document.body,
        )}
    </aside>
  );
}
