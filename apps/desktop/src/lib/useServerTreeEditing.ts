import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ServerEntry } from "../types";
import {
  groupParts,
  isInFolder,
  renameFolderPath,
  renameFolderPaths,
  validateFolderName,
} from "./serverGroups";

interface Layout {
  folders: string[];
  order: Record<string, string[]>;
}
interface Drop {
  group: string;
  anchor?: string;
  after?: boolean;
}
const KEY = "dssh.sidebar.tree-layout";
export function useServerTreeEditing(
  servers: ServerEntry[],
  onChanged?: (servers: ServerEntry[]) => void,
) {
  const [layout, setLayout] = useState<Layout>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
      return {
        folders: Array.isArray(raw.folders)
          ? raw.folders.filter((s: unknown) => typeof s === "string")
          : [],
        order: Object.fromEntries(
          Object.entries(raw.order ?? {}).filter(
            ([, v]) =>
              Array.isArray(v) && v.every((id) => typeof id === "string"),
          ),
        ) as Record<string, string[]>,
      };
    } catch {
      return { folders: [], order: {} };
    }
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [drop, setDrop] = useState<Drop | null>(null);
  const [dragName, setDragName] = useState("");
  const drag = useRef<{
    id: string;
    x: number;
    y: number;
    started: boolean;
  } | null>(null);
  const suppressClick = useRef(false);
  const locked = useRef(false);
  const saveLayout = (next: Layout) => {
    localStorage.setItem(KEY, JSON.stringify(next));
    setLayout(next);
  };
  const ensureFolderAvailable = (path: string) => {
    if ([...layout.folders, ...servers.map((server) => server.group)].some(
      (group) => isInFolder(groupParts(group).join("/"), path),
    )) {
      throw new Error("同级已有这个文件夹");
    }
  };
  const addFolder = (parent: string, value: string) => {
    const name = validateFolderName(value);
    const path = parent ? `${parent}/${name}` : name;
    ensureFolderAvailable(path);
    saveLayout({ ...layout, folders: [...layout.folders, path] });
    return path;
  };
  const renameFolder = async (from: string, value: string): Promise<string | undefined> => {
    if (locked.current) return;
    const name = validateFolderName(value);
    const separator = from.lastIndexOf("/");
    const to = from.slice(0, separator + 1) + name;
    if (to === from) return;
    ensureFolderAvailable(to);
    const hasConnections = servers.some(
      (server) => isInFolder(groupParts(server.group).join("/"), from),
    );
    if (hasConnections && !onChanged) throw new Error("无法保存连接分组");

    const next: Layout = {
      folders: renameFolderPaths(layout.folders, from, to),
      order: Object.fromEntries(
        Object.entries(layout.order)
          .filter(([path]) => !isInFolder(groupParts(path).join("/"), to))
          .map(([path, ids]) => [renameFolderPath(path, from, to), ids]),
      ),
    };
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      const updated = hasConnections
        ? await invoke<ServerEntry[]>("servers_rename_folder", { from, name })
        : undefined;
      try {
        saveLayout(next);
      } catch (reason) {
        // A saved connection rename has already taken effect on disk.
        if (!updated) throw reason;
        setLayout(next);
        setError("连接分组已改名，无法保存本机文件夹和排序。");
      }
      if (updated) onChanged?.(updated);
      return to;
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  const move = async (id: string, destination: Drop) => {
    if (locked.current || !onChanged) return;
    const server = servers.find((s) => s.id === id);
    if (!server || destination.anchor === id) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      const oldGroup = groupParts(server.group).join("/");
      const group = destination.group;
      const inGroup = servers
        .filter((s) => groupParts(s.group).join("/") === group && s.id !== id)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((s) => s.id);
      const groupOrder = Object.hasOwn(layout.order, group) ? layout.order[group] : [];
      const oldOrder = Object.hasOwn(layout.order, oldGroup) ? layout.order[oldGroup] : [];
      const sorted = [
        ...groupOrder.filter((other) => inGroup.includes(other)),
        ...inGroup.filter((other) => !groupOrder.includes(other)),
      ];
      const index = destination.anchor
        ? sorted.indexOf(destination.anchor)
        : -1;
      sorted.splice(
        index < 0 ? sorted.length : index + (destination.after ? 1 : 0),
        0,
        id,
      );
      if (oldGroup !== group) {
        const updated = await invoke<ServerEntry[]>("servers_move", {
          id,
          group: group || null,
        });
        onChanged(updated);
      }
      saveLayout({
        folders: [
          ...new Set([...layout.folders, oldGroup, group].filter(Boolean)),
        ],
        order: {
          ...layout.order,
          [oldGroup]: oldOrder.filter((other) => other !== id),
          [group]: sorted,
        },
      });
    } catch {
      setError("未能完成移动或保存顺序，请检查本机存储后重试。");
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  useEffect(() => {
    const locate = (x: number, y: number): Drop | null => {
      const element = document.elementFromPoint(x, y);
      const row = element?.closest<HTMLElement>("[data-tree-server]");
      if (row)
        return {
          group: row.dataset.treeGroup ?? "",
          anchor: row.dataset.treeServer,
          after:
            y >
            row.getBoundingClientRect().top +
              row.getBoundingClientRect().height / 2,
        };
      const folder = element?.closest<HTMLElement>("[data-tree-folder]");
      return folder ? { group: folder.dataset.treeFolder ?? "" } : null;
    };
    const cancel = () => {
      drag.current = null;
      setDrop(null);
      setDragName("");
    };
    const motion = (event: PointerEvent) => {
      const start = drag.current;
      if (
        !start ||
        (!start.started &&
          Math.hypot(event.clientX - start.x, event.clientY - start.y) < 6)
      )
        return;
      start.started = true;
      suppressClick.current = true;
      event.preventDefault();
      setDragName(servers.find((s) => s.id === start.id)?.name ?? "连接");
      setDrop(locate(event.clientX, event.clientY));
      const list = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest(".server-groups");
      if (list) {
        const rect = list.getBoundingClientRect();
        if (event.clientY < rect.top + 30) list.scrollTop -= 14;
        if (event.clientY > rect.bottom - 30) list.scrollTop += 14;
      }
    };
    const finish = (event: PointerEvent) => {
      const start = drag.current;
      const target = start?.started
        ? locate(event.clientX, event.clientY)
        : null;
      cancel();
      if (start && target) void move(start.id, target);
      setTimeout(() => {
        suppressClick.current = false;
      }, 0);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    window.addEventListener("pointermove", motion, { passive: false });
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointermove", motion);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", escape);
    };
  }, [servers, layout, onChanged]);
  return {
    layout,
    addFolder,
    renameFolder,
    error,
    busy,
    drop,
    dragName,
    suppressClick,
    startDrag: (id: string, event: React.PointerEvent) => {
      if (
        !onChanged ||
        locked.current ||
        event.button !== 0 ||
        (event.target as Element).closest("button,input")
      )
        return;
      suppressClick.current = false;
      drag.current = { id, x: event.clientX, y: event.clientY, started: false };
    },
  };
}
