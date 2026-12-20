import { useEffect, useRef, useState } from "react";
import { SESSION_REFRESH_MS } from "./agentSessions";
import {
  BoardError,
  buildProjectParentMap,
  get,
  isIdentifier,
  listProjects,
  type BoardProject,
  type BoardSource,
} from "./taskLookup";
import { isTeamLead, type LeadPanelSelf } from "./teamLead";
import type { TeamMember } from "./teamMembers";

export const LEAD_FOCUS_WINDOW_MS = 24 * 60 * 60 * 1000;
export const LEAD_FOCUS_GROUP_LIMIT = 5;
export const LEAD_FOCUS_ACTIVITIES_LIMIT = 100;
export const LEAD_FOCUS_COLLAPSED_KEY = "dssh.lead-focus.collapsed.v1";
export const LEAD_FOCUS_COLLAPSED_EVENT = "dssh-lead-focus-collapsed-changed";

export function loadLeadFocusCollapsed(): boolean {
  try {
    return localStorage.getItem(LEAD_FOCUS_COLLAPSED_KEY) === "true";
  } catch {
    return false;
  }
}

export function saveLeadFocusCollapsed(collapsed: boolean): void {
  try {
    localStorage.setItem(LEAD_FOCUS_COLLAPSED_KEY, collapsed ? "true" : "false");
    window.dispatchEvent(new Event(LEAD_FOCUS_COLLAPSED_EVENT));
  } catch {
    /* Read-only storage still toggles in-memory state. */
  }
}

export function useLeadFocusCollapsed(): [boolean, (next: boolean) => void] {
  const [collapsed, setCollapsedState] = useState(loadLeadFocusCollapsed);
  useEffect(() => {
    const sync = () => setCollapsedState(loadLeadFocusCollapsed());
    window.addEventListener(LEAD_FOCUS_COLLAPSED_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(LEAD_FOCUS_COLLAPSED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  const setCollapsed = (next: boolean) => {
    setCollapsedState(next);
    saveLeadFocusCollapsed(next);
  };
  return [collapsed, setCollapsed];
}

export interface BoardActivity {
  created_at: string;
  actor: string;
  action: string;
  entity_type: string;
  entity_key: string;
  summary: string;
}

export interface TaskNeedsHuman {
  kind: string;
  question: string;
  asked_by: string;
  asked_at: string;
  answered_at: string;
}

export interface LeadFocusTask {
  project: string;
  code: string;
  title: string;
  status_key: string;
  updated_at: string;
  needs_human?: TaskNeedsHuman;
}

export interface LeadFocusItem {
  project: string;
  code: string;
  title: string;
  timestamp: number;
}

export type LeadFocusGroupKey = "recent" | "review" | "waitingYou";

export interface LeadFocusGroup {
  key: LeadFocusGroupKey;
  label: string;
  items: LeadFocusItem[];
  total: number;
  overflow: number;
}

export interface LeadFocusSnapshot {
  groups: LeadFocusGroup[];
}

export interface LeadFocusState {
  snapshot: LeadFocusSnapshot | null;
  error: boolean;
}

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));

/** Email local-part / actor identifier normalized for case-insensitive comparison. */
export function normalizeActor(value: string): string {
  return value.trim().toLowerCase().replace(/@.*$/, "").trim();
}

export type LeadMemberLike = Pick<TeamMember, "role" | "tmux" | "email" | "workdir" | "username">;

/** Local parts of all Lead members' mailboxes in the current team roster. */
export function leadActors(members: readonly LeadMemberLike[], self?: LeadPanelSelf): Set<string> {
  const out = new Set<string>();
  for (const member of members) {
    if (!isTeamLead(member, self)) continue;
    const local = normalizeActor(member.email ?? "");
    if (local) out.add(local);
  }
  return out;
}

/** Team project plus all descendant board projects derived from `buildProjectParentMap`. */
export function expandTeamProjects(rootProject: string, catalog: readonly BoardProject[]): string[] {
  if (!isIdentifier(rootProject)) return [];
  const parentBy = buildProjectParentMap([...catalog]);
  const childrenByParent = new Map<string, string[]>();
  for (const [child, parent] of Object.entries(parentBy)) {
    const list = childrenByParent.get(parent) ?? [];
    list.push(child);
    childrenByParent.set(parent, list);
  }
  const seen = new Set<string>([rootProject]);
  const queue = [rootProject];
  const descendants: string[] = [];
  while (queue.length) {
    const current = queue.shift()!;
    for (const child of childrenByParent.get(current) ?? []) {
      if (!isIdentifier(child) || seen.has(child)) continue;
      seen.add(child);
      descendants.push(child);
      queue.push(child);
    }
  }
  descendants.sort();
  return [rootProject, ...descendants];
}

export function parseActivities(raw: unknown): BoardActivity[] {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { activities?: unknown }).activities)) {
    throw new BoardError("format", "看板操作记录格式无效");
  }
  return (raw as { activities: unknown[] }).activities
    .filter((a): a is Record<string, unknown> => !!a && typeof a === "object")
    .map(a => ({
      created_at: str(a.created_at),
      actor: str(a.actor),
      action: str(a.action),
      entity_type: str(a.entity_type),
      entity_key: str(a.entity_key),
      summary: str(a.summary),
    }));
}

function parseNeedsHuman(raw: unknown): TaskNeedsHuman | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const kind = str(r.kind).trim();
  const question = str(r.question).trim();
  const asked_by = str(r.asked_by).trim();
  const asked_at = str(r.asked_at).trim();
  const answered_at = str(r.answered_at).trim();
  if (!kind && !question && !asked_by && !asked_at && !answered_at) return undefined;
  return { kind, question, asked_by, asked_at, answered_at };
}

export function parseLeadFocusTasks(project: string, raw: unknown): LeadFocusTask[] {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { tasks?: unknown }).tasks)) {
    throw new BoardError("format", "看板任务列表格式无效");
  }
  return (raw as { tasks: unknown[] }).tasks
    .filter((t): t is Record<string, unknown> => !!t && typeof t === "object" && typeof (t as { code?: unknown }).code === "string" && isIdentifier(String((t as { code: string }).code)))
    .map(t => {
      const needsHuman = parseNeedsHuman(t.needs_human);
      return {
        project,
        code: str(t.code),
        title: str(t.title),
        status_key: str(t.status_key),
        updated_at: str(t.updated_at),
        ...(needsHuman ? { needs_human: needsHuman } : {}),
      };
    });
}

const byLatest = (a: LeadFocusItem, b: LeadFocusItem) =>
  b.timestamp - a.timestamp || `${a.project}/${a.code}`.localeCompare(`${b.project}/${b.code}`);

function makeGroup(key: LeadFocusGroupKey, label: string, all: LeadFocusItem[], limit: number): LeadFocusGroup {
  const sorted = [...all].sort(byLatest);
  const items = sorted.slice(0, limit);
  return { key, label, items, total: sorted.length, overflow: Math.max(0, sorted.length - items.length) };
}

export function computeLeadFocus(input: {
  tasks: readonly LeadFocusTask[];
  activitiesByProject: Readonly<Record<string, readonly BoardActivity[]>>;
  leadActorSet: ReadonlySet<string>;
  nowMs?: number;
  limit?: number;
  windowMs?: number;
}): LeadFocusSnapshot {
  const {
    tasks,
    activitiesByProject,
    leadActorSet,
    nowMs = Date.now(),
    limit = LEAD_FOCUS_GROUP_LIMIT,
    windowMs = LEAD_FOCUS_WINDOW_MS,
  } = input;

  const taskMap = new Map<string, LeadFocusTask>();
  for (const task of tasks) {
    taskMap.set(`${task.project}/${task.code}`, task);
  }

  // 跨组去重优先级：等你 > 等 Lead > 最近在推。
  const claimed = new Set<string>();

  // 1. 等你：needs_human 存在且未回答（无 answered_at）、asked_by 为本团队 Lead 的卡。
  const waitingYouItems: LeadFocusItem[] = [];
  for (const task of tasks) {
    const nh = task.needs_human;
    if (!nh || nh.answered_at.trim() || !leadActorSet.has(normalizeActor(nh.asked_by))) continue;
    const key = `${task.project}/${task.code}`;
    if (claimed.has(key)) continue;
    claimed.add(key);
    const askedTs = Date.parse(nh.asked_at);
    const updatedTs = Date.parse(task.updated_at);
    const ts = !Number.isNaN(askedTs) ? askedTs : (!Number.isNaN(updatedTs) ? updatedTs : 0);
    waitingYouItems.push({ project: task.project, code: task.code, title: task.title, timestamp: ts });
  }

  // 2. 等 Lead：status_key 为 review 的卡（排除已在「等你」的卡）。
  const reviewItems: LeadFocusItem[] = [];
  for (const task of tasks) {
    if (task.status_key !== "review") continue;
    const key = `${task.project}/${task.code}`;
    if (claimed.has(key)) continue;
    claimed.add(key);
    const ts = Date.parse(task.updated_at);
    reviewItems.push({ project: task.project, code: task.code, title: task.title, timestamp: Number.isNaN(ts) ? 0 : ts });
  }

  // 3. 最近在推：近 24 小时内 actor 为本团队 Lead 的 task 类操作涉及的未完成卡（排除前两组已收录的卡），按最近操作倒序。
  const recentMap = new Map<string, LeadFocusItem>();
  for (const [project, activities] of Object.entries(activitiesByProject)) {
    for (const act of activities) {
      if (act.entity_type !== "task" || !act.entity_key) continue;
      if (!leadActorSet.has(normalizeActor(act.actor))) continue;
      const at = Date.parse(act.created_at);
      if (Number.isNaN(at) || nowMs - at > windowMs) continue;
      const key = `${project}/${act.entity_key}`;
      if (claimed.has(key)) continue;
      const task = taskMap.get(key);
      if (!task || task.status_key === "done") continue;
      const existing = recentMap.get(key);
      if (!existing || at > existing.timestamp) {
        recentMap.set(key, { project: task.project, code: task.code, title: task.title, timestamp: at });
      }
    }
  }

  return {
    groups: [
      makeGroup("recent", "最近在推", [...recentMap.values()], limit),
      makeGroup("review", "等 Lead", reviewItems, limit),
      makeGroup("waitingYou", "等你", waitingYouItems, limit),
    ],
  };
}

export async function fetchLeadFocus(
  source: BoardSource,
  rootProject: string,
  members: readonly LeadMemberLike[],
  self?: LeadPanelSelf,
  nowMs = Date.now(),
): Promise<LeadFocusSnapshot> {
  if (!isIdentifier(rootProject)) {
    return { groups: [makeGroup("recent", "最近在推", [], LEAD_FOCUS_GROUP_LIMIT), makeGroup("review", "等 Lead", [], LEAD_FOCUS_GROUP_LIMIT), makeGroup("waitingYou", "等你", [], LEAD_FOCUS_GROUP_LIMIT)] };
  }
  const catalog = await listProjects(source);
  const projects = expandTeamProjects(rootProject, catalog);
  const leadActorSet = leadActors(members, self);

  const [taskResults, activityResults] = await Promise.all([
    Promise.allSettled(projects.map(p => get<unknown>(source, `/api/v1/projects/${p}/tasks`, false).then(raw => raw === null ? null : parseLeadFocusTasks(p, raw)))),
    Promise.allSettled(projects.map(p => get<unknown>(source, `/api/v1/projects/${p}/activities?limit=${LEAD_FOCUS_ACTIVITIES_LIMIT}`, false).then(raw => raw === null ? null : parseActivities(raw)))),
  ]);

  const tasks: LeadFocusTask[] = [];
  let taskFulfilled = 0;
  let firstError: unknown;
  for (const result of taskResults) {
    if (result.status === "fulfilled") {
      taskFulfilled++;
      if (result.value) tasks.push(...result.value);
    } else if (firstError === undefined) {
      firstError = result.reason;
    }
  }

  const activitiesByProject: Record<string, BoardActivity[]> = {};
  let activityFulfilled = 0;
  for (let i = 0; i < projects.length; i++) {
    const result = activityResults[i];
    if (result.status === "fulfilled") {
      activityFulfilled++;
      if (result.value) activitiesByProject[projects[i]] = result.value;
    } else if (firstError === undefined) {
      firstError = result.reason;
    }
  }

  if (projects.length > 0 && (taskFulfilled === 0 || activityFulfilled === 0)) {
    throw firstError instanceof Error ? firstError : new BoardError("unreachable", "看板暂不可用");
  }

  return computeLeadFocus({ tasks, activitiesByProject, leadActorSet, nowMs });
}

export function useLeadFocus(
  source: BoardSource | undefined,
  rootProject: string,
  members: readonly LeadMemberLike[],
  self?: LeadPanelSelf,
  interval = SESSION_REFRESH_MS,
): LeadFocusState {
  const [state, setState] = useState<LeadFocusState>({ snapshot: null, error: false });
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const membersRef = useRef(members);
  membersRef.current = members;
  const selfRef = useRef(self);
  selfRef.current = self;

  const sourceKey = source?.key ?? "";
  const leadKey = [...leadActors(members, self)].sort().join(",");

  useEffect(() => {
    setState({ snapshot: null, error: false });
    if (!sourceKey || !rootProject) return;
    let alive = true;
    const refresh = async () => {
      const current = sourceRef.current;
      if (!current || document.hidden) return;
      try {
        const snapshot = await fetchLeadFocus(current, rootProject, membersRef.current, selfRef.current);
        if (alive) setState({ snapshot, error: false });
      } catch {
        if (alive) setState({ snapshot: null, error: true });
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), interval);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [sourceKey, rootProject, leadKey, interval]);

  return state;
}
