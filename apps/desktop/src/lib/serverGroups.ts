import type { ServerEntry } from "../types";

export function groupParts(group?: string): string[] {
  return (group ?? "")
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
}

export interface ServerGroupNode {
  name: string;
  path: string;
  children: ServerGroupNode[];
  servers: ServerEntry[];
  count: number;
}

export function buildServerTree(
  servers: ServerEntry[],
  folders: string[] = [],
  order: Record<string, string[]> = {},
): ServerGroupNode {
  const root: ServerGroupNode = {
    name: "",
    path: "",
    children: [],
    servers: [],
    count: 0,
  };
  for (const folder of folders) {
    let node = root;
    for (const name of groupParts(folder)) {
      const path = node.path ? `${node.path}/${name}` : name;
      let child = node.children.find((item) => item.name === name);
      if (!child) {
        child = { name, path, children: [], servers: [], count: 0 };
        node.children.push(child);
      }
      node = child;
    }
  }
  for (const server of servers) {
    let node = root;
    node.count++;
    for (const name of groupParts(server.group)) {
      const path = node.path ? `${node.path}/${name}` : name;
      let child = node.children.find((item) => item.name === name);
      if (!child) {
        child = { name, path, children: [], servers: [], count: 0 };
        node.children.push(child);
      }
      node = child;
      node.count++;
    }
    node.servers.push(server);
  }
  const sort = (node: ServerGroupNode) => {
    node.children.sort((a, b) => a.name.localeCompare(b.name));
    const ids = Object.hasOwn(order, node.path) ? order[node.path] : [];
    node.servers.sort((a, b) => {
      const ai = ids.indexOf(a.id),
        bi = ids.indexOf(b.id);
      if (ai !== bi)
        return (
          (ai < 0 ? Number.MAX_SAFE_INTEGER : ai) -
          (bi < 0 ? Number.MAX_SAFE_INTEGER : bi)
        );
      return a.name.localeCompare(b.name);
    });
    node.children.forEach(sort);
  };
  sort(root);
  return root;
}

export function groupSuggestions(servers: ServerEntry[]): string[] {
  const paths = new Set<string>();
  for (const server of servers) {
    const parts = groupParts(server.group);
    parts.forEach((_, index) => paths.add(parts.slice(0, index + 1).join("/")));
  }
  return [...paths].sort((a, b) => a.localeCompare(b));
}

export function validateFolderName(value: string): string {
  const name = value.trim();
  if (!name || name === "." || name === ".." || /[\\/\x00-\x1f]/.test(name)) {
    throw new Error("请输入文件夹名称，不能包含斜杠或控制字符");
  }
  return name;
}

export function isInFolder(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder + "/");
}

export function renameFolderPath(path: string, from: string, to: string): string {
  const normalized = groupParts(path).join("/");
  return isInFolder(normalized, from) ? to + normalized.slice(from.length) : path;
}

export function renameFolderPaths(paths: Iterable<string>, from: string, to: string): string[] {
  return [...new Set(
    [...paths]
      .filter((path) => !isInFolder(groupParts(path).join("/"), to))
      .map((path) => renameFolderPath(path, from, to)),
  )];
}
