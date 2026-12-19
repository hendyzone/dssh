import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import QuotaPanel, { resetQuotaCache } from "../src/components/QuotaPanel";
import { loadSettings, saveSettings } from "../src/store";
import fixture from "./fixtures/quota.json?raw";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const srv = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id, name, host: `${id}.local`, port: 22, username: "deng", ...extra,
});
const one = [srv("s1", "server-a", { sessionId: "ssh-1" })];
const two = [...one, srv("s2", "server-b", { sessionId: "ssh-2" })];
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  resetQuotaCache();
  vi.mocked(invoke).mockResolvedValue({ kind: "ok", body: fixture });
});
afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
});

it("renders channels as remaining percent with colours, reasons and masked accounts", async () => {
  const { container } = render(<QuotaPanel servers={one} visible onClose={() => {}} />);
  await flush();
  expect(invoke).toHaveBeenCalledWith("quota_fetch", { sessionId: "ssh-1" });
  const row = (name: string) => container.querySelector(`[data-channel="${name}"]`) as HTMLElement;
  // agy: Claude/GPT pool exhausted but Gemini still usable — card warns, not red.
  expect(row("agy").className).toContain("quota-warn");
  expect(row("agy").className).not.toContain("quota-danger");
  expect(within(row("agy")).getByText("Gemini 80% · Claude/GPT 0%")).toBeTruthy();
  expect(within(row("agy")).queryByText("剩 0%")).toBeNull();
  const fill = (label: string) =>
    within(row("agy")).getByRole("meter", { name: `agy ${label} 剩余` }).firstElementChild!.className;
  expect(fill("Claude/GPT · 每周")).toContain("quota-fill-danger");
  expect(fill("Gemini · 每周")).toContain("quota-fill-ok");
  expect(within(row("agy")).getByText("0%").className).toContain("quota-value-danger");
  expect(within(row("agy")).getByText("80%").className).not.toContain("quota-value-danger");
  expect(within(row("agy")).getByText("10-21 06:03 重置")).toBeTruthy();
  expect(within(row("agy")).getByText(/server-a/)).toBeTruthy();
  expect(row("kimi").className).toContain("quota-warn");
  expect(within(row("kimi")).getByText("未知")).toBeTruthy();
  expect(row("codex").className).toContain("quota-ok");
  expect(row("claude")).toBeNull();
  expect(screen.queryByRole("region", { name: "异常" })).toBeNull();
  expect(container.textContent).not.toContain("access token 已过期");
  expect(container.textContent).not.toContain("alice");
  expect(container.textContent).not.toContain("user@example.com");
  expect(within(row("deepseek")).getByText("余额 100.00 CNY")).toBeTruthy();
  // OpenCode Go: all three windows draw a bar with Chinese labels.
  const opencode = row("opencode-go");
  for (const label of ["5 小时", "每周", "每月"]) {
    expect(within(opencode).getByRole("meter", { name: `opencode-go ${label} 剩余` })).toBeTruthy();
    expect(within(opencode).getByText(label)).toBeTruthy();
  }
});

it("paints a multi-pool card red only when every pool is exhausted", async () => {
  const body = JSON.stringify({ meta: {}, channels: {
    agy: { ok: true, pools: [
      { pool: "Gemini Models", pool_id: "gemini", limit: "week", left_pct: 8 },
      { pool: "Claude and GPT models", pool_id: "claude_gpt", limit: "week", left_pct: 0 },
    ] },
    claude: { ok: true, five_hour_pct: 50, seven_day_pct: 93 },
  } });
  vi.mocked(invoke).mockResolvedValue({ kind: "ok", body });
  const { container } = render(<QuotaPanel servers={one} visible onClose={() => {}} />);
  await flush();
  const row = (name: string) => container.querySelector(`[data-channel="${name}"]`) as HTMLElement;
  expect(row("agy").className).toContain("quota-danger");
  expect(within(row("agy")).getByText("Gemini 8% · Claude/GPT 0%")).toBeTruthy();
  expect(row("claude").className).toContain("quota-danger");
  expect(within(row("claude")).getByText("剩 7%")).toBeTruthy();
});

it("explains whole-server failures and channel failures in the exceptions section", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ kind: "noPython" });
  const { container } = render(<QuotaPanel servers={one} visible onClose={() => {}} />);
  await flush();
  expect(screen.getByRole("region", { name: "异常" }).textContent).toContain("server-a");
  expect(screen.getByRole("region", { name: "异常" }).textContent).toContain("没有 python3，无法运行额度脚本");

  vi.mocked(invoke).mockResolvedValueOnce({ kind: "failed", message: "额度脚本运行失败（退出码 1）" });
  fireEvent.click(screen.getByLabelText("刷新额度"));
  await flush();
  expect(screen.getByRole("region", { name: "异常" }).textContent).toContain("额度脚本运行失败（退出码 1）");

  vi.mocked(invoke).mockRejectedValueOnce("额度查询超时");
  fireEvent.click(screen.getByLabelText("刷新额度"));
  await flush();
  expect(screen.getByRole("region", { name: "异常" }).textContent).toContain("额度查询超时");

  vi.mocked(invoke).mockResolvedValueOnce({ kind: "ok", body: "not json" });
  fireEvent.click(screen.getByLabelText("刷新额度"));
  await flush();
  expect(screen.getByRole("region", { name: "异常" }).textContent).toContain("额度脚本输出不是 JSON");
});

it("merges the same account across servers into one card and shows the server count", async () => {
  const body = (pct: number, reset: string) => JSON.stringify({ meta: { proxy: "set" }, channels: {
    kimi: { ok: true, account: "key-aaaaaaaaaaaa", week_used_pct: pct, week_reset: reset },
  } });
  vi.mocked(invoke).mockImplementation(async (_cmd, args) => {
    const sessionId = (args as { sessionId: string }).sessionId;
    return { kind: "ok", body: sessionId === "ssh-1" ? body(10, "10-22 01:00") : body(40, "10-22 02:00") };
  });
  const { container } = render(<QuotaPanel servers={two} visible onClose={() => {}} />);
  await flush();
  expect(screen.queryByLabelText("服务器")).toBeNull();
  expect(container.textContent).toContain("2 台服务器");
  const row = container.querySelector('[data-channel="kimi"]') as HTMLElement;
  expect(row).toBeTruthy();
  expect(within(row).getByText("2 台：server-a、server-b")).toBeTruthy();
  // The newer server's data wins: 40% used -> 60% left.
  expect(within(row).getByText("60%")).toBeTruthy();
  expect(within(row).getByText("10-22 02:00 重置")).toBeTruthy();
});

it("splits two accounts of the same channel into cards and labels each with its account", async () => {
  const body = (account: string) => JSON.stringify({ meta: { proxy: "set" }, channels: {
    kimi: { ok: true, account, five_hour_pct: 10 },
  } });
  vi.mocked(invoke).mockImplementation(async (_cmd, args) => {
    const sessionId = (args as { sessionId: string }).sessionId;
    return { kind: "ok", body: body(sessionId === "ssh-1" ? "key-111111111111" : "key-222222222222") };
  });
  const { container } = render(<QuotaPanel servers={two} visible onClose={() => {}} />);
  await flush();
  const rows = [...container.querySelectorAll('[data-channel="kimi"]')] as HTMLElement[];
  expect(rows).toHaveLength(2);
  expect(within(rows[0]).getByText("Key 1111")).toBeTruthy();
  expect(within(rows[1]).getByText("Key 2222")).toBeTruthy();
});

it("shows only failing servers' prompts in the exceptions section and marks missing proxy", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const failing = JSON.stringify({ meta: { proxy: "none" }, channels: {
    claude: { ok: false, code: "error", error: "接口报错" },
  } });
  const healthy = JSON.stringify({ meta: { proxy: "set" }, channels: {
    kimi: { ok: true, five_hour_pct: 10 },
  } });
  vi.mocked(invoke).mockImplementation(async (_cmd, args) => {
    const sessionId = (args as { sessionId: string }).sessionId;
    return { kind: "ok", body: sessionId === "ssh-1" ? failing : healthy };
  });
  const { container } = render(<QuotaPanel servers={two} visible onClose={() => {}} />);
  await flush();
  const failures = screen.getByRole("region", { name: "异常" });
  // Grouped per server: the server name appears once in its block with the failures and button.
  expect(within(failures).getAllByText("server-a")).toHaveLength(1);
  const groups = failures.querySelectorAll(".quota-exception-group");
  expect(groups).toHaveLength(1);
  const group = groups[0] as HTMLElement;
  expect(group.textContent).toContain("claude：接口报错");
  expect(group.textContent).toContain("未设代理");
  expect(group.textContent).not.toContain("server-a · claude");
  expect(within(group).getByLabelText("复制 server-a 的额度提示词")).toBeTruthy();
  expect(screen.queryByLabelText("复制 server-b 的额度提示词")).toBeNull();
  const button = screen.getByLabelText("复制 server-a 的额度提示词");
  fireEvent.click(button);
  await flush();
  expect(writeText).toHaveBeenCalledTimes(1);
  const prompt = writeText.mock.calls[0][0] as string;
  expect(prompt).toContain("其他错误（claude");
  expect(prompt).not.toContain("example.com");
  expect(prompt).not.toContain("abcdefghijklmnop");
  expect(button.textContent).toContain("已复制");
  await advance(2500);
  expect(button.textContent).toContain("复制提示词");
  writeText.mockRejectedValueOnce(new Error("denied"));
  fireEvent.click(button);
  await flush();
  expect(screen.getByRole("alert").textContent).toContain("复制失败");
  expect(container.textContent).toContain("server-a");
});

it("shows an empty state when every channel is hidden", async () => {
  const body = JSON.stringify({ meta: { proxy: "set" }, channels: {
    tokenline: { ok: false, code: "not_configured", error: "未配置 tokenline_base" },
    cursor: { ok: false, code: "no_credentials", error: "本机无凭据: auth.json" },
    deepseek: { ok: false, code: "missing_field", error: "凭据缺字段" },
    kimi: { ok: false, code: "http_401", error: "HTTP 401" },
  } });
  vi.mocked(invoke).mockResolvedValue({ kind: "ok", body });
  const { container } = render(<QuotaPanel servers={one} visible onClose={() => {}} />);
  await flush();
  expect(container.textContent).toContain("已连接的服务器没有可查的额度通道");
  expect(container.querySelector("[data-channel]")).toBeNull();
  expect(screen.queryByRole("region", { name: "异常" })).toBeNull();
});

it("asks to connect a server when none are given", async () => {
  const { container } = render(<QuotaPanel servers={[]} visible onClose={() => {}} />);
  await flush();
  expect(container.textContent).toContain("连接服务器后查看额度。");
});

it("polls every five minutes only while visible and stops on unmount", async () => {
  const view = render(<QuotaPanel servers={one} visible onClose={() => {}} />);
  await flush();
  expect(invoke).toHaveBeenCalledTimes(1);
  await advance(4 * 60_000);
  expect(invoke).toHaveBeenCalledTimes(1);
  await advance(60_000);
  expect(invoke).toHaveBeenCalledTimes(2);
  setHidden(true);
  await advance(11 * 60_000);
  expect(invoke).toHaveBeenCalledTimes(2);
  setHidden(false);
  await flush();
  expect(invoke).toHaveBeenCalledTimes(3);
  view.rerender(<QuotaPanel servers={one} visible={false} onClose={() => {}} />);
  await advance(11 * 60_000);
  expect(invoke).toHaveBeenCalledTimes(3);
  view.rerender(<QuotaPanel servers={one} visible onClose={() => {}} />);
  await flush();
  expect(invoke).toHaveBeenCalledTimes(4);
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
  await advance(30 * 60_000);
  expect(invoke).toHaveBeenCalledTimes(4);
});

it("queries saved servers without a session through quota_fetch_saved and caps concurrency at 4", async () => {
  const six = Array.from({ length: 6 }, (_, i) => srv(`s${i + 1}`, `server-${i + 1}`));
  let active = 0;
  let maxActive = 0;
  const resolvers: (() => void)[] = [];
  vi.mocked(invoke).mockImplementation((_cmd, args) => new Promise((resolve) => {
    expect("serverId" in (args as Record<string, unknown>)).toBe(true);
    active += 1;
    maxActive = Math.max(maxActive, active);
    resolvers.push(() => {
      active -= 1;
      resolve({ kind: "ok", body: JSON.stringify({ meta: {}, channels: {
        kimi: { ok: true, account: "key-aaaaaaaaaaaa", five_hour_pct: 10 },
      } }) });
    });
  }));
  const { container } = render(<QuotaPanel servers={six} visible onClose={() => {}} />);
  await flush();
  expect(invoke).toHaveBeenCalledWith("quota_fetch_saved", { serverId: "s1" });
  expect(container.textContent).toContain("查询中 6/6…");
  expect(resolvers).toHaveLength(4);
  expect(maxActive).toBe(4);
  while (resolvers.length > 0) {
    resolvers.splice(0).forEach((resolve) => resolve());
    await flush();
  }
  expect(invoke).toHaveBeenCalledTimes(6);
  expect(maxActive).toBe(4);
  expect(container.textContent).toContain("6 台服务器");
});

it("folds unreachable servers into one grey line and lists names only after expanding", async () => {
  vi.mocked(invoke).mockResolvedValue({ kind: "unreachable", message: "需要先手动连接一次并保存口令" });
  const seven = Array.from({ length: 7 }, (_, i) => srv(`u${i + 1}`, `server-${i + 1}`));
  const { container } = render(<QuotaPanel servers={seven} visible onClose={() => {}} />);
  await flush();
  const exceptions = screen.getByRole("region", { name: "异常" });
  expect(exceptions.textContent).toContain("7 台连不上");
  expect(exceptions.textContent).not.toContain("server-1");
  expect(exceptions.textContent).not.toContain("server-7");
  expect(exceptions.textContent).not.toContain("需要先手动连接");
  expect(container.querySelectorAll(".quota-exception-group")).toHaveLength(0);
  expect(screen.queryByLabelText("复制 server-1 的额度提示词")).toBeNull();
  fireEvent.click(within(exceptions).getByText("7 台连不上"));
  expect(exceptions.textContent).toContain("server-1、server-2、server-3、server-4、server-5、server-6、server-7");
});

it("hides not_installed channels and renders kimi month_code on the secondary line", async () => {
  vi.mocked(invoke).mockResolvedValue({ kind: "ok", body: JSON.stringify({ meta: {}, channels: {
    agy: { ok: false, code: "not_installed", error: "本机未装 agy" },
    kimi: { ok: true, month_pct: 15.3, month_reset: "2027-01-01 00:00", month_code_pct: 35.8,
            five_hour_pct: 0, five_hour_reset: "2026-12-19 18:25" },
  } }) });
  const { container } = render(<QuotaPanel servers={one} visible onClose={() => {}} />);
  await flush();
  expect(container.querySelector('[data-channel="agy"]')).toBeNull();
  const row = container.querySelector('[data-channel="kimi"]') as HTMLElement;
  expect(within(row).getByText("每月 · Code 剩 64.2%")).toBeTruthy();
  expect(within(row).getByRole("meter", { name: "kimi 每月 剩余" })).toBeTruthy();
  expect(within(row).queryByRole("meter", { name: "kimi 每月 · Code 剩余" })).toBeNull();
});

it("reuses a fresh result when the panel is reopened", async () => {
  const first = render(<QuotaPanel servers={one} visible onClose={() => {}} />);
  await flush();
  first.unmount();
  render(<QuotaPanel servers={one} visible onClose={() => {}} />);
  await flush();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/更新于/)).toBeTruthy();
});


it("dedupes connections sharing an ssh endpoint and prefers the one with an open pane", async () => {
  const servers = [
    srv("s1", "dup-1", { host: "SAME.local", port: 22, username: "deng" }),
    srv("s2", "dup-2", { host: "same.local", port: 22, username: "deng", sessionId: "ssh-2" }),
    srv("s3", "other", { host: "other.local", port: 22, username: "deng" }),
  ];
  const { container } = render(<QuotaPanel servers={servers} visible onClose={() => {}} />);
  await flush();
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenCalledWith("quota_fetch", { sessionId: "ssh-2" });
  expect(invoke).toHaveBeenCalledWith("quota_fetch_saved", { serverId: "s3" });
  expect(container.textContent).toContain("2 台服务器");
});

it("keeps only the newest report per machine id and drops the older one entirely", async () => {
  const body = (pct: number, extra: Record<string, unknown> = {}) => JSON.stringify({ meta: { proxy: "set", machine: "m-same" }, channels: {
    cursor: { ok: true, total_pct: pct },
    ...extra,
  } });
  let tick = 1000;
  const spy = vi.spyOn(Date, "now").mockImplementation(() => (tick += 100));
  vi.mocked(invoke).mockImplementation(async (_cmd, args) => {
    const serverId = (args as { serverId?: string }).serverId;
    if (serverId === "s1") return { kind: "ok", body: body(10, { kimi: { ok: false, code: "error", error: "old failure" } }) };
    if (serverId === "s2") return { kind: "ok", body: body(40) };
    return { kind: "ok", body: JSON.stringify({ meta: { proxy: "set", machine: "m-other" }, channels: {
      cursor: { ok: true, total_pct: 20 },
    } }) };
  });
  const servers = [srv("s1", "server-a"), srv("s2", "server-b"), srv("s3", "server-c")];
  const { container } = render(<QuotaPanel servers={servers} visible onClose={() => {}} />);
  await flush();
  spy.mockRestore();
  const rows = [...container.querySelectorAll('[data-channel="cursor"]')] as HTMLElement[];
  expect(rows).toHaveLength(2);
  expect(within(rows[0]).getByText("60%")).toBeTruthy();
  expect(within(rows[0]).getByText("server-a")).toBeTruthy();
  expect(within(rows[1]).getByText("80%")).toBeTruthy();
  expect(container.querySelector(".quota-list")!.textContent).not.toContain("server-b");
  expect(screen.queryByRole("region", { name: "异常" })).toBeNull();
  expect(container.textContent).toContain("2 台服务器");
});

it("merges agy of the same account across machines into a single card", async () => {
  const body = (client: string) => JSON.stringify({ meta: { proxy: "set", machine: `m-${client}` }, channels: {
    agy: { ok: true, account: "ab…@example.com", pools: [
      { pool: "Gemini Models", pool_id: "gemini", limit: "week", left_pct: 80 },
      { pool: "Claude and GPT models", pool_id: "claude_gpt", limit: "week", left_pct: 50 },
    ] },
  } });
  vi.mocked(invoke).mockImplementation(async (_cmd, args) => {
    const serverId = (args as { serverId?: string }).serverId;
    return { kind: "ok", body: body(serverId) };
  });
  const { container } = render(<QuotaPanel servers={[srv("s1", "server-a"), srv("s2", "server-b")]} visible onClose={() => {}} />);
  await flush();
  const rows = [...container.querySelectorAll('[data-channel="agy"]')] as HTMLElement[];
  expect(rows).toHaveLength(1);
  expect(within(rows[0]).getByText("2 台：server-a、server-b")).toBeTruthy();
});

it("hides token_expired channels from cards and exceptions", async () => {
  vi.mocked(invoke).mockResolvedValue({ kind: "ok", body: JSON.stringify({ meta: { proxy: "set" }, channels: {
    claude: { ok: false, code: "token_expired", error: "access token 已过期" },
    kimi: { ok: true, five_hour_pct: 10 },
  } }) });
  const { container } = render(<QuotaPanel servers={one} visible onClose={() => {}} />);
  await flush();
  expect(container.querySelector('[data-channel="claude"]')).toBeNull();
  expect(screen.queryByRole("region", { name: "异常" })).toBeNull();
});

it("queries all servers when quotaServerIds is unset", async () => {
  render(<QuotaPanel servers={two} visible onClose={() => {}} />);
  await flush();
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenCalledWith("quota_fetch", { sessionId: "ssh-1" });
  expect(invoke).toHaveBeenCalledWith("quota_fetch", { sessionId: "ssh-2" });
});

it("selects servers in the panel, persists the choice and queries newly checked servers immediately", async () => {
  saveSettings({ ...loadSettings(), quotaServerIds: ["s1"] });
  vi.mocked(invoke).mockImplementation(async (_cmd, args) => {
    const sessionId = (args as { sessionId?: string }).sessionId;
    return { kind: "ok", body: JSON.stringify({ meta: { proxy: "set" }, channels: {
      cursor: { ok: true, total_pct: sessionId === "ssh-1" ? 10 : 20 },
    } }) };
  });
  const view = render(<QuotaPanel servers={two} visible onClose={() => {}} />);
  await flush();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("quota_fetch", { sessionId: "ssh-1" });
  expect(view.container.textContent).toContain("1 台服务器");

  fireEvent.click(screen.getByLabelText("选择服务器"));
  const dialog = screen.getByRole("dialog", { name: "选择服务器" });
  const boxes = within(dialog).getAllByRole("checkbox") as HTMLInputElement[];
  expect(boxes.map((b) => (b.closest("label")?.textContent ?? "").trim())).toEqual(["server-a", "server-b"]);
  expect(boxes.map((b) => b.checked)).toEqual([true, false]);

  fireEvent.click(within(dialog).getByLabelText("server-b"));
  await flush();
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenCalledWith("quota_fetch", { sessionId: "ssh-2" });
  expect(loadSettings().quotaServerIds).toEqual(["s1", "s2"]);
  expect(view.container.textContent).toContain("2 台服务器");

  fireEvent.click(within(dialog).getByLabelText("server-a"));
  await flush();
  expect(loadSettings().quotaServerIds).toEqual(["s2"]);
  expect(view.container.textContent).toContain("1 台服务器");
  const remainingRows = [...view.container.querySelectorAll('[data-channel="cursor"]')] as HTMLElement[];
  expect(remainingRows).toHaveLength(1);
  expect(within(remainingRows[0]).getByText("server-b")).toBeTruthy();
  expect(view.container.querySelector(".quota-list")!.textContent).not.toContain("server-a");
  expect(invoke).toHaveBeenCalledTimes(2);

  fireEvent.click(within(dialog).getByText("全选"));
  await flush();
  expect(loadSettings().quotaServerIds).toEqual(["s1", "s2"]);
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(invoke).toHaveBeenLastCalledWith("quota_fetch", { sessionId: "ssh-1" });

  fireEvent.click(within(dialog).getByText("完成"));
  expect(screen.queryByRole("dialog", { name: "选择服务器" })).toBeNull();
  view.unmount();

  // Persisted choice survives a fresh panel: unchecking s2 leaves only s1 queried.
  resetQuotaCache();
  vi.mocked(invoke).mockClear();
  const saved = loadSettings();
  saveSettings({ ...saved, quotaServerIds: ["s1"] });
  render(<QuotaPanel servers={two} visible onClose={() => {}} />);
  await flush();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("quota_fetch", { sessionId: "ssh-1" });
});
