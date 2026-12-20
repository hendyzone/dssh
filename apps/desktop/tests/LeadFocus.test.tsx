import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import LeadFocus from "../src/components/LeadFocus";
import {
  computeLeadFocus,
  expandTeamProjects,
  fetchLeadFocus,
  leadActors,
  LEAD_FOCUS_COLLAPSED_KEY,
  LEAD_FOCUS_WINDOW_MS,
  type BoardActivity,
  type LeadFocusTask,
  type LeadMemberLike,
} from "../src/lib/leadFocus";
import { boardSource, clearBoardCache, defaultLookupSettings } from "../src/lib/taskLookup";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const source = boardSource({ ...defaultLookupSettings(), boardUrl: "https://board.example.invalid" })!;

const makeMember = (over: Partial<LeadMemberLike> = {}): LeadMemberLike => ({
  role: "Worker",
  email: "worker-1@example.invalid",
  workdir: "/srv/example",
  username: "dev",
  tmux: { id: "$1", created: 1, name: "team-w1" },
  ...over,
});

const leadPrimary = makeMember({
  role: "Lead",
  email: "team-lead-a@example.invalid",
  tmux: { id: "$10", created: 10, name: "team-lead-a" },
});
const leadSecondary = makeMember({
  role: "协管",
  email: "team-b-lead@example.invalid",
  tmux: { id: "$11", created: 11, name: "team-b-lead" },
});
const workerMember = makeMember({
  role: "开发",
  email: "team-w1@example.invalid",
  tmux: { id: "$12", created: 12, name: "team-w1" },
});
const deskMember = makeMember({
  role: "前台",
  email: "team-desk@example.invalid",
  tmux: { id: "$13", created: 13, name: "team-desk" },
});

const members: LeadMemberLike[] = [leadPrimary, leadSecondary, workerMember, deskMember];

beforeEach(() => {
  localStorage.clear();
  clearBoardCache();
  vi.mocked(invoke).mockReset();
});

afterEach(() => {
  cleanup();
});

describe("leadFocus pure rules", () => {
  const nowMs = Date.parse("2026-12-20T12:00:00Z");
  const isoOffset = (deltaMs: number) => new Date(nowMs - deltaMs).toISOString();

  it("extracts local parts of all Lead members via isTeamLead and ignores workers and desk", () => {
    const actors = leadActors(members);
    expect([...actors].sort()).toEqual(["team-b-lead", "team-lead-a"]);
  });

  it("expands direct and nested child projects via buildProjectParentMap", () => {
    const catalog = [
      { slug: "team-root", name: "Root" },
      { slug: "sub-a", name: "Sub A", parent: "team-root" },
      { slug: "sub-b", name: "Sub B", parent: "team-root" },
      { slug: "grand-a", name: "Grand A", parent: "sub-a" },
      { slug: "other", name: "Other" },
    ];
    expect(expandTeamProjects("team-root", catalog)).toEqual(["team-root", "grand-a", "sub-a", "sub-b"]);
  });

  it("filters recent (24h boundary, excludes done and non-Lead actors), review, and unanswered Lead asks", () => {
    const tasks: LeadFocusTask[] = [
      { project: "team-root", code: "T1", title: "刚推的卡", status_key: "doing", updated_at: isoOffset(10_000) },
      { project: "sub-a", code: "S1", title: "子项目刚推且正好24h内", status_key: "todo", updated_at: isoOffset(20_000) },
      { project: "team-root", code: "T2", title: "超过24小时的卡", status_key: "doing", updated_at: isoOffset(LEAD_FOCUS_WINDOW_MS + 1000) },
      { project: "team-root", code: "T3", title: "已完成卡", status_key: "done", updated_at: isoOffset(5_000) },
      { project: "team-root", code: "T4", title: "非Lead动的卡", status_key: "doing", updated_at: isoOffset(5_000) },
      { project: "sub-a", code: "S2", title: "待验收子项目卡", status_key: "review", updated_at: isoOffset(30_000) },
      {
        project: "team-root",
        code: "T5",
        title: "Lead挂的待回答ask",
        status_key: "doing",
        updated_at: isoOffset(40_000),
        needs_human: { kind: "decision", question: "选A还是B", asked_by: "team-b-lead", asked_at: isoOffset(15_000), answered_at: "" },
      },
      {
        project: "team-root",
        code: "T6",
        title: "已回答的ask",
        status_key: "doing",
        updated_at: isoOffset(40_000),
        needs_human: { kind: "decision", question: "已拍板", asked_by: "team-lead-a", asked_at: isoOffset(25_000), answered_at: isoOffset(10_000) },
      },
      {
        project: "team-root",
        code: "T7",
        title: "Worker挂的ask",
        status_key: "doing",
        updated_at: isoOffset(40_000),
        needs_human: { kind: "decision", question: "不是Lead问的", asked_by: "team-w1", asked_at: isoOffset(10_000), answered_at: "" },
      },
    ];
    const activitiesByProject: Record<string, BoardActivity[]> = {
      "team-root": [
        { created_at: isoOffset(60_000), actor: "team-lead-a", action: "task.updated", entity_type: "task", entity_key: "T1", summary: "" },
        { created_at: isoOffset(10_000), actor: "team-b-lead", action: "task.checkpoint", entity_type: "task", entity_key: "T1", summary: "" },
        { created_at: isoOffset(LEAD_FOCUS_WINDOW_MS + 1000), actor: "team-lead-a", action: "task.moved", entity_type: "task", entity_key: "T2", summary: "" },
        { created_at: isoOffset(5_000), actor: "team-lead-a", action: "task.moved", entity_type: "task", entity_key: "T3", summary: "" },
        { created_at: isoOffset(5_000), actor: "team-w1", action: "task.updated", entity_type: "task", entity_key: "T4", summary: "" },
        { created_at: isoOffset(5_000), actor: "team-lead-a", action: "project.updated", entity_type: "project", entity_key: "team-root", summary: "" },
      ],
      "sub-a": [
        { created_at: isoOffset(LEAD_FOCUS_WINDOW_MS), actor: "team-lead-a", action: "task.created", entity_type: "task", entity_key: "S1", summary: "" },
      ],
    };

    const snap = computeLeadFocus({
      tasks,
      activitiesByProject,
      leadActorSet: leadActors(members),
      nowMs,
    });

    const recent = snap.groups.find(g => g.key === "recent")!;
    const review = snap.groups.find(g => g.key === "review")!;
    const waitingYou = snap.groups.find(g => g.key === "waitingYou")!;

    expect(recent.items.map(i => `${i.project}/${i.code}`)).toEqual(["team-root/T1", "sub-a/S1"]);
    expect(recent.items[0].timestamp).toBe(nowMs - 10_000);
    expect(review.items.map(i => `${i.project}/${i.code}`)).toEqual(["sub-a/S2"]);
    expect(waitingYou.items.map(i => `${i.project}/${i.code}`)).toEqual(["team-root/T5"]);
  });

  it("caps each group at 5 items and reports overflow count", () => {
    const tasks: LeadFocusTask[] = Array.from({ length: 7 }, (_, i) => ({
      project: "team-root",
      code: `R${i + 1}`,
      title: `待验收任务 ${i + 1}`,
      status_key: "review",
      updated_at: isoOffset((7 - i) * 60_000),
    }));
    const snap = computeLeadFocus({
      tasks,
      activitiesByProject: {},
      leadActorSet: leadActors(members),
      nowMs,
    });
    const review = snap.groups.find(g => g.key === "review")!;
    expect(review.items).toHaveLength(5);
    expect(review.total).toBe(7);
    expect(review.overflow).toBe(2);
    expect(review.items.map(i => i.code)).toEqual(["R7", "R6", "R5", "R4", "R3"]);
  });

  it("deduplicates tasks across groups with priority waitingYou > review > recent before applying limits", () => {
    const tasks: LeadFocusTask[] = [
      {
        project: "team-root",
        code: "T-ALL",
        title: "同时满足三组条件",
        status_key: "review",
        updated_at: isoOffset(5_000),
        needs_human: { kind: "decision", question: "拍板", asked_by: "team-lead-a", asked_at: isoOffset(5_000), answered_at: "" },
      },
      {
        project: "team-root",
        code: "T-REV-REC",
        title: "同时满足等Lead与最近在推",
        status_key: "review",
        updated_at: isoOffset(10_000),
      },
      ...Array.from({ length: 5 }, (_, i) => ({
        project: "team-root",
        code: `T-ONLY-${i + 1}`,
        title: `仅最近在推 ${i + 1}`,
        status_key: "doing",
        updated_at: isoOffset((i + 2) * 10_000),
      })),
    ];
    const activitiesByProject: Record<string, BoardActivity[]> = {
      "team-root": tasks.map((t, i) => ({
        created_at: isoOffset((i + 1) * 1000),
        actor: "team-lead-a",
        action: "task.updated",
        entity_type: "task",
        entity_key: t.code,
        summary: "",
      })),
    };

    const snap = computeLeadFocus({
      tasks,
      activitiesByProject,
      leadActorSet: leadActors(members),
      nowMs,
    });

    const waitingYou = snap.groups.find(g => g.key === "waitingYou")!;
    const review = snap.groups.find(g => g.key === "review")!;
    const recent = snap.groups.find(g => g.key === "recent")!;

    expect(waitingYou.items.map(i => i.code)).toEqual(["T-ALL"]);
    expect(review.items.map(i => i.code)).toEqual(["T-REV-REC"]);
    expect(recent.items.map(i => i.code)).toEqual(["T-ONLY-1", "T-ONLY-2", "T-ONLY-3", "T-ONLY-4", "T-ONLY-5"]);
    expect(recent.total).toBe(5);
    expect(recent.overflow).toBe(0);
  });
});

describe("LeadFocus component & transport", () => {
  function mockBoard(routes: Record<string, { status: number; body: unknown } | Error>) {
    vi.mocked(invoke).mockImplementation(async (_cmd, args) => {
      const path = (args as { path?: string })?.path ?? "";
      const hit = routes[path];
      if (hit instanceof Error) throw hit;
      if (!hit) return { status: 404, body: "{}" };
      return { status: hit.status, body: JSON.stringify(hit.body) };
    });
  }

  it("renders three groups across root and child projects, shows overflow, and opens task detail on click", async () => {
    const nowIso = new Date().toISOString();
    const recentTasks = Array.from({ length: 6 }, (_, i) => ({
      code: `T${i + 1}`,
      title: `主项目任务 ${i + 1}`,
      status_key: "doing",
      updated_at: nowIso,
    }));
    mockBoard({
      "/api/v1/projects": {
        status: 200,
        body: {
          projects: [
            { slug: "team-root", name: "Team Root" },
            { slug: "sub-a", name: "Sub A", parent: "team-root" },
          ],
        },
      },
      "/api/v1/projects/team-root/tasks": {
        status: 200,
        body: {
          tasks: [
            ...recentTasks,
            {
              code: "T9",
              title: "等拍板的问题",
              status_key: "doing",
              updated_at: nowIso,
              needs_human: { kind: "decision", question: "是否发布", asked_by: "team-lead-a", asked_at: nowIso, answered_at: "" },
            },
          ],
        },
      },
      "/api/v1/projects/team-root/activities?limit=100": {
        status: 200,
        body: {
          activities: recentTasks.map((t, i) => ({
            created_at: new Date(Date.now() - (6 - i) * 1000).toISOString(),
            actor: "team-lead-a",
            action: "task.updated",
            entity_type: "task",
            entity_key: t.code,
            summary: "",
          })),
        },
      },
      "/api/v1/projects/sub-a/tasks": {
        status: 200,
        body: {
          tasks: [
            { code: "S1", title: "子项目待验收", status_key: "review", updated_at: nowIso },
            { code: "S2", title: "非Lead操作的子项目卡", status_key: "doing", updated_at: nowIso },
          ],
        },
      },
      "/api/v1/projects/sub-a/activities?limit=100": {
        status: 200,
        body: {
          activities: [
            { created_at: nowIso, actor: "team-w1", action: "task.updated", entity_type: "task", entity_key: "S2", summary: "" },
          ],
        },
      },
    });

    const onOpenTaskDetail = vi.fn();
    render(<LeadFocus source={source} project="team-root" members={members} onOpenTaskDetail={onOpenTaskDetail} />);

    const region = await screen.findByRole("region", { name: "Lead 关注" });
    expect(region).toBeTruthy();
    expect(screen.getByText("最近在推")).toBeTruthy();
    expect(screen.getByText("另有 1 项")).toBeTruthy();
    expect(screen.getByText("等 Lead")).toBeTruthy();
    expect(screen.getByText("等你")).toBeTruthy();

    // Non-Lead actor activity in sub-a must not appear
    expect(screen.queryByText("sub-a/S2")).toBeNull();
    // Child project review card appears and opens task detail on click
    const childBtn = screen.getByRole("button", { name: /sub-a\/S1\s*子项目待验收/ });
    fireEvent.click(childBtn);
    expect(onOpenTaskDetail).toHaveBeenCalledWith("sub-a", "S1");

    const askBtn = screen.getByRole("button", { name: /team-root\/T9\s*等拍板的问题/ });
    fireEvent.click(askBtn);
    expect(onOpenTaskDetail).toHaveBeenCalledWith("team-root", "T9");
  });

  it("hides the entire section when all three groups are empty", async () => {
    mockBoard({
      "/api/v1/projects": { status: 200, body: { projects: [{ slug: "team-root", name: "Team Root" }] } },
      "/api/v1/projects/team-root/tasks": { status: 200, body: { tasks: [{ code: "T1", title: "普通进行中", status_key: "doing", updated_at: new Date().toISOString() }] } },
      "/api/v1/projects/team-root/activities?limit=100": { status: 200, body: { activities: [] } },
    });

    const { container } = render(<LeadFocus source={source} project="team-root" members={members} onOpenTaskDetail={vi.fn()} />);
    await waitFor(() => expect(vi.mocked(invoke)).toHaveBeenCalledWith("taskboard_get", expect.objectContaining({ path: "/api/v1/projects/team-root/activities?limit=100" })));
    expect(container.querySelector(".lead-focus")).toBeNull();
  });

  it("shows 「看板暂不可用」 when board requests fail", async () => {
    mockBoard({
      "/api/v1/projects": new Error("connection refused"),
    });

    render(<LeadFocus source={source} project="team-root" members={members} onOpenTaskDetail={vi.fn()} />);
    await screen.findByText("看板暂不可用");
    expect(screen.getByRole("region", { name: "Lead 关注" })).toBeTruthy();
  });

  it("fetches child project tasks and activities via fetchLeadFocus", async () => {
    const nowIso = new Date().toISOString();
    mockBoard({
      "/api/v1/projects": {
        status: 200,
        body: {
          projects: [
            { slug: "team-root", name: "Root" },
            { slug: "sub-x", name: "Sub X", parent: "team-root" },
          ],
        },
      },
      "/api/v1/projects/team-root/tasks": { status: 200, body: { tasks: [] } },
      "/api/v1/projects/team-root/activities?limit=100": { status: 200, body: { activities: [] } },
      "/api/v1/projects/sub-x/tasks": {
        status: 200,
        body: { tasks: [{ code: "X1", title: "子项目卡片", status_key: "doing", updated_at: nowIso }] },
      },
      "/api/v1/projects/sub-x/activities?limit=100": {
        status: 200,
        body: {
          activities: [{ created_at: nowIso, actor: "team-lead-a", action: "task.updated", entity_type: "task", entity_key: "X1", summary: "" }],
        },
      },
    });

    const snap = await fetchLeadFocus(source, "team-root", members);
    expect(snap.groups.find(g => g.key === "recent")?.items.map(i => `${i.project}/${i.code}`)).toEqual(["sub-x/X1"]);
  });

  it("expands by default, toggles collapse with aria-expanded and total count, and persists across remount", async () => {
    const nowIso = new Date().toISOString();
    const recentTasks = Array.from({ length: 6 }, (_, i) => ({
      code: `T${i + 1}`,
      title: `任务 ${i + 1}`,
      status_key: "doing",
      updated_at: nowIso,
    }));
    mockBoard({
      "/api/v1/projects": { status: 200, body: { projects: [{ slug: "team-root", name: "Team Root" }] } },
      "/api/v1/projects/team-root/tasks": {
        status: 200,
        body: {
          tasks: [
            ...recentTasks,
            { code: "R1", title: "待验收卡", status_key: "review", updated_at: nowIso },
            {
              code: "A1",
              title: "等你卡",
              status_key: "doing",
              updated_at: nowIso,
              needs_human: { kind: "decision", question: "选哪个", asked_by: "team-lead-a", asked_at: nowIso, answered_at: "" },
            },
          ],
        },
      },
      "/api/v1/projects/team-root/activities?limit=100": {
        status: 200,
        body: {
          activities: recentTasks.map((t, i) => ({
            created_at: new Date(Date.now() - (6 - i) * 1000).toISOString(),
            actor: "team-lead-a",
            action: "task.updated",
            entity_type: "task",
            entity_key: t.code,
            summary: "",
          })),
        },
      },
    });

    const first = render(<LeadFocus source={source} project="team-root" members={members} onOpenTaskDetail={vi.fn()} />);
    const toggle = await screen.findByRole("button", { name: /Lead 关注/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("最近在推")).toBeTruthy();
    expect(screen.queryByText("8 项")).toBeNull();

    // Collapse
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("最近在推")).toBeNull();
    expect(screen.getByText("8 项")).toBeTruthy();
    expect(localStorage.getItem(LEAD_FOCUS_COLLAPSED_KEY)).toBe("true");

    // Remount preserves collapsed state
    first.unmount();
    render(<LeadFocus source={source} project="team-root" members={members} onOpenTaskDetail={vi.fn()} />);
    const remountedToggle = await screen.findByRole("button", { name: /Lead 关注/ });
    expect(remountedToggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("最近在推")).toBeNull();
    expect(screen.getByText("8 项")).toBeTruthy();

    // Expand again
    fireEvent.click(remountedToggle);
    expect(remountedToggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("最近在推")).toBeTruthy();
    expect(localStorage.getItem(LEAD_FOCUS_COLLAPSED_KEY)).toBe("false");
  });
});
