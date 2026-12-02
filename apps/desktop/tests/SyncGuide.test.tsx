import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import SettingsModal from "../src/components/SettingsModal";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

beforeEach(() => {
  invokeMock.mockReset().mockImplementation(async (command) => {
    if (command === "sync_pairing_ready") return [false, false];
    if (command === "sync_test") return { fullName: "example/dssh-config", private: true };
    throw new Error(`Unexpected command: ${command}`);
  });
});

async function setup() {
  render(
    <SettingsModal
      settings={{ themeId: "nord", fontSize: 14, fontFamily: "monospace" }}
      onChange={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  await act(async () => {
    fireEvent.mouseDown(screen.getByRole("tab", { name: "同步" }), { button: 0, ctrlKey: false });
  });
}
it("explains preparation, credential limits and replacement before syncing", async () => {
  await setup();
  expect(screen.getByText("Contents: Read and write")).toBeTruthy();
  expect(screen.getByText(/SSH 密码、私钥文件及口令/)).toBeTruthy();
  expect(screen.getByText(/整体替换本机连接列表/)).toBeTruthy();
  expect(screen.queryByPlaceholderText("已保存（留空保持不变）")).toBeNull();
  expect(invokeMock.mock.calls).toEqual([["sync_pairing_ready"]]);
});
it("accepts a repository URL and tests access without sending the encryption password", async () => {
  await setup();
  fireEvent.change(screen.getByLabelText("仓库地址或名称"), {
    target: { value: "https://github.com/example/dssh-config/" },
  });
  fireEvent.change(screen.getByLabelText("同步密码"), {
    target: { value: "synthetic-test-only" },
  });
  fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("sync_test", {
      repository: "example/dssh-config",
      pat: null,
    }),
  );
  // Only the wizard's own status line: the update-notes dialog may also mention 「连接成功」.
  const syncPanel = screen.getByRole("tabpanel", { name: "同步" });
  const status = await within(syncPanel).findByText(/^连接成功：/, { selector: '[role="status"]' });
  expect(status.textContent).toBe("连接成功：example/dssh-config（私有仓库）");
});
it("rejects invalid repository text with an actionable example", async () => {
  await setup();
  fireEvent.change(screen.getByLabelText("仓库地址或名称"), {
    target: { value: "not a repository" },
  });
  fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
  expect(screen.getByText(/失败：请填写/)).toBeTruthy();
  expect(invokeMock.mock.calls).toEqual([["sync_pairing_ready"]]);
});

it.each(["returns undefined", "throws synchronously"])("keeps sync settings open when the readiness check %s", async (behavior) => {
  invokeMock.mockReset();
  if (behavior === "throws synchronously") {
    invokeMock.mockImplementation(() => { throw new Error("IPC unavailable"); });
  }
  await setup();
  expect(invokeMock).toHaveBeenCalledWith("sync_pairing_ready");
  expect(screen.getByRole("tabpanel", { name: "同步" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "测试连接" })).toBeTruthy();
});
