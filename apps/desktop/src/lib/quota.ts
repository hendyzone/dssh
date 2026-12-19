/**
 * Model quota parsing for the 额度 panel.
 *
 * Input is the JSON printed by `tools/model-quota/model-quota.py --json` (bundled with dssh and
 * streamed to the server): `{meta, channels:{name:{ok,…}}}`.
 * Channels report differently: most give *used* percentages (`five_hour_pct`,
 * `week_used_pct`, `7d_used_pct`, `total_pct`…), agy gives *left* percentages in a
 * `pools` array. Everything here is converted to "剩余%" so the panel reads one way.
 */

import { sameSshEndpoint, type SshEndpoint } from "./tmuxTabs";

export type QuotaLevel = "ok" | "warn" | "danger" | "unknown" | "fail";

export interface QuotaWindow {
  id: string;
  label: string;
  /** Remaining percentage 0–100, or null when the server did not report one. */
  leftPct: number | null;
  reset?: string;
  /** Main windows (5 小时 / 每周 / 本周期) get a bar; the rest are shown compactly. */
  primary: boolean;
  /** Pool this window draws from (agy: `pools[].pool`); absent for single-pool channels. */
  pool?: string;
}

/** One independent quota pool of a multi-pool channel (agy: Gemini vs Claude/GPT). */
export interface QuotaPool {
  /** Grouping key (`pools[].pool`, falling back to `pool_id`). */
  id: string;
  /** Short display name, e.g. `Gemini`, `Claude/GPT`. */
  label: string;
  /** Lowest remaining percentage over the pool's primary windows. */
  leftPct: number | null;
  level: QuotaLevel;
}

export interface QuotaChannel {
  name: string;
  ok: boolean;
  plan?: string;
  /** FAIL reason, already scrubbed of accounts and tokens. */
  error?: string;
  /** Machine-readable FAIL code from the script (`no_credentials`, `token_expired`, …). */
  code?: string;
  windows: QuotaWindow[];
  /** Balance-style figures for channels without a percentage (deepseek, tokenline…). */
  summary: string[];
  notes: string[];
  /** Raw account identifier used for same-account matching; display via maskAccount. */
  account?: string;
  /** Lowest remaining percentage over the primary windows (all pools). */
  leftPct: number | null;
  /**
   * Card level. For a multi-pool channel this is only `danger` when every pool is exhausted;
   * one exhausted pool next to a usable one is `warn` (rows still colour themselves).
   */
  level: QuotaLevel;
  /** Set only when the channel has two or more independent pools; the status shows each. */
  pools?: QuotaPool[];
}

export interface QuotaReport {
  host: string;
  at: string;
  proxy: string;
  /** `set` / `none` when the script reports whether the tokenline relay address is configured. */
  tokenlineBase?: string;
  /** Hashed machine identity (`m-…`) shared by repeated connections to the same machine. */
  machine?: string;
  channels: QuotaChannel[];
  /** Channels hidden because they are not configured or lack valid credentials. */
  inactive: string[];
}

export const QUOTA_REFRESH_MS = 5 * 60 * 1000;
export const DANGER_LEFT = 10;
export const WARN_LEFT = 25;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) =>
  typeof value === "string" ? value : typeof value === "number" && Number.isFinite(value) ? String(value) : undefined;

function percent(value: unknown): number | null {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number)) return null;
  return Math.min(100, Math.max(0, number));
}

/** Convert a reported percentage to 剩余%, clamped to 0–100; null when missing. */
export function toLeftPct(value: unknown, kind: "used" | "left"): number | null {
  const pct = percent(value);
  if (pct === null) return null;
  return Math.round((kind === "used" ? 100 - pct : pct) * 10) / 10;
}

/** ≤10% 剩余标红，≤25% 标黄。 */
export function quotaLevel(leftPct: number | null): QuotaLevel {
  if (leftPct === null) return "unknown";
  if (leftPct <= DANGER_LEFT) return "danger";
  if (leftPct <= WARN_LEFT) return "warn";
  return "ok";
}

/** Keep the first character of the local part and the domain: `a…@example.com`. */
export function maskAccount(account: string): string {
  const value = account.trim();
  const at = value.lastIndexOf("@");
  if (at > 0) return `${value[0]}…${value.slice(at)}`;
  if (value.length <= 4) return "…";
  return `${value.slice(0, 2)}…`;
}

/** Remove things that must not reach the screen from a FAIL reason. */
export function scrubReason(reason: string): string {
  return reason
    .replace(/[\w.+-]*…?@[\w-]+(?:\.[\w-]+)+/g, (match) => maskAccount(match))
    .replace(/(sk-|eyJ|Bearer\s+)[A-Za-z0-9._-]{8,}/g, "$1***")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "***")
    .replace(/\/(?:home|Users)\/[^/\s]+/g, "~")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .slice(0, 200);
}

const PRIMARY = new Set(["five_hour", "seven_day", "week", "5h", "7d", "primary", "total", "month"]);
const NAMED: Record<string, string> = {
  five_hour: "5 小时",
  seven_day: "每周",
  week: "每周",
  month: "每月",
  month_code: "每月 · Code",
  primary: "主窗口",
  total: "本周期",
  auto: "Auto",
  api: "API",
  seven_day_opus: "每周 · Opus",
  seven_day_sonnet: "每周 · Sonnet",
};

function spanLabel(amount: number, unit: string): string {
  if (unit === "m") return amount % 60 === 0 ? spanLabel(amount / 60, "h") : `${amount} 分钟`;
  if (unit === "h") return amount % 24 === 0 ? spanLabel(amount / 24, "d") : `${amount} 小时`;
  return amount === 7 ? "每周" : `${amount} 天`;
}

/** Human label for a `<prefix>_pct` / `<prefix>_used_pct` field prefix. */
export function windowLabel(prefix: string): { label: string; primary: boolean } {
  if (NAMED[prefix]) return { label: NAMED[prefix], primary: PRIMARY.has(prefix) };
  const span = /^(?:win_)?(\d+)([mhd])$/.exec(prefix);
  if (span) return { label: spanLabel(Number(span[1]), span[2]), primary: true };
  const weekly = /^weekly_(.+)$/.exec(prefix);
  if (weekly) return { label: `每周 · ${weekly[1]}`, primary: false };
  const extra = /^extra\[(.+)\]$/.exec(prefix);
  if (extra) return { label: extra[1], primary: false };
  return { label: prefix, primary: false };
}

const AGY_POOLS: Record<string, string> = { gemini: "Gemini", claude_gpt: "Claude/GPT" };
const AGY_LIMITS: Record<string, string> = { "5h": "5 小时", week: "每周" };

function agyWindows(pools: unknown): QuotaWindow[] {
  if (!Array.isArray(pools)) return [];
  return pools.filter(isObject).map((pool, index) => {
    const poolId = text(pool.pool_id) ?? text(pool.pool) ?? `pool${index}`;
    const limit = text(pool.limit) ?? "";
    return {
      id: `${poolId}:${limit || index}`,
      label: [poolLabel(pool, poolId), AGY_LIMITS[limit] ?? limit].filter(Boolean).join(" · "),
      leftPct: toLeftPct(pool.left_pct, "left"),
      reset: text(pool.reset),
      primary: true,
      pool: text(pool.pool) ?? text(pool.pool_id),
    };
  });
}

function poolLabel(pool: Record<string, unknown>, poolId: string): string {
  return AGY_POOLS[poolId] ?? text(pool.pool) ?? poolId;
}

/** Lowest remaining percentage over the primary windows that report one. */
function lowestLeft(windows: QuotaWindow[]): number | null {
  const known = windows.filter((w) => w.primary && w.leftPct !== null).map((w) => w.leftPct as number);
  return known.length ? Math.min(...known) : null;
}

/**
 * Group agy windows by `pools[].pool`. Returns undefined unless there are at least two pools,
 * so a single-pool channel keeps the plain 「剩 X%」 behaviour.
 */
function agyPools(raw: unknown[], windows: QuotaWindow[]): QuotaPool[] | undefined {
  const labels = new Map<string, string>();
  raw.filter(isObject).forEach((pool, index) => {
    const id = text(pool.pool) ?? text(pool.pool_id);
    if (id && !labels.has(id)) labels.set(id, poolLabel(pool, text(pool.pool_id) ?? text(pool.pool) ?? `pool${index}`));
  });
  if (labels.size < 2) return undefined;
  return [...labels].map(([id, label]) => {
    const leftPct = lowestLeft(windows.filter((w) => w.pool === id));
    return { id, label, leftPct, level: quotaLevel(leftPct) };
  });
}

/**
 * Card level of a multi-pool channel: red only when every pool with data is exhausted; one
 * exhausted pool beside a usable one is a warning, since work can still go to the other pool.
 */
export function poolsLevel(pools: QuotaPool[]): QuotaLevel {
  const known = pools.filter((p) => p.leftPct !== null);
  if (!known.length) return "unknown";
  if (known.every((p) => p.level === "danger")) return "danger";
  if (known.some((p) => p.level === "danger" || p.level === "warn")) return "warn";
  return "ok";
}

/** Card status text: 「剩 X%」 for one pool, 「Gemini 80% · Claude/GPT 0%」 for several. */
export function channelStatus(channel: QuotaChannel): string {
  if (!channel.ok) return "FAIL";
  if (channel.pools) {
    return channel.pools.map((p) => `${p.label} ${p.leftPct === null ? "未知" : `${p.leftPct}%`}`).join(" · ");
  }
  return channel.leftPct === null ? "OK" : `剩 ${channel.leftPct}%`;
}

function usedWindows(raw: Record<string, unknown>): QuotaWindow[] {
  const windows: QuotaWindow[] = [];
  for (const [key, value] of Object.entries(raw)) {
    const match = /^(.+?)(_used)?_pct$/.exec(key);
    if (!match || key.startsWith("lowest_") || key.endsWith("left_pct")) continue;
    const prefix = match[1];
    const { label, primary } = windowLabel(prefix);
    windows.push({
      id: prefix,
      label,
      leftPct: toLeftPct(value, "used"),
      reset: text(raw[`${prefix}_reset`]) ?? (prefix === "total" ? text(raw.cycle_end) : undefined),
      primary,
    });
  }
  return windows;
}

const money = (value: unknown) => {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number.toLocaleString("en-US", { maximumFractionDigits: 2 }) : text(value);
};

function balanceSummary(raw: Record<string, unknown>): string[] {
  const summary: string[] = [];
  if (raw.balance !== undefined) summary.push(`余额 ${text(raw.balance)}`);
  if (raw.balance_usd !== undefined) summary.push(`余额 $${money(raw.balance_usd)}`);
  if (raw.key_remaining_usd !== undefined) summary.push(`Key 剩余 $${money(raw.key_remaining_usd)}`);
  else if (raw.key_used_usd !== undefined) summary.push(`Key 已用 $${money(raw.key_used_usd)}`);
  if (raw.credits !== undefined && raw.credits !== null) summary.push(`credits ${money(raw.credits)}`);
  const included = text(raw["included_used/limit"]);
  if (included) summary.push(`已用 ${included}`);
  return summary;
}

/** Normalize one channel object from the quota script. Never throws. */
export function parseChannel(name: string, raw: unknown): QuotaChannel {
  const base = { name, windows: [] as QuotaWindow[], summary: [] as string[], notes: [] as string[], leftPct: null };
  if (!isObject(raw)) return { ...base, ok: false, error: "返回格式无效", level: "fail" };
  if (raw.ok !== true) {
    const reason = text(raw.error);
    const code = text(raw.code);
    return {
      ...base,
      ok: false,
      error: reason ? scrubReason(reason) : "未给出原因",
      ...(code && /^[a-z0-9_]{1,40}$/.test(code) ? { code } : {}),
      level: "fail",
    };
  }
  const windows = Array.isArray(raw.pools) ? agyWindows(raw.pools) : usedWindows(raw);
  let pools = Array.isArray(raw.pools) ? agyPools(raw.pools, windows) : undefined;
  const notes: string[] = [];
  if (raw.STALE === true) notes.push("数据已过重置点，仅供参考");
  if (raw.source !== undefined) notes.push(`来源：${text(raw.source)}（实时接口未取到）`);
  if (raw.extra_usage === "on") notes.push("超额用量已开");
  if (raw.on_demand === "on") notes.push("按需付费已开");
  if (raw.account_error !== undefined) notes.push("账户余额未取到");
  let leftPct = lowestLeft(windows);
  let level = pools ? poolsLevel(pools) : quotaLevel(leftPct);
  if (raw.limit_reached === true) {
    // A channel-wide hard limit overrides the per-pool view.
    notes.unshift("已触顶");
    leftPct = 0;
    level = "danger";
    pools = undefined;
  }
  if (raw.available === false) {
    notes.unshift("账户不可用");
    level = "danger";
  }
  const account = text(raw.account)?.trim();
  return {
    ...base,
    ok: true,
    plan: text(raw.plan),
    windows,
    summary: balanceSummary(raw),
    notes,
    account: account || undefined,
    leftPct,
    level,
    ...(pools ? { pools } : {}),
  };
}

/** Infer a failure code for output that predates the `code` field. */
export function failureCode(channel: QuotaChannel): string {
  if (channel.code) return channel.code;
  const error = channel.error ?? "";
  if (/本机无凭据|未登录/.test(error)) return "no_credentials";
  if (/缺字段|未配置: /.test(error)) return "missing_field";
  if (/tokenline_base/.test(error)) return "not_configured";
  if (/过期/.test(error)) return "token_expired";
  if (/未装/.test(error)) return "not_installed";
  if (/timed out|超时/.test(error)) return "timeout";
  const http = /HTTP (\d{3})/.exec(error);
  if (http) return `http_${http[1]}`;
  if (/unreachable|urlopen error|Connection/.test(error)) return "network";
  return "error";
}

/** Failure codes that mean "this machine does not use this channel", hidden from the panel. */
const INACTIVE_CODES = new Set(["no_credentials", "missing_field", "not_configured", "http_401", "not_installed", "token_expired"]);

/** Parse the full quota script JSON. Throws a user-facing message when the shape is wrong. */
export function parseQuotaReport(input: string | unknown): QuotaReport {
  let value = input;
  if (typeof input === "string") {
    try {
      value = JSON.parse(input);
    } catch {
      throw new Error("额度脚本输出不是 JSON");
    }
  }
  if (!isObject(value) || !isObject(value.channels)) throw new Error("额度脚本输出缺少 channels");
  const meta = isObject(value.meta) ? value.meta : {};
  const channels: QuotaChannel[] = [];
  const inactive: string[] = [];
  for (const [name, raw] of Object.entries(value.channels)) {
    const channel = parseChannel(name, raw);
    if (!channel.ok && INACTIVE_CODES.has(failureCode(channel))) {
      inactive.push(name);
      continue;
    }
    channels.push(channel);
  }
  const machine = text(meta.machine);
  return {
    host: text(meta.host) ?? "",
    at: text(meta.at) ?? "",
    proxy: text(meta.proxy) ?? "",
    tokenlineBase: text(meta.tokenline_base),
    ...(machine ? { machine } : {}),
    channels,
    inactive,
  };
}

export interface ServerQuota {
  /** Unique key of the server (its id). */
  server: string;
  /** Display name; defaults to `server`. */
  name?: string;
  fetchedAt: number;
  state: "ok" | "noPython" | "error" | "unreachable";
  report?: QuotaReport;
  /** Whole-server failure message when state is `error` or `unreachable`. */
  message?: string;
}

export interface AggregateChannel extends QuotaChannel {
  /** Display names of the servers this card's data comes from. */
  servers: string[];
}

export interface QuotaFailure {
  serverId: string;
  server: string;
  /** Empty for a whole-server failure (noPython / error). */
  channel: string;
  message: string;
  proxy?: string;
}

export interface AggregateQuota {
  channels: AggregateChannel[];
  failures: QuotaFailure[];
  /** Display names of servers that could not be reached; not part of `failures`. */
  unreachable: string[];
}

export interface EndpointServer extends SshEndpoint {
  id: string;
  name?: string;
  sessionId?: string;
}

/**
 * Keep one connection per SSH endpoint (host, port, username). A connection with an open pane
 * (sessionId) wins; otherwise the first one in server order is kept. Output keeps first-seen order.
 */
export function dedupeByEndpoint<T extends EndpointServer>(servers: T[]): T[] {
  const groups: { first: T; chosen: T }[] = [];
  for (const server of servers) {
    const group = groups.find((g) => sameSshEndpoint(g.first, server));
    if (!group) {
      groups.push({ first: server, chosen: server });
    } else if (!group.chosen.sessionId && server.sessionId) {
      group.chosen = server;
    }
  }
  return groups.map((g) => g.chosen);
}

/**
 * Drop reports from the same physical machine (same `meta.machine`) except the newest one.
 * The kept entry keeps the display name of the first server in server order. Reports without a
 * machine id are left alone.
 */
export function dedupeByMachine(reports: ServerQuota[]): ServerQuota[] {
  const kept: ServerQuota[] = [];
  const byMachine = new Map<string, number>();
  for (const item of reports) {
    const machine = item.state === "ok" ? item.report?.machine : undefined;
    if (!machine) {
      kept.push(item);
      continue;
    }
    const index = byMachine.get(machine);
    if (index === undefined) {
      byMachine.set(machine, kept.length);
      kept.push(item);
      continue;
    }
    const current = kept[index];
    if (item.fetchedAt > current.fetchedAt) {
      kept[index] = { ...item, server: current.server, name: current.name };
    }
  }
  return kept;
}

/**
 * Merge all servers into one view: OK channels are grouped by (name, account), keeping the
 * newest data; channels without an account stay one card per server. FAIL channels and whole
 * server failures are collected separately.
 */
export function aggregateQuota(reports: ServerQuota[]): AggregateQuota {
  const channels: AggregateChannel[] = [];
  const failures: QuotaFailure[] = [];
  const unreachable: string[] = [];
  const groups = new Map<string, { index: number; fetchedAt: number }>();
  let unkeyed = 0;
  for (const item of reports) {
    const label = item.name ?? item.server;
    if (item.state === "unreachable") {
      unreachable.push(label);
      continue;
    }
    if (item.state === "noPython") {
      failures.push({ serverId: item.server, server: label, channel: "", message: "没有 python3，无法运行额度脚本" });
      continue;
    }
    if (item.state === "error") {
      failures.push({
        serverId: item.server,
        server: label,
        channel: "",
        message: item.message ?? "额度脚本执行失败",
      });
      continue;
    }
    const report = item.report;
    if (!report) continue;
    for (const channel of report.channels) {
      if (!channel.ok) {
        failures.push({
          serverId: item.server,
          server: label,
          channel: channel.name,
          message: channel.error ?? "未给出原因",
          proxy: report.proxy,
        });
        continue;
      }
      const key = channel.account
        ? `${channel.name}\u0000${channel.account}`
        : `${channel.name}\u0000#${item.server}\u0000${unkeyed++}`;
      const group = groups.get(key);
      if (!group) {
        groups.set(key, { index: channels.length, fetchedAt: item.fetchedAt });
        channels.push({ ...channel, servers: [label] });
        continue;
      }
      const current = channels[group.index];
      if (!current.servers.includes(label)) current.servers.push(label);
      if (item.fetchedAt >= group.fetchedAt) {
        channels[group.index] = { ...channel, servers: current.servers };
        group.fetchedAt = item.fetchedAt;
      }
    }
  }
  const nameOrder = new Map<string, number>();
  channels.forEach((channel, index) => {
    if (!nameOrder.has(channel.name)) nameOrder.set(channel.name, index);
  });
  channels.sort((a, b) => nameOrder.get(a.name)! - nameOrder.get(b.name)!);
  return { channels, failures, unreachable };
}

/** Whether a cached result is old enough to fetch again. */
export function quotaStale(fetchedAt: number | undefined, now: number, interval = QUOTA_REFRESH_MS): boolean {
  return fetchedAt === undefined || now - fetchedAt >= interval;
}
