import { useEffect } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../src/App";

vi.mock("../src/lib/teamService", () => ({
  useTeamService: () => ({
    url: "",
    projects: [] as string[],
    status: { state: "online" as const, token_configured: false },
    snapshots: {},
  }),
}));
vi.mock("../src/lib/useOfficeMail", () => ({ useOfficeMail: () => undefined }));
vi.mock("../src/lib/useTeamOffice", () => ({
  useTeamOffice: () => ({
    version: 1,
    themeId: "tokyo-night",
    animationEnabled: false,
    mailAvailability: "unavailable",
    projects: [],
  }),
}));
vi.mock("../src/lib/officeWindowSync", () => ({
  useOfficePresence: () => false,
  useMainWindowVisibility: () => true,
  useOfficePublisher: () => {},
  openOfficeWindow: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {}, close: vi.fn() }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../src/store", () => ({
  loadServers: async () => [
    {
      id: "server-1",
      name: "监控主机",
      host: "example.com",
      port: 22,
      username: "root",
      authMethod: "password",
    },
  ],
  loadSettings: () => ({
    themeId: "tokyo-night",
    fontSize: 14,
    fontFamily: "monospace",
  }),
  saveSettings: vi.fn(),
  upsertServer: vi.fn(),
  deleteServer: vi.fn(),
}));
vi.mock("../src/components/TerminalView", () => ({
  default: ({
    session,
    onBackendReady,
  }: {
    session: { id: string };
    onBackendReady: (id: string, backend: string) => void;
  }) => {
    useEffect(() => {
      onBackendReady(session.id, `ssh-${session.id}`);
    }, [session.id, onBackendReady]);
    return <div className="terminal-view" data-testid={`terminal-${session.id}`} />;
  },
}));

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
});

it("portals MonitorBar details into monitor-dock-<tab>-<side> and follows tab switches", async () => {
  const view = render(<App />);
  await act(async () => {});

  // Open two tabs
  const serverItem = screen.getByText("监控主机");
  fireEvent.doubleClick(serverItem);
  fireEvent.doubleClick(serverItem);
  await act(async () => {});
  const tabs = view.container.querySelectorAll(".tab");
  expect(tabs).toHaveLength(2);

  // Open monitor side view -> portals active tab's monitor details into monitor-dock-<tab2>-right
  fireEvent.click(view.container.querySelector('.icon-rail-right [data-panel-icon="monitor"]')!);
  const firstDockId = view.container.querySelector(".monitor-dock")?.id;
  expect(firstDockId).toMatch(/^monitor-dock-.+-right$/);
  await waitFor(() => {
    const dock = document.getElementById(firstDockId!);
    expect(dock?.querySelector('[aria-label="服务器监控详情"]')).toBeTruthy();
  });

  // Switch to the first tab -> monitor dock id updates to tab1 and MonitorBar portals into it
  fireEvent.click(tabs[0]);
  await act(async () => {});
  const secondDockId = view.container.querySelector(".monitor-dock")?.id;
  expect(secondDockId).toMatch(/^monitor-dock-.+-right$/);
  expect(secondDockId).not.toBe(firstDockId);
  await waitFor(() => {
    const dock = document.getElementById(secondDockId!);
    expect(dock?.querySelector('[aria-label="服务器监控详情"]')).toBeTruthy();
  });
  view.unmount();
});
