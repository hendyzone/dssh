import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { expect, it, vi } from "vitest";
import Sidebar from "../src/components/Sidebar";
import type { ServerEntry } from "../src/types";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

it("reorders siblings with an insertion line and persists the order without changing server records", async () => {
  const siblings = servers.map(server => ({ ...server, group: undefined }));
  const options = { ...props(), servers: siblings, onServersChanged: vi.fn() };
  const view = render(<Sidebar {...options} />);
  const source = screen.getByLabelText("本地服务，u@local.example:22");
  const target = screen.getByLabelText("测试服务，u@two.example:22");
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: vi.fn(() => target) });
  fireEvent(source, new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 0, clientY: 0 }));
  fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 50, clientY: 50 }));
  expect(target.getAttribute("data-drop")).toBe("after");
  fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 50, clientY: 50 }));
  // 同级默认顺序按名称 localeCompare 排（实现自 febba45 起），具体排列随运行环境 locale 变化；
  // 这里断言拖放本身：拖动的 id 落在目标 id 之后，整组三个连接都保留，重挂载后顺序与存储一致。
  const storedOrder = () => JSON.parse(localStorage.getItem("dssh.sidebar.tree-layout")!).order[""] as string[];
  await waitFor(() => expect(storedOrder().indexOf("3")).toBe(storedOrder().indexOf("2") + 1));
  const order = storedOrder();
  expect([...order].sort()).toEqual(["1", "2", "3"]);
  expect(invoke).not.toHaveBeenCalled();
  view.unmount();
  const next = render(<Sidebar {...options} />);
  expect([...next.container.querySelectorAll("[data-tree-server]")].map(element => element.getAttribute("data-tree-server"))).toEqual(order);
  Reflect.deleteProperty(document, "elementFromPoint");
});

it("creates an empty nested folder and restores it after remount", () => {
  const options = props();
  const view = render(<Sidebar {...options} />);
  fireEvent.contextMenu(screen.getByTitle("外网/公司"));
  fireEvent.click(screen.getByRole("menuitem", { name: "新建子文件夹" }));
  fireEvent.change(screen.getByLabelText("文件夹名称"), {
    target: { value: "新门店" },
  });
  fireEvent.click(screen.getByRole("button", { name: "创建" }));
  expect(screen.getByTitle("外网/公司/新门店")).toBeTruthy();
  view.unmount();
  render(<Sidebar {...options} />);
  expect(screen.getByRole("button", { name: /新门店.*0/ })).toBeTruthy();
});

it("moves a connection by pointer drop using only id and destination group", async () => {
  const changed = vi.fn();
  vi.mocked(invoke).mockResolvedValueOnce(
    servers.map((server) =>
      server.id === "3" ? { ...server, group: "外网/公司" } : server,
    ),
  );
  render(<Sidebar {...props()} onServersChanged={changed} />);
  const source = screen.getByLabelText("本地服务，u@local.example:22");
  const target = screen.getByTitle("外网/公司");
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: vi.fn(() => target),
  });
  const pointer = (element: Element | Window, type: string, x: number) =>
    fireEvent(
      element,
      new MouseEvent(type, {
        bubbles: true,
        button: 0,
        clientX: x,
        clientY: 40,
      }),
    );
  pointer(source, "pointerdown", 5);
  pointer(window, "pointermove", 40);
  pointer(window, "pointerup", 40);
  await waitFor(() => expect(changed).toHaveBeenCalled());
  expect(invoke).toHaveBeenCalledWith("servers_move", {
    id: "3",
    group: "外网/公司",
  });
  Reflect.deleteProperty(document, "elementFromPoint");
});

const servers: ServerEntry[] = [
  {
    id: "1",
    name: "正式服务",
    host: "one.example",
    port: 22,
    username: "u",
    authMethod: "password",
    group: "外网/公司/业务",
  },
  {
    id: "2",
    name: "测试服务",
    host: "two.example",
    port: 22,
    username: "u",
    authMethod: "password",
    group: "外网/公司",
  },
  {
    id: "3",
    name: "本地服务",
    host: "local.example",
    port: 22,
    username: "u",
    authMethod: "password",
  },
];
const props = () => ({
  servers,
  onAdd: vi.fn(),
  onConnect: vi.fn(),
  onEdit: vi.fn(),
  onDelete: vi.fn(),
  onOpenSettings: vi.fn(),
  onHide: vi.fn(),
});

it("nests folders, counts descendants and persists folding without hiding ungrouped connections", () => {
  const options = props();
  const { unmount } = render(<Sidebar {...options} />);
  const outer = screen.getByRole("button", { name: /外网.*2/ });
  expect(outer.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("button", { name: /业务.*1/ })).toBeTruthy();
  fireEvent.click(outer);
  expect(screen.queryByText("正式服务")).toBeNull();
  expect(screen.getByText("本地服务")).toBeTruthy();
  unmount();
  render(<Sidebar {...options} />);
  expect(
    screen
      .getByRole("button", { name: /外网.*2/ })
      .getAttribute("aria-expanded"),
  ).toBe("false");
});

it("searches across collapsed folders and restores folding after search", () => {
  render(<Sidebar {...props()} />);
  fireEvent.click(screen.getByRole("button", { name: /外网.*2/ }));
  const search = screen.getByPlaceholderText("搜索名称 / 地址 / 分组…");
  fireEvent.change(search, { target: { value: "正式" } });
  expect(screen.getByText("正式服务")).toBeTruthy();
  expect(
    screen
      .getByRole("button", { name: /外网.*1/ })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  expect(screen.queryByText("测试服务")).toBeNull();
  fireEvent.change(search, { target: { value: "" } });
  expect(screen.queryByText("正式服务")).toBeNull();
});

it("prefills the exact nested group for new connections and connects by keyboard", () => {
  const options = props();
  render(<Sidebar {...options} />);
  fireEvent.click(screen.getByTitle("在「外网/公司/业务」中新建连接"));
  expect(options.onAdd).toHaveBeenCalledWith("外网/公司/业务");
  fireEvent.keyDown(screen.getByLabelText("正式服务，u@one.example:22"), {
    key: "Enter",
  });
  expect(options.onConnect).toHaveBeenCalledWith(servers[0]);
});

it("clones a connection through the backend without exposing credentials", async () => {
  const changed=vi.fn(); const result=[...servers,{...servers[0],id:"clone",name:"正式服务 副本"}];
  vi.mocked(invoke).mockResolvedValueOnce(result);
  render(<Sidebar {...props()} onServersChanged={changed}/>);
  fireEvent.contextMenu(screen.getByLabelText("正式服务，u@one.example:22"));
  fireEvent.click(screen.getByRole("menuitem",{name:"克隆"}));
  await waitFor(()=>expect(changed).toHaveBeenCalledWith(result));
  expect(invoke).toHaveBeenCalledWith("servers_clone",{id:"1"});
});

it("ignores the obsolete collapsed setting and delegates hiding to the parent", () => {
  localStorage.setItem("dssh.sidebar.width", "220");
  localStorage.setItem("dssh.sidebar.collapsed", "true");
  const options = { ...props(), onImport: vi.fn() };
  const view = render(<Sidebar {...options} />);
  expect((view.container.querySelector(".sidebar") as HTMLElement).style.width).toBe("220px");
  fireEvent.click(screen.getByTitle("设置"));
  expect(options.onOpenSettings).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByTitle("批量导入"));
  expect(options.onImport).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByTitle("新建连接"));
  expect(options.onAdd).toHaveBeenCalledWith();
  fireEvent.click(screen.getByRole("button", { name: "隐藏连接面板" }));
  expect(options.onHide).toHaveBeenCalledOnce();
  expect(view.container.querySelector(".sidebar-collapsed")).toBeNull();
  expect(localStorage.getItem("dssh.sidebar.width")).toBe("220");
});

function startRename(path: string): HTMLInputElement {
  fireEvent.contextMenu(screen.getByTitle(path));
  fireEvent.click(screen.getByRole("menuitem", { name: "重命名文件夹" }));
  return screen.getByLabelText<HTMLInputElement>("文件夹名称");
}

it("renames a folder through one save and migrates collapse, empty folders and ordering", async () => {
  const changed = vi.fn();
  const next = servers.map((server) => ({
    ...server,
    group: server.group?.replace("外网/公司", "外网/总部"),
  }));
  vi.mocked(invoke).mockResolvedValueOnce(next);
  localStorage.setItem("dssh.sidebar.collapsed-groups", JSON.stringify(["外网/公司", "外网/公司/业务", "其他"]));
  localStorage.setItem("dssh.sidebar.tree-layout", JSON.stringify({
    folders: ["外网/公司/空文件夹"],
    order: { "外网/公司": ["2"], "外网/公司/业务": ["1"], "": ["3"] },
  }));
  const options = { ...props(), onServersChanged: changed };
  const view = render(<Sidebar {...options} />);
  const input = startRename("外网/公司");
  expect(input.value).toBe("公司");
  expect(document.activeElement).toBe(input);
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 2]);
  fireEvent.change(input, { target: { value: "总部" } });
  fireEvent.submit(input.form!);
  await waitFor(() => expect(changed).toHaveBeenCalledWith(next));
  expect(invoke).toHaveBeenCalledExactlyOnceWith("servers_rename_folder", { from: "外网/公司", name: "总部" });
  view.unmount();
  render(<Sidebar {...options} servers={next} />);
  expect(screen.getByTitle("外网/总部").getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(screen.getByTitle("外网/总部"));
  expect(screen.getByTitle("外网/总部/业务").getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByTitle("外网/总部/空文件夹")).toBeTruthy();
  expect(JSON.parse(localStorage.getItem("dssh.sidebar.tree-layout")!)).toEqual({
    folders: ["外网/总部/空文件夹"],
    order: { "外网/总部": ["2"], "外网/总部/业务": ["1"], "": ["3"] },
  });
});

it("renames an empty folder locally and leaves the root menu unchanged", async () => {
  localStorage.setItem("dssh.sidebar.tree-layout", JSON.stringify({
    folders: ["空目录/子目录"],
  }));
  render(<Sidebar {...props()} />);
  fireEvent.contextMenu(screen.getByText("全部连接"));
  expect(screen.queryByRole("menuitem", { name: "重命名文件夹" })).toBeNull();
  const input = startRename("空目录");
  fireEvent.change(input, { target: { value: "备用目录" } });
  fireEvent.submit(input.form!);
  expect(await screen.findByTitle("备用目录/子目录")).toBeTruthy();
  expect(screen.queryByTitle("空目录")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});

it("rejects invalid and sibling names, cancels with Escape, and treats the same name as a no-op", async () => {
  localStorage.setItem("dssh.sidebar.tree-layout", JSON.stringify({
    folders: ["外网/已有/子目录"],
  }));
  render(<Sidebar {...props()} />);
  let input = startRename("外网/公司");
  for (const [value, message] of [
    ["  ", "不能包含斜杠"],
    ["新/名", "不能包含斜杠"],
    ["已有", "同级已有这个文件夹"],
  ]) {
    fireEvent.change(input, { target: { value } });
    fireEvent.submit(input.form!);
    expect((await screen.findByRole("alert")).textContent).toContain(message);
  }
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.queryByLabelText("文件夹名称")).toBeNull();
  input = startRename("外网/公司");
  fireEvent.submit(input.form!);
  await waitFor(() => expect(screen.queryByLabelText("文件夹名称")).toBeNull());
  expect(screen.getByTitle("外网/公司")).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
});

it("keeps the original folder and local state when the connection save fails", async () => {
  const changed = vi.fn();
  vi.mocked(invoke).mockRejectedValueOnce("写入失败");
  localStorage.setItem("dssh.sidebar.collapsed-groups", JSON.stringify(["外网/公司"]));
  render(<Sidebar {...props()} onServersChanged={changed} />);
  const input = startRename("外网/公司");
  fireEvent.change(input, { target: { value: "总部" } });
  fireEvent.submit(input.form!);
  expect((await screen.findByRole("alert")).textContent).toBe("写入失败");
  expect(input.value).toBe("总部");
  expect(screen.getByTitle("外网/公司").getAttribute("aria-expanded")).toBe("false");
  expect(changed).not.toHaveBeenCalled();
});
