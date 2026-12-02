import { act, fireEvent, render, screen } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, it, vi } from "vitest";
import MobileApp from "../src/components/MobileApp";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../src/components/TerminalView", () => ({ default: () => null }));

const release = { version: "1.2.39" };
const status = (state: string, fields = {}) => ({ state, received: 0, total: 0, ...fields });
const action = (type: string, fields = {}) => ["android_update_action", { action: { type, ...fields } }] as const;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.mocked(invoke).mockReset();
});

async function pull(element: HTMLElement) {
  await act(async () => {
    fireEvent.touchStart(element, { touches: [{ clientX: 40, clientY: 30 }] });
    fireEvent.touchEnd(element, { touches: [], changedTouches: [{ clientX: 42, clientY: 110 }] });
  });
}

async function click(name: string) {
  await act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
}

it("checks at startup and on pull, and remembers each dismissed version for this run", async () => {
  const check = vi.fn()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(release)
    .mockResolvedValueOnce({ version: "1.2.40" })
    .mockResolvedValue(release);
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "android_check_update") return check();
    return command === "android_update_action" ? status("idle") : [];
  });

  render(<MobileApp />);
  const empty = await screen.findByText("暂无连接");
  expect(check).toHaveBeenCalledTimes(1);
  await pull(empty);
  expect(screen.getByText("新版本 v1.2.39 可用")).toBeTruthy();
  await click("关闭更新提示");
  await pull(empty);
  expect(screen.getByText("新版本 v1.2.40 可用")).toBeTruthy();
  await click("关闭更新提示");
  await pull(empty);
  expect(check).toHaveBeenCalledTimes(4);
  expect(screen.queryByText(/新版本/)).toBeNull();

  check.mockRejectedValueOnce(new Error("offline"));
  await pull(empty);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("checks again when coming to the foreground after 24 hours", async () => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const check = vi.fn().mockResolvedValue(null);
  vi.mocked(invoke).mockImplementation(async (command) => {
    return command === "android_check_update" ? check() : [];
  });
  await act(async () => { render(<MobileApp />); });
  expect(check).toHaveBeenCalledTimes(1);

  visibility.mockReturnValue("hidden");
  fireEvent(document, new Event("visibilitychange"));
  await act(async () => { await vi.advanceTimersByTimeAsync(25 * 60 * 60 * 1000); });
  expect(check).toHaveBeenCalledTimes(1);

  visibility.mockReturnValue("visible");
  await act(async () => { fireEvent(document, new Event("visibilitychange")); });
  expect(check).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000); });
  expect(check).toHaveBeenCalledTimes(3);
});

it("shows progress, cancels, retries a rejected APK and continues after installation permission", async () => {
  vi.useFakeTimers();
  const replies = vi.fn()
    .mockResolvedValueOnce(status("downloading", { received: 30, total: 100 }))
    .mockResolvedValueOnce(status("failed", { error: "安装包 SHA-256 校验失败" }))
    .mockResolvedValueOnce(status("ready"));
  const install = vi.fn().mockResolvedValueOnce(status("permission")).mockResolvedValueOnce(status("installer"));
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "android_check_update") return release;
    if (command !== "android_update_action") return [];
    if (!args || !("action" in args)) throw Error("Missing update action");
    switch ((args.action as { type: string }).type) {
      case "status": return replies();
      case "cancel": return status("idle");
      case "install": return install();
      default: return null;
    }
  });

  await act(async () => { render(<MobileApp />); });
  await click("下载并安装");
  expect(invoke).toHaveBeenCalledWith(...action("download", release));
  const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(250); });
  await poll();
  expect((screen.getByRole("progressbar") as HTMLProgressElement).value).toBe(30);
  await click("取消下载");
  expect(screen.queryByRole("progressbar")).toBeNull();

  await click("下载并安装");
  await poll();
  expect(screen.getByRole("alert").textContent).toBe("安装包 SHA-256 校验失败");
  expect(install).not.toHaveBeenCalled();

  await click("重试下载");
  await poll();
  expect(install).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/系统需要授权/)).toBeTruthy();
  await click("打开系统设置");
  expect(invoke).toHaveBeenCalledWith(...action("openSettings"));
  await click("继续安装");
  expect(install).toHaveBeenCalledTimes(2);
});
