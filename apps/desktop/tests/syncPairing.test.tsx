import { act, fireEvent, render, screen } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, it, vi } from "vitest";
import MobileSync from "../src/components/MobileSync";
import SyncPairingDialog from "../src/components/SyncPairingDialog";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-barcode-scanner", () => ({
  Format: { QRCode: "QR_CODE" },
  requestPermissions: vi.fn().mockResolvedValue("denied"),
  scan: vi.fn(),
  openAppSettings: vi.fn().mockResolvedValue(undefined),
}));

afterEach(() => vi.useRealTimers());

it("imports pasted text, reloads connections and exposes a remote change on upload", async () => {
  const invokeMock = vi.mocked(invoke);
  invokeMock.mockImplementation(async (command) => {
    if (command === "mobile_sync_configured") return false;
    if (command === "mobile_sync_upload") throw "远端有更新，请先拉取";
    return "已恢复 1 个连接及登录凭据";
  });
  const onDownloaded = vi.fn().mockResolvedValue(undefined);
  render(<MobileSync disabled={false} hasConnections={false} onDownloaded={onDownloaded} />);
  fireEvent.click(screen.getByRole("button", { name: "扫码导入" }));
  fireEvent.click(screen.getByRole("button", { name: "粘贴导入码文本" }));
  fireEvent.change(screen.getByLabelText("导入码文本"), { target: { value: "encrypted-envelope" } });
  fireEvent.change(screen.getByLabelText("6 位校验码"), { target: { value: "012345" } });
  fireEvent.click(screen.getByRole("button", { name: "导入全部连接" }));
  await screen.findByText("已恢复 1 个连接及登录凭据");
  expect(invokeMock).toHaveBeenCalledWith("mobile_sync_import", { text: "encrypted-envelope", pin: "012345" });
  expect(onDownloaded).toHaveBeenCalledOnce();
  expect(screen.queryByLabelText("6 位校验码")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "上传" }));
  expect((await screen.findByRole("alert")).textContent).toBe("远端有更新，请先拉取");
  expect(onDownloaded).toHaveBeenCalledOnce();
});

it("offers application settings and paste when camera permission is denied", async () => {
  vi.mocked(invoke).mockResolvedValue(false);
  render(<MobileSync disabled={false} hasConnections={false} onDownloaded={async () => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "扫码导入" }));
  fireEvent.click(screen.getByRole("button", { name: "打开相机" }));
  const settings = await screen.findByRole("button", { name: "打开应用设置" });
  expect(screen.getByRole("alert").textContent).toContain("相机权限");
  fireEvent.click(settings);
  const { openAppSettings, scan } = await import("@tauri-apps/plugin-barcode-scanner");
  expect(openAppSettings).toHaveBeenCalledOnce();
  expect(scan).not.toHaveBeenCalled();
});

it("drops the pairing display when the two-minute timer fires", () => {
  vi.useFakeTimers();
  const onClose = vi.fn();
  render(<SyncPairingDialog onClose={onClose} code={{
    text: "encrypted-envelope",
    pin: "012345",
    image: "data:image/png;base64,",
    expiresAt: Date.now() + 120_000,
  }} />);
  expect(screen.getByText("012345")).toBeTruthy();
  act(() => vi.advanceTimersByTime(119_999));
  expect(onClose).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1));
  expect(onClose).toHaveBeenCalledOnce();
});
