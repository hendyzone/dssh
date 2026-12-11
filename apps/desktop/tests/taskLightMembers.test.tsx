import { render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { fakeInvoke } from "./fixtures/taskboard";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

import TaskCard from "../src/components/TaskCard";
import TeamDynamics from "../src/components/TeamDynamics";
import { emptyProfile } from "../src/lib/collaboration";
import { boardSource, clearBoardCache, defaultLookupSettings, loadCard, loadTaskLightMembers, parseTaskLightMembers } from "../src/lib/taskLookup";

const source = boardSource({ ...defaultLookupSettings(), boardUrl: "http://board.test:8091" })!;

beforeEach(() => {
  localStorage.clear();
  clearBoardCache();
  mocks.invoke.mockReset();
});

it("filters only kind === light members and tolerates missing fields", () => {
  const parsed = parseTaskLightMembers({
    members: [
      { name: "scout", kind: "light", role: "调研", tool: "claude", model: "sonnet", state: "running", runs: 3, run_seconds: 42 },
      { name: "reviewer", kind: "light", role: "复核", tool: "codex", model: "", state: "closed", runs: 1 },
      { name: "worker-main", kind: "heavy", role: "主执行", state: "running", runs: 5 },
      { name: "", kind: "light" },
      null,
    ],
  });
  expect(parsed).toEqual([
    { name: "scout", kind: "light", role: "调研", tool: "claude", model: "sonnet", state: "running", runs: 3, run_seconds: 42 },
    { name: "reviewer", kind: "light", role: "复核", tool: "codex", model: "", state: "closed", runs: 1, run_seconds: 0 },
  ]);
  expect(parseTaskLightMembers(null)).toEqual([]);
  expect(parseTaskLightMembers({})).toEqual([]);
});

it("loadTaskLightMembers returns [] silently on 404, unreachable board, or invalid identifiers", async () => {
  const calls: string[] = [];
  mocks.invoke.mockImplementation(async (_cmd, args: { path?: string }) => {
    calls.push(String(args.path));
    if (args.path?.includes("/T404/")) return { status: 404, body: "{}" };
    throw new Error("network down");
  });

  expect(await loadTaskLightMembers(source, "bad project", "T1")).toEqual([]);
  expect(calls).toHaveLength(0);

  expect(await loadTaskLightMembers(source, "alpha", "T404")).toEqual([]);
  expect(await loadTaskLightMembers(source, "alpha", "T500")).toEqual([]);
  expect(calls).toEqual([
    "/api/v1/projects/alpha/tasks/T404/members",
    "/api/v1/projects/alpha/tasks/T500/members",
  ]);
});

it("renders read-only light members on TaskCard and omits the section when empty or unreachable", async () => {
  const base = fakeInvoke({});
  mocks.invoke.mockImplementation(async (command: string, args: Record<string, unknown> = {}) => {
    if (command === "taskboard_get" && args.path === "/api/v1/projects/smart-table/tasks/T1090/members") {
      return {
        status: 200,
        body: JSON.stringify({
          members: [
            { name: "checker", kind: "light", role: "验收", tool: "agy", model: "hydrogen", state: "waiting", runs: 2 },
            { name: "main", kind: "heavy", role: "执行", state: "running", runs: 9 },
          ],
        }),
      };
    }
    return base(command, args);
  });

  const withLight = await loadCard(source, "smart-table", "T1090");
  const { rerender } = render(<TaskCard card={withLight} source={source} />);
  const section = screen.getByLabelText("轻成员");
  expect(within(section).getByText("checker")).toBeTruthy();
  expect(within(section).getByText("验收")).toBeTruthy();
  expect(within(section).getByText("agy/hydrogen")).toBeTruthy();
  expect(within(section).getByText("waiting")).toBeTruthy();
  expect(within(section).getByText("2 轮")).toBeTruthy();
  expect(within(section).queryByText("main")).toBeNull();
  expect(within(section).queryAllByRole("button")).toHaveLength(0);

  // Without light members (404 on /members), TaskCard still renders without placeholder.
  const withoutLight = await loadCard(source, "smart-table", "T1091");
  rerender(<TaskCard card={withoutLight} source={source} />);
  expect(screen.queryByLabelText("轻成员")).toBeNull();
  expect(screen.getByRole("article", { name: "任务 T1091" })).toBeTruthy();
});

it("fetches and renders read-only light members in TeamDynamics for doing tasks, staying silent when unavailable", async () => {
  const member = {
    project: "alpha", email: "worker@example.invalid", role: "Worker",
    host: "host.example.invalid", port: 22, username: "dev", workdir: "/repo",
    tmux: { id: "$1", created: 1, name: "worker" }, currentTask: "",
  };
  const server = { id: "host", name: "Example", host: member.host, port: 22, username: "dev", authMethod: "password" as const };
  const live = {
    snapshot: { sessions: [], now: 100, ttlSeconds: 180, alertAfterSeconds: 600, collectedAt: 100 },
    tasks: [{ project: "alpha", code: "T12", title: "轻成员展示", status_key: "doing", assignee: "worker", updated_at: "" }],
    taskProjects: ["alpha"],
    briefs: {}, statusNames: {}, offline: false, error: "",
  };
  const serviceLive = { [member.email]: { key: member.email, match: "exact" as const, state: "running" as const, detail: "", branch: "task/T12" } };

  mocks.invoke.mockImplementation(async (command: string, args: Record<string, unknown> = {}) => {
    if (command === "taskboard_get" && args.path === "/api/v1/projects/alpha/tasks/T12/members") {
      return {
        status: 200,
        body: JSON.stringify({
          members: [
            { name: "helper-1", kind: "light", role: "测试", tool: "pi", model: "ds4.1", state: "running", runs: 4 },
            { name: "helper-2", kind: "light", role: "复查", tool: "codex", model: "", state: "closed", runs: 1 },
            { name: "heavy-1", kind: "heavy", role: "主干", state: "running", runs: 8 },
          ],
        }),
      };
    }
    throw new Error("unexpected");
  });

  const { rerender } = render(
    <TeamDynamics
      sessionId=""
      profile={{ ...emptyProfile(), project: "alpha" }}
      navigation={{ server, servers: [server], onOpen: vi.fn() }}
      members={[member]}
      onUpdated={vi.fn()}
      board={source}
      live={live}
      serviceLive={serviceLive}
    />,
  );

  const lightSection = await screen.findByLabelText("轻成员");
  expect(within(lightSection).getByText("helper-1")).toBeTruthy();
  expect(within(lightSection).getByText("测试")).toBeTruthy();
  expect(within(lightSection).getByText("pi/ds4.1")).toBeTruthy();
  expect(within(lightSection).getByText("running")).toBeTruthy();
  expect(within(lightSection).getByText("4 轮")).toBeTruthy();
  expect(within(lightSection).getByText("helper-2")).toBeTruthy();
  expect(within(lightSection).getByText("closed")).toBeTruthy();
  expect(within(lightSection).getByText("1 轮")).toBeTruthy();
  expect(within(lightSection).queryByText("heavy-1")).toBeNull();
  expect(within(lightSection).queryAllByRole("button")).toHaveLength(0);

  // Unreachable board on another task: stays silent without breaking the team panel.
  clearBoardCache();
  mocks.invoke.mockRejectedValue(new Error("board unreachable"));
  rerender(
    <TeamDynamics
      sessionId=""
      profile={{ ...emptyProfile(), project: "alpha" }}
      navigation={{ server, servers: [server], onOpen: vi.fn() }}
      members={[member]}
      onUpdated={vi.fn()}
      board={source}
      live={{ ...live, tasks: [{ project: "alpha", code: "T13", title: "不可达", status_key: "doing", assignee: "worker", updated_at: "" }] }}
      serviceLive={serviceLive}
    />,
  );

  await waitFor(() => expect(screen.queryByLabelText("轻成员")).toBeNull());
  expect(screen.getByText("T13")).toBeTruthy();
});
