import { describe, expect, it } from "vitest";
import fixture from "./fixtures/quota.json?raw";
import {
  aggregateQuota,
  dedupeByEndpoint,
  dedupeByMachine,
  failureCode,
  maskAccount,
  parseChannel,
  parseQuotaReport,
  channelStatus,
  poolsLevel,
  quotaLevel,
  quotaStale,
  scrubReason,
  toLeftPct,
  windowLabel,
  QUOTA_REFRESH_MS,
} from "../src/lib/quota";

const channel = (report: ReturnType<typeof parseQuotaReport>, name: string) =>
  report.channels.find((c) => c.name === name)!;

describe("toLeftPct", () => {
  it("converts used% to left% and keeps left% as is", () => {
    expect(toLeftPct(7, "used")).toBe(93);
    expect(toLeftPct(80, "left")).toBe(80);
    expect(toLeftPct("43.0", "used")).toBe(57);
    expect(toLeftPct(33.33, "used")).toBe(66.7);
  });
  it("clamps out-of-range values and returns null for missing ones", () => {
    expect(toLeftPct(120, "used")).toBe(0);
    expect(toLeftPct(-5, "left")).toBe(0);
    expect(toLeftPct(null, "used")).toBeNull();
    expect(toLeftPct(undefined, "left")).toBeNull();
    expect(toLeftPct("n/a", "used")).toBeNull();
    expect(toLeftPct("", "used")).toBeNull();
  });
});

describe("quotaLevel", () => {
  it("marks ≤10% red and ≤25% yellow", () => {
    expect(quotaLevel(0)).toBe("danger");
    expect(quotaLevel(10)).toBe("danger");
    expect(quotaLevel(10.1)).toBe("warn");
    expect(quotaLevel(25)).toBe("warn");
    expect(quotaLevel(25.1)).toBe("ok");
    expect(quotaLevel(null)).toBe("unknown");
  });
});

describe("failureCode", () => {
  const fail = (code: string | undefined, error: string) => ({ ok: false, error, ...(code ? { code } : {}) });
  it("uses the script's code and infers one for older output", () => {
    expect(failureCode(parseChannel("x", fail("token_expired", "whatever")))).toBe("token_expired");
    expect(failureCode(parseChannel("x", fail(undefined, "本机无凭据: auth.json")))).toBe("no_credentials");
    expect(failureCode(parseChannel("x", fail(undefined, "凭据缺字段/未配置: 'deepseek'")))).toBe("missing_field");
    expect(failureCode(parseChannel("x", fail(undefined, "access token 已过期，跑一次 claude")))).toBe("token_expired");
    expect(failureCode(parseChannel("x", fail(undefined, "<urlopen error timed out>  (未设代理)")))).toBe("timeout");
    expect(failureCode(parseChannel("x", fail(undefined, "HTTP 401: nope")))).toBe("http_401");
    expect(failureCode(parseChannel("x", fail(undefined, "本机未装 agy")))).toBe("not_installed");
    expect(failureCode(parseChannel("x", fail(undefined, "boom")))).toBe("error");
  });
});

describe("windowLabel", () => {
  it("names the windows each channel reports", () => {
    expect(windowLabel("five_hour")).toEqual({ label: "5 小时", primary: true });
    expect(windowLabel("week")).toEqual({ label: "每周", primary: true });
    expect(windowLabel("win_300m")).toEqual({ label: "5 小时", primary: true });
    expect(windowLabel("7d")).toEqual({ label: "每周", primary: true });
    expect(windowLabel("1d")).toEqual({ label: "1 天", primary: true });
    expect(windowLabel("total")).toEqual({ label: "本周期", primary: true });
    expect(windowLabel("month")).toEqual({ label: "每月", primary: true });
    expect(windowLabel("month_code")).toEqual({ label: "每月 · Code", primary: false });
    expect(windowLabel("weekly_Fable")).toEqual({ label: "每周 · Fable", primary: false });
    expect(windowLabel("extra[gpt-x]")).toEqual({ label: "gpt-x", primary: false });
    expect(windowLabel("auto").primary).toBe(false);
  });
});

describe("parseQuotaReport", () => {
  const report = parseQuotaReport(fixture);

  it("reads meta and keeps channel order", () => {
    expect(report.host).toBe("example-host");
    expect(report.proxy).toBe("set");
    expect(report.channels.map((c) => c.name)).toEqual([
      "tokenline", "kimi", "deepseek", "opencode-go", "codex", "cursor", "agy",
    ]);
    expect(report.inactive).toEqual(["claude"]);
  });

  it("converts used% channels to remaining", () => {
    const claude = parseChannel("claude", {
      ok: true, plan: "max / example_tier", five_hour_pct: 7.0, five_hour_reset: "10-18 09:19",
      seven_day_pct: 93.0, seven_day_reset: "10-22 18:59", weekly_Fable_pct: 0, extra_usage: "off",
    });
    expect(claude.windows.filter((w) => w.primary).map((w) => [w.label, w.leftPct, w.reset])).toEqual([
      ["5 小时", 93, "10-18 09:19"],
      ["每周", 7, "10-22 18:59"],
    ]);
    expect(claude.leftPct).toBe(7);
    expect(claude.level).toBe("danger");
    expect(claude.windows.find((w) => w.id === "weekly_Fable")).toMatchObject({ leftPct: 100, primary: false });
    const kimi = channel(report, "kimi");
    expect(kimi.leftPct).toBe(20);
    expect(kimi.level).toBe("warn");
    expect(kimi.windows.find((w) => w.id === "win_300m")).toMatchObject({ leftPct: null, reset: "10-18 05:38" });
    expect(channel(report, "codex")).toMatchObject({ leftPct: 100, level: "ok" });
    const opencode = channel(report, "opencode-go");
    expect(opencode.windows.map((w) => [w.label, w.leftPct, w.primary])).toEqual([
      ["5 小时", 100, true],
      ["每周", 59, true],
      ["每月", 52, true],
    ]);
    const cursor = channel(report, "cursor");
    expect(cursor.windows.find((w) => w.id === "total")).toMatchObject({ leftPct: 100, reset: "11-01 00:00", primary: true });
    expect(cursor.windows.find((w) => w.id === "api")).toMatchObject({ leftPct: 70, primary: false });
  });

  it("reads agy left% pools without inverting them", () => {
    const agy = channel(report, "agy");
    expect(agy.windows.map((w) => [w.label, w.leftPct, w.reset])).toEqual([
      ["Gemini · 每周", 80, "10-24 03:12"],
      ["Gemini · 5 小时", 100, "10-18 09:34"],
      ["Claude/GPT · 每周", 0, "10-21 06:03"],
    ]);
    expect(agy.leftPct).toBe(0);
    expect(agy.account).toBe("ab…@example.com");
  });

  it("shows balances for channels without a percentage", () => {
    expect(channel(report, "deepseek")).toMatchObject({ leftPct: null, level: "unknown", summary: ["余额 100.00 CNY"] });
    const tokenline = channel(report, "tokenline");
    expect(tokenline.summary).toEqual(["Key 已用 $1,234.5"]);
    expect(tokenline.notes).toContain("账户余额未取到");
  });

  it("keeps FAIL reasons but scrubs accounts, tokens and home paths", () => {
    const fail = parseChannel("claude", {
      ok: false, code: "error",
      error: "failed for user@example.com, Bearer abcdefghijklmnopqrstuv, /home/alice/.claude/.credentials.json",
    });
    expect(fail).toMatchObject({ ok: false, code: "error", level: "fail", windows: [] });
    expect(fail.error).not.toContain("user@");
    expect(fail.error).toContain("u…@example.com");
    expect(fail.error).not.toContain("abcdefghijklmnop");
    expect(fail.error).not.toContain("alice");
  });

  it("rejects output that is not quota JSON", () => {
    expect(() => parseQuotaReport("Traceback (most recent call last)")).toThrow("不是 JSON");
    expect(() => parseQuotaReport("{}")).toThrow("channels");
    expect(() => parseQuotaReport({ channels: [] })).toThrow("channels");
    expect(parseQuotaReport({ channels: {} })).toEqual({ host: "", at: "", proxy: "", channels: [], inactive: [] });
  });
});

describe("multi-pool channels (agy)", () => {
  const pool = (name: string, id: string, limit: string, left: number) =>
    ({ pool: name, pool_id: id, limit, left_pct: left, reset: "10-21 06:03" });

  it("groups windows by pools[].pool and only warns when one pool is exhausted", () => {
    const agy = parseChannel("agy", { ok: true, pools: [
      pool("Gemini Models", "gemini", "week", 77), pool("Gemini Models", "gemini", "5h", 88),
      pool("Claude and GPT models", "claude_gpt", "week", 0),
    ] });
    expect(agy.windows.map((w) => w.pool)).toEqual(["Gemini Models", "Gemini Models", "Claude and GPT models"]);
    expect(agy.pools).toEqual([
      { id: "Gemini Models", label: "Gemini", leftPct: 77, level: "ok" },
      { id: "Claude and GPT models", label: "Claude/GPT", leftPct: 0, level: "danger" },
    ]);
    expect(agy.level).toBe("warn");
    expect(channelStatus(agy)).toBe("Gemini 77% · Claude/GPT 0%");
    // Each row is still coloured by its own value.
    expect(agy.windows.map((w) => quotaLevel(w.leftPct))).toEqual(["ok", "ok", "danger"]);
  });

  it("is red when every pool is exhausted", () => {
    const agy = parseChannel("agy", { ok: true, pools: [
      pool("Gemini Models", "gemini", "week", 10), pool("Gemini Models", "gemini", "5h", 60),
      pool("Claude and GPT models", "claude_gpt", "week", 0),
    ] });
    expect(agy.pools?.map((p) => p.leftPct)).toEqual([10, 0]);
    expect(agy.level).toBe("danger");
    expect(channelStatus(agy)).toBe("Gemini 10% · Claude/GPT 0%");
  });

  it("uses the lowest pool when none is exhausted, ignoring pools without data", () => {
    expect(poolsLevel([
      { id: "a", label: "A", leftPct: 20, level: "warn" },
      { id: "b", label: "B", leftPct: 90, level: "ok" },
    ])).toBe("warn");
    expect(poolsLevel([
      { id: "a", label: "A", leftPct: null, level: "unknown" },
      { id: "b", label: "B", leftPct: 5, level: "danger" },
    ])).toBe("danger");
    expect(poolsLevel([{ id: "a", label: "A", leftPct: null, level: "unknown" }])).toBe("unknown");
  });

  it("keeps a single pool on the plain 剩 X% view", () => {
    const agy = parseChannel("agy", { ok: true, pools: [
      pool("Gemini Models", "gemini", "week", 5), pool("Gemini Models", "gemini", "5h", 70),
    ] });
    expect(agy.pools).toBeUndefined();
    expect(agy).toMatchObject({ leftPct: 5, level: "danger" });
    expect(channelStatus(agy)).toBe("剩 5%");
  });

  it("lets limit_reached override the per-pool view", () => {
    const agy = parseChannel("agy", { ok: true, limit_reached: true, pools: [
      pool("Gemini Models", "gemini", "week", 80), pool("Claude and GPT models", "claude_gpt", "week", 50),
    ] });
    expect(agy).toMatchObject({ leftPct: 0, level: "danger" });
    expect(agy.pools).toBeUndefined();
    expect(channelStatus(agy)).toBe("剩 0%");
  });
});

describe("single-pool channels (regression)", () => {
  it("still shows 剩 X% and colours by the lowest primary window", () => {
    const claude = parseChannel("claude", { ok: true, five_hour_pct: 80, seven_day_pct: 5 });
    expect(claude.pools).toBeUndefined();
    expect(claude).toMatchObject({ leftPct: 20, level: "warn" });
    expect(channelStatus(claude)).toBe("剩 20%");
    const red = parseChannel("codex", { ok: true, "5h_used_pct": 95, "7d_used_pct": 10 });
    expect(red).toMatchObject({ leftPct: 5, level: "danger" });
    expect(channelStatus(red)).toBe("剩 5%");
    expect(channelStatus(parseChannel("deepseek", { ok: true, balance: "1 CNY" }))).toBe("OK");
    expect(channelStatus(parseChannel("x", { ok: false, error: "e" }))).toBe("FAIL");
  });
});

describe("parseChannel edge cases", () => {
  it("tolerates missing fields", () => {
    expect(parseChannel("x", { ok: true })).toMatchObject({ ok: true, windows: [], summary: [], leftPct: null, level: "unknown" });
    expect(parseChannel("x", { ok: false })).toMatchObject({ ok: false, error: "未给出原因", level: "fail" });
    expect(parseChannel("x", "junk")).toMatchObject({ ok: false, level: "fail" });
    expect(parseChannel("x", null)).toMatchObject({ ok: false, level: "fail" });
    expect(parseChannel("agy", { ok: true, pools: [null, { left_pct: "oops" }] }).windows).toEqual([
      { id: "pool0:0", label: "pool0", leftPct: null, reset: undefined, primary: true, pool: undefined },
    ]);
  });
  it("flags hard limits and stale fallbacks", () => {
    expect(parseChannel("codex", { ok: true, limit_reached: true, "5h_used_pct": 40 })).toMatchObject({
      leftPct: 0, level: "danger", notes: ["已触顶"],
    });
    const stale = parseChannel("codex", { ok: true, source: "本地会话日志", STALE: true, primary_used_pct: 50, primary_reset: "10-18 01:00" });
    expect(stale.windows[0]).toMatchObject({ label: "主窗口", leftPct: 50 });
    expect(stale.notes[0]).toContain("过重置点");
    expect(parseChannel("deepseek", { ok: true, available: false }).level).toBe("danger");
  });
});

describe("maskAccount / scrubReason", () => {
  it("masks accounts", () => {
    expect(maskAccount("alice@example.com")).toBe("a…@example.com");
    expect(maskAccount("ab…@example.com")).toBe("a…@example.com");
    expect(maskAccount("abcdef")).toBe("ab…");
    expect(maskAccount("abc")).toBe("…");
  });
  it("scrubs long tokens and limits length", () => {
    expect(scrubReason("key sk-ABCDEFGHIJKLMNOP")).toBe("key sk-***");
    expect(scrubReason("jwt eyJhbGciOiJIUzI1NiJ9.x")).toBe("jwt eyJ***");
    expect(scrubReason("x".repeat(500))).toHaveLength(3);
    expect(scrubReason("y ".repeat(300)).length).toBe(200);
  });
});

describe("hidden inactive channels", () => {
  it("drops the never-configured and token_expired codes into inactive and keeps other FAILs", () => {
    const report = parseQuotaReport({ channels: {
      tokenline: { ok: false, code: "not_configured", error: "未配置 tokenline_base" },
      cursor: { ok: false, code: "no_credentials", error: "本机无凭据: auth.json" },
      deepseek: { ok: false, code: "missing_field", error: "凭据缺字段" },
      kimi: { ok: false, code: "http_401", error: "HTTP 401" },
      codex: { ok: false, code: "network", error: "unreachable" },
      agy: { ok: false, code: "timeout", error: "超时" },
      claude: { ok: false, code: "token_expired", error: "access token 已过期" },
    } });
    expect(report.channels.map((c) => c.name)).toEqual(["codex", "agy"]);
    expect(report.inactive).toEqual(["tokenline", "cursor", "deepseek", "kimi", "claude"]);
    const { channels, failures } = aggregateQuota([
      { server: "s1", name: "box", fetchedAt: 1, state: "ok", report },
    ]);
    expect(channels.map((c) => c.name)).toEqual([]);
    expect(failures.map((f) => f.channel)).toEqual(["codex", "agy"]);
  });

  it("hides not_installed alongside the other inactive codes", () => {
    const report = parseQuotaReport({ channels: {
      agy: { ok: false, code: "not_installed", error: "本机未装 agy" },
      claude: { ok: true, five_hour_pct: 10 },
    } });
    expect(report.channels.map((c) => c.name)).toEqual(["claude"]);
    expect(report.inactive).toEqual(["agy"]);
  });

  it("also hides older output without a code field", () => {
    const report = parseQuotaReport({ channels: {
      tokenline: { ok: false, error: "未配置 tokenline_base" },
      cursor: { ok: false, error: "本机无凭据: auth.json" },
      deepseek: { ok: false, error: "凭据缺字段/未配置: 'deepseek'" },
      kimi: { ok: false, error: "HTTP 401: nope" },
      codex: { ok: false, error: "<urlopen error unreachable>" },
    } });
    expect(report.inactive).toEqual(["tokenline", "cursor", "deepseek", "kimi"]);
    expect(report.channels.map((c) => c.name)).toEqual(["codex"]);
  });
});

describe("dedupeByEndpoint", () => {
  const ep = (id: string, extra: Record<string, unknown> = {}) => ({
    id, name: id, host: "box.local", port: 22, username: "deng", ...extra,
  });

  it("queries the same host/port/username only once and prefers the connection with an open pane", () => {
    expect(dedupeByEndpoint([
      ep("a"),
      ep("b", { host: "OTHER.local", port: 2222 }),
      ep("c", { sessionId: "ssh-c" }),
      ep("d", { username: "other" }),
    ]).map((s) => s.id)).toEqual(["c", "b", "d"]);
    expect(dedupeByEndpoint([ep("a", { sessionId: "ssh-a" }), ep("b", { sessionId: "ssh-b" })])
      .map((s) => s.id)).toEqual(["a"]);
  });
});

describe("dedupeByMachine", () => {
  const reportWith = (channels: Record<string, unknown>, machine?: string) =>
    parseQuotaReport({ meta: { proxy: "set", ...(machine ? { machine } : {}) }, channels });
  const input = (server: string, fetchedAt: number, machine: string | undefined, channels: Record<string, unknown>) =>
    ({ server, name: server, fetchedAt, state: "ok" as const, report: reportWith(channels, machine) });

  it("keeps only the newest report per machine and keeps the first server name", () => {
    const kept = dedupeByMachine([
      input("s1", 100, "m-aaaa", { cursor: { ok: true, total_pct: 10 } }),
      input("s2", 300, "m-aaaa", { cursor: { ok: true, total_pct: 40 } }),
      input("s3", 200, "m-bbbb", { cursor: { ok: true, total_pct: 20 } }),
    ]);
    expect(kept.map((item) => [item.server, item.name, item.fetchedAt])).toEqual([
      ["s1", "s1", 300],
      ["s3", "s3", 200],
    ]);
    expect(kept[0].report?.channels[0].windows[0].leftPct).toBe(60);
  });

  it("leaves reports without a machine id alone", () => {
    const kept = dedupeByMachine([
      input("s1", 100, undefined, { cursor: { ok: true, total_pct: 10 } }),
      input("s2", 200, undefined, { cursor: { ok: true, total_pct: 20 } }),
    ]);
    expect(kept.map((item) => item.server)).toEqual(["s1", "s2"]);
  });
});

describe("aggregateQuota", () => {
  const reportWith = (channels: Record<string, unknown>) => parseQuotaReport({ meta: { proxy: "set" }, channels });
  const input = (server: string, fetchedAt: number, channels: Record<string, unknown>) =>
    ({ server, name: server, fetchedAt, state: "ok" as const, report: reportWith(channels) });

  it("merges the same account across servers and keeps the newest data", () => {
    const { channels, failures } = aggregateQuota([
      input("s1", 100, { kimi: { ok: true, account: "key-aaaaaaaaaaaa", five_hour_pct: 10 } }),
      input("s2", 200, { kimi: { ok: true, account: "key-aaaaaaaaaaaa", five_hour_pct: 40 } }),
    ]);
    expect(channels).toHaveLength(1);
    expect(channels[0].servers).toEqual(["s1", "s2"]);
    expect(channels[0].windows[0].leftPct).toBe(60);
    expect(failures).toEqual([]);
  });

  it("splits different accounts into separate cards and keeps the first channel order", () => {
    const { channels } = aggregateQuota([
      input("s1", 100, {
        claude: { ok: true, account: "key-111111111111", five_hour_pct: 10 },
        kimi: { ok: true, account: "key-222222222222", five_hour_pct: 20 },
      }),
      input("s2", 200, {
        claude: { ok: true, account: "key-333333333333", five_hour_pct: 30 },
      }),
    ]);
    expect(channels.map((c) => [c.name, c.account, c.servers])).toEqual([
      ["claude", "key-111111111111", ["s1"]],
      ["claude", "key-333333333333", ["s2"]],
      ["kimi", "key-222222222222", ["s1"]],
    ]);
  });

  it("keeps cards of the same channel name adjacent in first-appearance order", () => {
    const { channels } = aggregateQuota([
      input("s1", 100, {
        "opencode-go": { ok: true, account: "key-aaaa1111aaaa", five_hour_pct: 10 },
        agy: { ok: true, pools: [] },
      }),
      input("s2", 200, {
        agy: { ok: true, pools: [] },
        "opencode-go": { ok: true, account: "key-bbbb2222bbbb", five_hour_pct: 20 },
      }),
    ]);
    expect(channels.map((c) => [c.name, c.account ?? c.servers[0]])).toEqual([
      ["opencode-go", "key-aaaa1111aaaa"],
      ["opencode-go", "key-bbbb2222bbbb"],
      ["agy", "s1"],
      ["agy", "s2"],
    ]);
  });

  it("does not merge channels without an account", () => {
    const { channels } = aggregateQuota([
      input("s1", 100, { cursor: { ok: true, five_hour_pct: 10 } }),
      input("s2", 200, { cursor: { ok: true, five_hour_pct: 20 } }),
    ]);
    expect(channels.map((c) => c.servers)).toEqual([["s1"], ["s2"]]);
  });

  it("collects channel failures plus whole-server noPython and error failures", () => {
    const { channels, failures } = aggregateQuota([
      input("s1", 100, { kimi: { ok: false, code: "network", error: "unreachable" }, deepseek: { ok: true } }),
      { server: "s2", name: "box2", fetchedAt: 50, state: "noPython" },
      { server: "s3", name: "box3", fetchedAt: 60, state: "error", message: "超时" },
    ]);
    expect(channels.map((c) => c.name)).toEqual(["deepseek"]);
    expect(failures).toEqual([
      { serverId: "s1", server: "s1", channel: "kimi", message: "unreachable", proxy: "set" },
      { serverId: "s2", server: "box2", channel: "", message: "没有 python3，无法运行额度脚本" },
      { serverId: "s3", server: "box3", channel: "", message: "超时" },
    ]);
  });
});

describe("unreachable servers and kimi windows", () => {
  it("keeps unreachable servers out of failures and returns their names separately", () => {
    const result = aggregateQuota([
      { server: "s1", name: "box1", fetchedAt: 10, state: "unreachable", message: "需要先手动连接一次并保存口令" },
      { server: "s2", name: "box2", fetchedAt: 20, state: "unreachable", message: "连接超时" },
      { server: "s3", name: "box3", fetchedAt: 30, state: "ok", report: parseQuotaReport({ channels: { claude: { ok: true, five_hour_pct: 10 } } }) },
    ]);
    expect(result.unreachable).toEqual(["box1", "box2"]);
    expect(result.failures).toEqual([]);
    expect(result.channels.map((c) => c.name)).toEqual(["claude"]);
  });

  it("parses kimi usages fields with month_code as a secondary window", () => {
    const kimi = parseChannel("kimi", {
      ok: true, month_pct: 84.7, month_reset: "2027-01-01 00:00",
      month_code_pct: 64.2, month_code_reset: "2027-01-01 00:00",
      five_hour_pct: 0, five_hour_reset: "2026-12-19 18:25",
    });
    expect(kimi.windows.map((w) => [w.id, w.label, w.leftPct, w.primary])).toEqual([
      ["month", "每月", 15.3, true],
      ["month_code", "每月 · Code", 35.8, false],
      ["five_hour", "5 小时", 100, true],
    ]);
    expect(kimi.leftPct).toBe(15.3);
  });
});

describe("quotaStale", () => {
  it("refreshes only after five minutes", () => {
    expect(quotaStale(undefined, 0)).toBe(true);
    expect(quotaStale(1000, 1000 + QUOTA_REFRESH_MS - 1)).toBe(false);
    expect(quotaStale(1000, 1000 + QUOTA_REFRESH_MS)).toBe(true);
  });
});
