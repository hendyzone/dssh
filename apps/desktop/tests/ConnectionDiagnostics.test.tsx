import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MobileApp from "../src/components/MobileApp";
import TerminalView from "../src/components/TerminalView";
import { copyTextWithFallback, type DiagnoseReport } from "../src/components/ConnectionDiagnosticsDialog";
import type { ServerEntry } from "../src/types";

const mocks = vi.hoisted(() => ({
  init: vi.fn(),
  invoke: vi.fn(),
  listen: vi.fn(),
  instances: [] as any[],
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("ghostty-web/ghostty-vt.wasm?url", () => ({ default: "test.wasm" }));
vi.mock("ghostty-web", () => ({
  init: mocks.init,
  FitAddon: class {
    observeResize() {}
    fit() {}
  },
  Terminal: class {
    options: any;
    cols = 80;
    rows = 24;
    constructor(options: any) {
      this.options = options;
      mocks.instances.push(this);
    }
    loadAddon() {}
    open(root: HTMLElement) {
      root.innerHTML = '<textarea aria-label="Terminal input"></textarea><canvas></canvas>';
    }
    focus() {}
    write = vi.fn();
    scrollLines = vi.fn();
    scrollToBottom = vi.fn();
    getMode = vi.fn(() => false);
    getViewportY = vi.fn(() => 0);
    getScrollbackLength = vi.fn(() => 0);
    getSelection = vi.fn(() => "");
    hasMouseTracking = vi.fn(() => false);
    paste = vi.fn();
    selectAll = vi.fn();
    attachCustomKeyEventHandler() {}
    onData() {
      return { dispose() {} };
    }
    onResize() {
      return { dispose() {} };
    }
    onScroll() {
      return { dispose() {} };
    }
    onRender() {
      return { dispose() {} };
    }
    dispose() {}
  },
}));

const sampleServer: ServerEntry = {
  id: "srv-1",
  name: "demo-host",
  host: "203.0.113.10",
  port: 22,
  username: "ops",
  authMethod: "publicKey",
  keyPath: "/tmp/imported-keys/key-1",
};

const sampleReport: DiagnoseReport = {
  target: "ops@203.0.113.10:22",
  authMethod: "publicKey",
  appVersion: "1.2.45",
  os: "android/aarch64",
  ok: false,
  summary: "卡在「TCP 与握手标识」：对端立即关闭连接且未发握手数据（0 字节 EOF）",
  steps: [
    {
      key: "credentials",
      title: "本机凭据",
      status: "ok",
      durationMs: 2,
      detail: "应用导入私钥，算法 ssh-ed25519，公钥指纹 SHA256:testfp",
    },
    {
      key: "dns",
      title: "地址解析",
      status: "ok",
      durationMs: 5,
      detail: "解析结果：203.0.113.10:22",
    },
    {
      key: "tcp_banner",
      title: "TCP 与握手标识",
      status: "error",
      durationMs: 14,
      detail: "TCP 已连通（本地出口 198.18.0.1:43210（常见代理 TUN 虚拟网段） → 203.0.113.10:22），但对端立即关闭连接且未发握手数据（0 字节 EOF）",
    },
    {
      key: "ssh_auth",
      title: "SSH 认证与会话",
      status: "skipped",
      durationMs: 0,
      detail: "TCP 与握手标识未通过，跳过 SSH 认证",
    },
  ],
};

const sampleLogs = [
  "dssh v1.2.45 (android/aarch64) diagnostics",
  '{"kind":"ssh_connect_failed","message":"ops@203.0.113.10:22 -> connection failed"}',
].join("\n");

const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
};

describe("ConnectionDiagnostics", () => {
  beforeEach(() => {
    mocks.instances.length = 0;
    mocks.init.mockReset().mockResolvedValue(undefined);
    mocks.listen.mockReset().mockResolvedValue(() => {});
    mocks.invoke.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(navigator, "clipboard");
  });

  it("opens per-server diagnostics and global diagnostics logs from MobileApp and copies reports", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "servers_list") return [sampleServer];
      if (command === "android_check_update") return null;
      if (command === "ssh_diagnose") return sampleReport;
      if (command === "diagnostics_read") return sampleLogs;
      return undefined;
    });

    render(<MobileApp />);
    await screen.findByText("demo-host");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "诊断 demo-host" }));
    });

    await waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith("ssh_diagnose", {
        params: {
          host: "203.0.113.10",
          port: 22,
          username: "ops",
          authMethod: "publicKey",
          secret: "/tmp/imported-keys/key-1",
          passphrase: null,
          serverId: "srv-1",
        },
      });
    });

    expect(await screen.findByRole("dialog", { name: "连接诊断 · demo-host" })).toBeTruthy();
    expect(screen.getAllByText("通过").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("失败").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("跳过")).toBeTruthy();
    expect(screen.getAllByText(/0 字节 EOF/).length).toBeGreaterThanOrEqual(1);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "复制诊断报告" }));
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    const copiedReport = writeText.mock.calls[0][0] as string;
    expect(copiedReport).toContain("ops@203.0.113.10:22");
    expect(copiedReport).toContain("[通过] 本机凭据");
    expect(copiedReport).toContain("[失败] TCP 与握手标识");
    expect(copiedReport).toContain("[跳过] SSH 认证与会话");
    expect(screen.getByRole("button", { name: "已复制" })).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: "关闭" }).at(-1)!);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "诊断日志" }));
    });

    expect(await screen.findByText(/ssh_connect_failed/)).toBeTruthy();
    expect(mocks.invoke).toHaveBeenCalledWith("diagnostics_read");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "复制诊断日志" }));
    });
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(writeText.mock.calls[1][0]).toBe(sampleLogs);
    expect(screen.getByRole("button", { name: "已复制" })).toBeTruthy();
  });

  it("falls back to execCommand copy when navigator.clipboard is rejected", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    const original = Object.getOwnPropertyDescriptor(document, "execCommand");
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });

    try {
      const ok = await copyTextWithFallback("fallback-report");
      expect(ok).toBe(true);
      expect(execCommand).toHaveBeenCalledWith("copy");
      expect(document.querySelectorAll("textarea")).toHaveLength(0);
    } finally {
      if (original) Object.defineProperty(document, "execCommand", original);
      else Reflect.deleteProperty(document, "execCommand");
    }
  });

  it("shows terminal init error, reports it, and renders reconnect and diagnose buttons when ghostty init fails", async () => {
    mocks.init.mockRejectedValueOnce(new Error("wasm load failed"));
    mocks.invoke.mockResolvedValue(undefined);

    render(
      <TerminalView
        session={{
          id: "pane-1",
          server: {
            id: "s1",
            name: "example-box",
            host: "example.test",
            port: 22,
            username: "deploy",
            authMethod: "password",
          },
        }}
        active
        settings={{ themeId: "tokyo-night", fontSize: 14, fontFamily: "monospace" }}
        onBackendReady={vi.fn()}
      />,
    );

    await settle();

    expect(screen.queryByText(/正在连接/)).toBeNull();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("终端初始化失败");
    expect(alert.textContent).toContain("wasm load failed");
    expect(mocks.invoke).toHaveBeenCalledWith(
      "desktop_report_error",
      expect.objectContaining({
        message: expect.stringContaining("Terminal init failed: Error: wasm load failed"),
      }),
    );
    expect(screen.getByRole("button", { name: /点此重连/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "诊断连接" })).toBeTruthy();
  });

  it("opens connection diagnostics dialog with lastError when ssh_connect fails", async () => {
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "ssh_connect") throw new Error("连接超时（12s 未完成 TCP/SSH 握手）");
      if (command === "ssh_diagnose") {
        return {
          ...sampleReport,
          target: "deploy@example.test:22",
          authMethod: "password",
        };
      }
      return undefined;
    });

    render(
      <TerminalView
        session={{
          id: "pane-2",
          server: {
            id: "s2",
            name: "app-box",
            host: "example.test",
            port: 22,
            username: "deploy",
            authMethod: "password",
          },
        }}
        active
        settings={{ themeId: "tokyo-night", fontSize: 14, fontFamily: "monospace" }}
        onBackendReady={vi.fn()}
      />,
    );

    await settle();

    const diagnoseButton = screen.getByRole("button", { name: "诊断连接" });
    await act(async () => {
      fireEvent.click(diagnoseButton);
    });

    expect(await screen.findByRole("dialog", { name: "连接诊断 · app-box" })).toBeTruthy();
    expect(screen.getByText(/连接超时（12s 未完成 TCP\/SSH 握手）/)).toBeTruthy();
    expect(screen.getAllByText(/0 字节 EOF/).length).toBeGreaterThanOrEqual(1);
  });
});
