import { act, fireEvent, render, screen } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { expect, it, vi } from "vitest";
import MobileApp from "../src/components/MobileApp";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../src/components/TerminalView", () => ({ default: () => null }));

it("checks at startup and on pull, opens the release and keeps a dismissed version hidden", async () => {
  const url = "https://github.com/hendyzone/dssh/releases/tag/v1.2.38";
  const release = { version: "1.2.38", url };
  const check = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(release);
  vi.mocked(invoke).mockImplementation(async (command) => {
    return command === "android_check_update" ? check() : [];
  });

  render(<MobileApp />);
  const empty = await screen.findByText("暂无连接");
  expect(check).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/新版本/)).toBeNull();

  const pull = async () => {
    await act(async () => {
      fireEvent.touchStart(empty, { touches: [{ clientX: 40, clientY: 30 }] });
      fireEvent.touchEnd(empty, { touches: [], changedTouches: [{ clientX: 42, clientY: 110 }] });
    });
  };

  await pull();
  fireEvent.click(screen.getByRole("button", { name: "新版本 v1.2.38 可用" }));
  expect(openUrl).toHaveBeenCalledWith(url);
  fireEvent.click(screen.getByRole("button", { name: "关闭更新提示" }));
  await pull();
  expect(check).toHaveBeenCalledTimes(3);
  expect(screen.queryByText(/新版本/)).toBeNull();

  check.mockRejectedValueOnce(new Error("offline"));
  await pull();
  expect(screen.queryByRole("alert")).toBeNull();
});
