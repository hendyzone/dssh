import { desktopFeatures } from "./lib/platform";
import AdventurePanel from "./components/AdventurePanel";
import { useTeamService } from "./lib/teamService";
import { enabledPanelIds, isPluginEnabled } from "./lib/plugins";
import { AppDialog } from "./components/ui/app-dialog";
import { PositionedMenu, MenuItem } from "./components/ui/positioned-menu";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import TasksPanel, { useTasks } from "./components/TasksPanel";
import { useClaudeStatus, claudeTaskId, type ClaudeHost } from "./lib/claudeStatus";
import { useAiStatus, aiTaskId } from "./lib/aiStatus";
import { invoke } from "@tauri-apps/api/core";
import ChangesPanel from "./components/ChangesPanel";
import { focusTask, focusTmuxPane, taskLabels } from "./lib/taskStatus";
import { useTmuxProgramStatus } from "./lib/tmuxProgramStatus";
import IconRail from "./components/IconRail";
import {
  PANEL_DEFINITIONS,
  panelDefinition,
  panelsOnSide,
  placePanel,
  railPanels,
  settingsLayout,
  type PanelId,
  type PanelSide,
} from "./lib/sidePanelLayout";
import {
  closeSide,
  isPinnableView,
  loadSideViews,
  openSideView,
  pruneClosedPinnedViews,
  reconcileSideViews,
  resolvePinnedPane,
  saveSideViews,
  SIDE_VIEWS_EVENT,
  toggleSide,
  toggleSideView,
  type PinnedSideViews,
  type SideViewsState,
} from "./lib/sideViews";
import PanelPinButton from "./components/PanelPinButton";
import CollaborationPanel from "./components/CollaborationPanel";
import TeamPanel from "./components/TeamPanel";
import PagePanel from "./components/PagePanel";
import { pagePanelAddress } from "./lib/pagePanel";
import { sessionTeamProject } from "./lib/tmuxGroups";
import { useOfficeMail } from "./lib/useOfficeMail";
import { officeActiveProject, type OfficeMailDirectory } from "./lib/teamOffice";
import { useTeamOffice } from "./lib/useTeamOffice";
import { useOfficePublisher, openOfficeWindow, useMainWindowVisibility, useOfficePresence } from "./lib/officeWindowSync";
import QuotaPanel, { type QuotaServer } from "./components/QuotaPanel";
import { collaborationKey, useActiveCollaboration, useCollaboration } from "./lib/collaboration";
import { boardSource, inferProject, useLookupSettings, type TeamLookupScope } from "./lib/taskLookup";
import { connectedMemberTab, memberConnection, memberKey, type TeamMember } from "./lib/teamMembers";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWindowClose } from "./lib/useWindowClose";
import { useDrawerLayout } from "./lib/useDrawerLayout";
import { loadWorkspace, saveWorkspace } from "./lib/workspaceRestore";
import { confirmAction } from "./lib/confirm";
import { preventBrowserContextMenu } from "./lib/contextMenu";
import logoUrl from "./assets/logo.png";
import PanelDock from "./components/PanelDock";
import ForwardPanel from "./components/ForwardPanel";
import {
  IconClose,
  IconFolder,
  IconForward,
  IconSplitH,
  IconSplitV,
} from "./components/Icons";
import MonitorBar from "./components/MonitorBar";
import PaneMemberStatus from "./components/PaneMemberStatus";
import TerminalTaskLayer from "./components/TerminalTaskLayer";
import LinuxTitleBar, { linuxTitleBar } from "./components/LinuxTitleBar";
import { LOCAL_SHELL, isLocalShell } from "./lib/localShell";
import TmuxPanel from "./components/TmuxPanel";
import { findTmuxTab } from "./lib/tmuxTabs";
import type { TmuxSession } from "./lib/tmux";
import {
  ConnectionGroupEditor,
  ConnectionTabStrip,
} from "./components/ConnectionGroups";
import {
  insertConnection,
  moveConnection,
  type ConnectionGroup,
} from "./lib/connectionGroups";
import ServerImport from "./components/ServerImport";
import ServerForm from "./components/ServerForm";
import SettingsModal from "./components/SettingsModal";
import UpdatePrompt from "./components/UpdatePrompt";
import { useAppUpdate } from "./lib/useAppUpdate";
import SftpPanel from "./components/SftpPanel";
import Sidebar from "./components/Sidebar";
import {
  loadRecentConnections,
  sortByRecentConnections,
  rememberConnection,
} from "./lib/recentConnections";
import { useDetachedTabs, canDetach, hiddenTab, saveDetachedPreviews, loadDetachedPreviews, type TabDescriptor } from "./lib/detachedTabs";
import { finishTabDrag } from "./lib/tabDetachDrag";
import { ReopenedPreview } from "./components/DetachedTabWindow";
import TerminalView from "./components/TerminalView";
import WebPageView from "./components/WebPageView";
import FileBookmarks from "./components/FileBookmarks";
import { bookmarkId, loadBookmarks, removeBookmark, saveBookmarks, toggleBookmark, pageTarget,
  type FileBookmark } from "./lib/bookmarks";
import type { PageTarget, WebPage } from "./lib/webPages";
import { isComposingKey, isEditableTarget } from "./lib/keyboard";
import { matchShortcut, readShortcuts, shortcutLabel } from "./lib/shortcuts";
import { useDialogFocus } from "./lib/useDialogFocus";
import {
  deleteServer as deleteServerCmd,
  loadServers,
  loadSettings,
  saveSettings,
  upsertServer,
} from "./store";
import { applyTheme, getTheme, themeCategory } from "./themes";
import type { AppSettings, ServerEntry, SessionInfo, TabInfo } from "./types";

type ContextMenu = { tabId: string; x: number; y: number };

const EMPTY_SERVER: ServerEntry = {
  id: "",
  name: "",
  host: "",
  port: 0,
  username: "",
  authMethod: "password",
};

function ConnectionRequiredPanel({
  title,
  onOpenConnection,
  onClose,
}: {
  title: string;
  onOpenConnection: () => void;
  onClose: () => void;
}) {
  return (
    <aside className="workspace-panel panel-empty-state">
      <header data-panel-drag-handle tabIndex={0}>
        <strong>{title}</strong>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`关闭${title}`}
          onClick={onClose}
        >
          <IconClose />
        </Button>
      </header>
      <div className="panel-empty-body">
        <p>先打开一个连接</p>
        <Button variant="default" size="sm" onClick={onOpenConnection}>
          打开连接
        </Button>
      </div>
    </aside>
  );
}

export default function App() {
  const collaborationProfiles = useCollaboration();
  const [settings, setSettings] = useState<AppSettings>(loadSettings);
  const explicitTeamPlugin = settings.plugins?.team;
  const officeExists = useOfficePresence(explicitTeamPlugin !== false);
  const preTeamEnabled = isPluginEnabled(settings, "team", { hasActiveTeamRuntime: officeExists });
  const teamService = useTeamService(preTeamEnabled, typeof explicitTeamPlugin === "boolean" || preTeamEnabled);
  const teamPluginEnabled = isPluginEnabled(settings, "team", {
    hasActiveTeamRuntime: Boolean(teamService.url) || officeExists,
  });
  const quotaPluginEnabled = isPluginEnabled(settings, "quota");
  const availablePanels = useMemo(
    () => enabledPanelIds({ team: teamPluginEnabled, quota: quotaPluginEnabled }, settings.pagePanelUrl),
    [teamPluginEnabled, quotaPluginEnabled, settings.pagePanelUrl],
  );
  const updateSettings = (next: AppSettings) => {
    setSettings(next);
    saveSettings(next);
  };
  const newTabKey = readShortcuts(settings.shortcuts).newTab;
  const newTabShortcut = newTabKey && shortcutLabel("newTab", newTabKey);
  // Left and right rails share one layout: side, order and visibility per panel.
  const panelLayout = useMemo(() => settingsLayout(settings), [settings.panelLayout]);
  const [sideViews, setSideViews] = useState<SideViewsState>(() =>
    loadSideViews(panelLayout, availablePanels),
  );
  const shellRef = useRef<HTMLDivElement>(null);
  const drawers = useDrawerLayout(
    shellRef,
    sideViews.left !== null,
    sideViews.right !== null,
  );
  const hasDrawer = drawers.left || drawers.right;
  const applySideViews = useCallback(
    (updater: (prev: SideViewsState) => SideViewsState) => {
      setSideViews((prev) => {
        const next = updater(prev);
        if (next !== prev) saveSideViews(next);
        return next;
      });
    },
    [],
  );
  const closeDrawers = () =>
    applySideViews((prev) => {
      let next = prev;
      if (drawers.left) next = closeSide(next, "left");
      if (drawers.right) next = closeSide(next, "right");
      return next;
    });
  useEffect(() => {
    applySideViews((prev) => reconcileSideViews(prev, panelLayout, availablePanels));
  }, [panelLayout, availablePanels, applySideViews]);
  useEffect(() => {
    const sync = () => setSideViews(loadSideViews(panelLayout, availablePanels));
    window.addEventListener(SIDE_VIEWS_EVENT, sync);
    return () => window.removeEventListener(SIDE_VIEWS_EVENT, sync);
  }, [panelLayout, availablePanels]);
  const updateLayout = (next: typeof panelLayout) => {
    updateSettings({ ...settings, panelLayout: next });
    applySideViews((prev) => reconcileSideViews(prev, next, availablePanels));
  };
  const movePanelToSide = (id: PanelId, side: PanelSide) => {
    if (panelLayout[id].side !== side) updateLayout(placePanel(panelLayout, id, side, 9999));
  };
  const toggleView = (id: PanelId) =>
    applySideViews((prev) => toggleSideView(prev, panelLayout, id));
  const openView = (id: PanelId) =>
    applySideViews((prev) => openSideView(prev, panelLayout, id));
  const closeViewSide = (side: PanelSide) =>
    applySideViews((prev) => closeSide(prev, side));
  const isViewOpen = (id: PanelId) => sideViews.left === id || sideViews.right === id;
  const serviceTeamsEnabled = !!teamService.url && teamService.projects.length > 0;
  const appUpdate = useAppUpdate();
  useEffect(() => {
    document.addEventListener("contextmenu", preventBrowserContextMenu, true);
    return () =>
      document.removeEventListener(
        "contextmenu",
        preventBrowserContextMenu,
        true,
      );
  }, []);
  const [servers, setServers] = useState<ServerEntry[]>([]);
  const [recentIds, setRecentIds] = useState(loadRecentConnections);
  const [sidebarRevision, setSidebarRevision] = useState(0);
  const [workspaceTabs, setTabs] = useState<TabInfo[]>([]);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [connectionGroups, setConnectionGroups] = useState<ConnectionGroup[]>(
    [],
  );
  const [groupEditor, setGroupEditor] = useState<{
    groupId?: string;
    tabId?: string;
  } | null>(null);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const detached = useDetachedTabs();
  const tabs=useMemo(()=>workspaceTabs.filter(tab=>!hiddenTab(detached.entries,tab.id)),[workspaceTabs,detached.entries]);
  const dragCancelled = useRef(false);
  const [webPages, setWebPages] = useState<WebPage[]>([]);
  // Web previews are transient: never persist page contents or stale SSH handles.
  const displayTabs: TabInfo[] = [...tabs, ...webPages.map(page => ({
    id: page.id, customTitle: page.title, panes: [], activePane: 0,
  }))].filter(tab=>!hiddenTab(detached.entries,tab.id));
  const openPage = (target: PageTarget, sessionId: string) => {
    const existing = webPages.find(page => page.sessionId === sessionId &&
      JSON.stringify(page.target) === JSON.stringify(target));
    if (existing) { setActiveTabId(existing.id); return; }
    const id = crypto.randomUUID();
    const title = target.kind !== "url" ? target.path.split("/").pop()! : new URL(target.url).hostname;
    setWebPages(previous => [...previous, { id, title, target, sessionId, server: tabs.flatMap(t=>t.panes).find(p=>backendIds[p.id]===sessionId)?.server }]);
    setActiveTabId(id);
  };
  const closePage = (id: string) => {
    if(detached.entries.some(e=>e.descriptor.sourceId===id))return;
    setWebPages(previous => previous.filter(page => page.id !== id));
    if (activeTabId === id) setActiveTabId(webPages.filter(page => page.id !== id).at(-1)?.id ?? tabs.at(-1)?.id ?? null);
  };
  // 远程文件书签：只存本机 localStorage（服务器 id + 远端绝对路径），不同步。
  const [bookmarks, setBookmarks] = useState<FileBookmark[]>(() => loadBookmarks());
  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const [bookmarkError, setBookmarkError] = useState("");
  const [pageMenu, setPageMenu] = useState<{pageId: string; x: number; y: number} | null>(null);
  const [pendingBookmark, setPendingBookmark] = useState<{serverId: string; target: PageTarget} | null>(null);
  const updateBookmarks = (next: FileBookmark[]) => { setBookmarks(next); saveBookmarks(next); };
  /** 窗格 id → 后端 SSH session_id（连接建立后回填） */
  const [backendIds, setBackendIds] = useState<Record<string, string | null>>(
    {},
  );
  /** A preview tab's SSH backend → the server it belongs to (bookmarks are per server, not per backend). */
  const pageServerId = (page: WebPage) =>
    page.server?.id ?? tabs.flatMap(tab => tab.panes).find(pane => backendIds[pane.id] === page.sessionId)?.server.id;
  const pageBookmark = (page: WebPage) => {
    const target = page.target;
    if (target.kind === "url") return undefined;
    const serverId = pageServerId(page);
    return serverId ? bookmarks.find(bookmark => bookmark.serverId === serverId && bookmark.path === target.path) : undefined;
  };
  const togglePageBookmark = (page: WebPage) => {
    if (page.target.kind === "url") return;
    const serverId = pageServerId(page);
    if (!serverId) return;
    const server = servers.find(item => item.id === serverId);
    updateBookmarks(toggleBookmark(bookmarks, {
      serverId, serverName: server?.name ?? serverId, kind: page.target.kind,
      path: page.target.path, title: page.target.path.split("/").pop() || page.target.path,
    }));
  };
  /** 每个标签页打开的侧面板 */
  const taskStates = useTasks();
  const claudeHosts = new Map<string, ClaudeHost>();
  const tmuxHosts = new Map<string, ClaudeHost>();
  tabs.forEach(tab => tab.panes.forEach(pane => {
    const sessionId = backendIds[pane.id];
    if (sessionId && !tmuxHosts.has(pane.server.id)) tmuxHosts.set(pane.server.id, {serverId:pane.server.id, name:pane.server.name, sessionId});
    if (isLocalShell(pane.server)) return;
    if (sessionId && !claudeHosts.has(pane.server.id)) claudeHosts.set(pane.server.id, {serverId:pane.server.id, name:pane.server.name, sessionId});
  }));
  const quotaServers: QuotaServer[] = servers
    .filter(server => !isLocalShell(server))
    .map(server => {
      const host = claudeHosts.get(server.id);
      const endpoint = { id: server.id, name: server.name, kind: server.kind, host: server.host, port: server.port, username: server.username };
      return host ? { ...endpoint, sessionId: host.sessionId } : endpoint;
    });
  const aiSnapshots = useAiStatus([...claudeHosts.values()], tabs.flatMap(tab => tab.panes), backendIds);
  const tmuxProgramSnapshots = useTmuxProgramStatus([...tmuxHosts.values()]);
  const claudeSnapshots = useClaudeStatus([...claudeHosts.values()], Object.entries(aiSnapshots).flatMap(([serverId, snapshot]) =>
    snapshot.tasks.filter(task => task.provider === "claude" && task.tmux).map(task => ({ serverId, id: task.tmux!.id, created: task.tmux!.created }))));
  const [taskNavigationError, setTaskNavigationError] = useState<string | null>(null);
  const taskNavigation = useRef(0);
  const navigationContext = useRef({ tabs, activeTabId, tmuxHosts, backendIds });
  navigationContext.current = { tabs, activeTabId, tmuxHosts, backendIds };
  useEffect(() => () => { taskNavigation.current++; }, []);
  const lastTmuxFocusSnapshot = useRef<unknown>();
  const activeTaskTab = tabs.find(tab => tab.id === activeTabId);
  const activeTaskPane = activeTaskTab?.panes[activeTaskTab.activePane];
  useEffect(() => {
    // Changing tabs does not acknowledge a pane using an old server snapshot.
    lastTmuxFocusSnapshot.current = activeTaskPane && tmuxProgramSnapshots[activeTaskPane.server.id];
    focusTmuxPane(activeTaskPane?.id ?? "");
    window.dispatchEvent(new Event("dssh-tmux-ps-refresh"));
  }, [activeTaskPane?.id]);
  useEffect(() => {
    const pane = activeTaskPane;
    const snapshot = pane && tmuxProgramSnapshots[pane.server.id];
    if (!pane?.tmux || !snapshot?.supported || snapshot.error || document.hidden || !document.hasFocus() ||
      snapshot === lastTmuxFocusSnapshot.current) return;
    lastTmuxFocusSnapshot.current = snapshot;
    const remote = snapshot.panes.find(item => item.sessionId === pane.tmux!.id && item.sessionCreated === pane.tmux!.created && item.windowActive && item.paneActive);
    focusTmuxPane(pane.id, remote ? { serverId: pane.server.id, sessionId: remote.sessionId,
      sessionCreated: remote.sessionCreated, sessionName: remote.sessionName, paneId: remote.paneId } : undefined);
  }, [tmuxProgramSnapshots, activeTaskPane]);
  useEffect(() => {
    const tab = tabs.find(item => item.id === activeTabId);
    const pane = tab?.panes[tab.activePane];
    if (!pane?.tmux || document.hidden || !document.hasFocus()) return;
    if (tmuxProgramSnapshots[pane.server.id]?.supported && !tmuxProgramSnapshots[pane.server.id]?.error) return;
    const remote = pane.tmux;
    const ai = aiSnapshots[pane.server.id]?.tasks.find(task => task.active && task.tmux?.id === remote.id && task.tmux?.created === remote.created);
    if (ai) { focusTask(aiTaskId(pane.server.id, ai.id)); return; }
    const task = claudeSnapshots[pane.server.id]?.tasks.find(item => item.tmux?.id === pane.tmux?.id);
    if (task) focusTask(claudeTaskId(pane.server.id, task.id));
  }, [claudeSnapshots, aiSnapshots, tmuxProgramSnapshots, activeTabId, tabs]);
  const selectTask = (id: string) => {
    const navigation = ++taskNavigation.current;
    setTaskNavigationError(null);
    const native = taskStates.find(task => task.id === id && task.protocolScope === "tmux-pane");
    if (native?.tmux) {
      const target = native.tmux;
      const host = tmuxHosts.get(target.serverId);
      const server = target.serverId === LOCAL_SHELL.id ? (desktopFeatures ? LOCAL_SHELL : undefined) : servers.find(item => item.id === target.serverId);
      if (!host || !server) { setTaskNavigationError("tmux 会话当前不可用，请连接对应终端后重试。"); return; }
      const remote = { id: target.sessionId, created: target.sessionCreated, name: target.sessionName };
      const originalView = findTmuxTab(tabs, server, remote, activeTabId);
      void invoke("tmux_action", { sessionId: host.sessionId, request: {
        action: "select-pane", session: { id: remote.id, created: remote.created }, target: target.paneId,
      } }).then(() => {
        const latest = navigationContext.current;
        if (navigation !== taskNavigation.current) return;
        if (latest.tmuxHosts.get(host.serverId)?.sessionId !== host.sessionId ||
          (originalView && !latest.tabs.some(tab => tab.panes.some(pane => pane.id === originalView.tab.panes[originalView.paneIndex].id)))) {
          setTaskNavigationError("来源连接或目标终端已变化，请重试。"); return;
        }
        const existing = findTmuxTab(latest.tabs, server, remote, latest.activeTabId);
        if (existing) {
          setActiveTabId(existing.tab.id); focusPane(existing.tab.id, existing.paneIndex);
          setConnectionGroups(groups => groups.map(group => group.id === existing.tab.groupId ? { ...group, collapsed: false } : group));
          if (latest.backendIds[existing.tab.panes[existing.paneIndex].id]) focusTask(id);
        } else connect(server, undefined, remote);
        window.dispatchEvent(new Event("dssh-tmux-ps-refresh"));
      }).catch(error => { if (navigation === taskNavigation.current) setTaskNavigationError(`无法打开 tmux 窗格：${String(error)}`); });
      return;
    }
    if (id.startsWith("tmux-ps:")) { setTaskNavigationError("该 tmux 状态已失效，请刷新后重试。"); return; }
    if (id.startsWith("ai:")) {
      for (const host of claudeHosts.values()) {
        const task = aiSnapshots[host.serverId]?.tasks.find(item => aiTaskId(host.serverId, item.id) === id);
        if (!task) continue;
        const server = servers.find(item => item.id === host.serverId);
        if (!server) return;
        if (task.tmux) {
          // Verify the incarnation and pane membership before changing remote focus.
          const remote = task.tmux;
          const originalView = findTmuxTab(tabs, server, remote, activeTabId);
          void invoke("tmux_action", { sessionId: host.sessionId, request: {
            action: "select-pane", session: { id: remote.id, created: remote.created }, target: remote.pane,
          } }).then(() => {
            const latest = navigationContext.current;
            if (navigation !== taskNavigation.current) return;
            if (latest.tmuxHosts.get(host.serverId)?.sessionId !== host.sessionId ||
              (originalView && !latest.tabs.some(tab => tab.panes.some(pane => pane.id === originalView.tab.panes[originalView.paneIndex].id)))) {
              setTaskNavigationError("来源连接或目标终端已变化，请重试。"); return;
            }
            const existing = findTmuxTab(latest.tabs, server, remote, latest.activeTabId);
            if (existing) {
              setActiveTabId(existing.tab.id); focusPane(existing.tab.id, existing.paneIndex);
              setConnectionGroups(groups => groups.map(group => group.id === existing.tab.groupId ? { ...group, collapsed: false } : group));
              if (latest.backendIds[existing.tab.panes[existing.paneIndex].id]) focusTask(id);
            }
            else connect(server, undefined, remote);
          }).catch(error => { if (navigation === taskNavigation.current) setTaskNavigationError(`无法打开 AI 窗格：${String(error)}`); });
        } else {
          const tab = tabs.find(item => item.panes.some(pane => pane.id === task.paneId && pane.server.id === host.serverId));
          if (tab) {
            setActiveTabId(tab.id); focusPane(tab.id, tab.panes.findIndex(pane => pane.id === task.paneId)); focusTask(id);
            setConnectionGroups(groups => groups.map(group => group.id === tab.groupId ? { ...group, collapsed: false } : group));
          }
          else setTaskNavigationError("来源终端已关闭，无法跳转到旧的 AI 会话。");
        }
        return;
      }
      setTaskNavigationError("AI 会话当前不可用，请连接对应服务器后重试。");
      return;
    }
    if (id.startsWith("claude:")) {
      for (const tab of tabs) for (const pane of tab.panes) {
        const task = claudeSnapshots[pane.server.id]?.tasks.find(item => claudeTaskId(pane.server.id, item.id) === id);
        if (task) {
          focusTask(id);
          if (task.tmux) connect(pane.server, tab.groupId, {...task.tmux, name:task.title});
          else {setActiveTabId(tab.id); openView("tasks");}
          return;
        }
      }
    }
    const sourcePaneId = taskStates.find(task => task.id === id)?.sourcePaneId ?? id;
    const tab = tabs.find((t) => t.panes.some((p) => p.id === sourcePaneId));
    if (tab) {
      setActiveTabId(tab.id);
      focusPane(
        tab.id,
        tab.panes.findIndex((p) => p.id === sourcePaneId),
      );
      focusTask(id);
      setConnectionGroups(groups => groups.map(group => group.id === tab.groupId ? { ...group, collapsed: false } : group));
    }
  };
  const selectTaskRef = useRef(selectTask);
  selectTaskRef.current = selectTask;
  useEffect(() => {
    const open = (event: Event) => {
      const id = (event as CustomEvent<unknown>).detail;
      if (typeof id === "string") selectTaskRef.current(id);
    };
    window.addEventListener("dssh-open-task", open);
    return () => window.removeEventListener("dssh-open-task", open);
  }, []);
  const [formTarget, setFormTarget] = useState<ServerEntry | null | undefined>(
    null,
  );
  const [showImport, setShowImport] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ServerEntry | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [newServerGroup, setNewServerGroup] = useState<string>();
  const [showSettings, setShowSettings] = useState(false);
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [contextMenu, setContextMenu] = useState<ContextMenu | null>(null);
  const [serverPickerOpen, setServerPickerOpen] = useState(false);
  const serverPickerRef = useRef<HTMLDivElement>(null);

  const [fileEditorOpen, setFileEditorOpen] = useState(false);
  useEffect(() => {
    const update = (event: Event) =>
      setFileEditorOpen((event as CustomEvent<boolean>).detail);
    window.addEventListener("dssh-file-editor", update);
    return () => window.removeEventListener("dssh-file-editor", update);
  }, []);
  const terminalInputEnabled =
    !deleteTarget &&
    !fileEditorOpen &&
    formTarget === null &&
    !showSettings &&
    !showImport &&
    !serverPickerOpen &&
    !editingTabId &&
    !contextMenu &&
    !groupEditor;

  const closeError = useWindowClose(Object.values(backendIds).some(Boolean), detached.entries.length>0);

  useEffect(() => {
    let disposed = false;
    applyTheme(getTheme(settings.themeId));
    loadServers()
      .then(async loaded => {
        if (disposed) return;
        setServers(loaded);
        try {
          const saved = loadWorkspace(loaded);
          const previews=desktopFeatures ? loadDetachedPreviews(loaded) : [];
          setWebPages(previews.flatMap(d=>d.kind==="preview"?[{...d.page,sessionId:""}]:[]));
          for(const descriptor of previews) await invoke("tab_restore_preview",{descriptor});
          if(disposed)return;
          setTabs(saved.tabs);
          setActiveTabId(saved.activeTabId);
          setConnectionGroups(saved.groups);
          setPaneCwds(saved.cwds);
          setWorkspaceReady(true);
        } catch (error) {
          setWorkspaceError(`工作现场恢复失败，原记录已保留，本次不会覆盖：${String(error)}`);
        }
      })
      .catch((e) => {
        if (!disposed) setWorkspaceError(`加载服务器列表失败，未恢复工作现场：${String(e)}`);
      });
    return () => { disposed = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setBackendId = useCallback(
    (paneId: string, backendId: string | null) => {
      setBackendIds((prev) => ({ ...prev, [paneId]: backendId }));
    },
    [],
  );

  /** 窗格连接状态（TerminalView 上报）：connecting/connected/disconnected */
  const [paneStates, setPaneStates] = useState<
    Record<string, "connecting" | "connected" | "disconnected">
  >({});
  const setPaneState = useCallback(
    (paneId: string, state: "connecting" | "connected" | "disconnected") => {
      setPaneStates((prev) => ({ ...prev, [paneId]: state }));
    },
    [],
  );

  /** 各窗格远端 shell 的当前目录（TerminalView 经 OSC 7 上报） */
  const [paneCwds, setPaneCwds] = useState<Record<string, string>>({});
  useEffect(() => {
    // Never overwrite the saved workspace with the initial empty render.
    if (!workspaceReady) return;
    try {
      saveWorkspace({ tabs: workspaceTabs, activeTabId, groups: connectionGroups, cwds: paneCwds });
      setWorkspaceError(null);
    } catch (error) {
      setWorkspaceError(`工作现场保存失败：${String(error)}`);
    }
  }, [workspaceReady, workspaceTabs, activeTabId, connectionGroups, paneCwds]);
  useEffect(()=>{
    if(desktopFeatures && workspaceReady)try{saveDetachedPreviews(detached.entries);}catch(error){setWorkspaceError(String(error));}
  },[workspaceReady,detached.entries]);
  const [pinnedViews, setPinnedViews] = useState<PinnedSideViews>({});
  const [pinNotices, setPinNotices] = useState<Partial<Record<PanelId, string>>>({});
  const pinNoticeTimers = useRef<Partial<Record<PanelId, number>>>({});
  useEffect(() => () => {
    Object.values(pinNoticeTimers.current).forEach((timer) => {
      if (timer !== undefined) window.clearTimeout(timer);
    });
  }, []);
  const clearPinNotice = useCallback((view: PanelId) => {
    const existing = pinNoticeTimers.current[view];
    if (existing !== undefined) {
      window.clearTimeout(existing);
      delete pinNoticeTimers.current[view];
    }
    setPinNotices((prev) => {
      if (!prev[view]) return prev;
      const next = { ...prev };
      delete next[view];
      return next;
    });
  }, []);
  const showPinNotice = useCallback((view: PanelId, message: string) => {
    const existing = pinNoticeTimers.current[view];
    if (existing !== undefined) window.clearTimeout(existing);
    setPinNotices((prev) => ({ ...prev, [view]: message }));
    pinNoticeTimers.current[view] = window.setTimeout(() => {
      delete pinNoticeTimers.current[view];
      setPinNotices((prev) => {
        if (!prev[view]) return prev;
        const next = { ...prev };
        delete next[view];
        return next;
      });
    }, 5000);
  }, []);
  const livePaneMap = useMemo(() => {
    const map = new Map<string, { tab: TabInfo; pane: SessionInfo }>();
    for (const tab of tabs) {
      for (const pane of tab.panes) {
        map.set(pane.id, { tab, pane });
      }
    }
    return map;
  }, [tabs]);
  const livePaneIds = useMemo(() => new Set(livePaneMap.keys()), [livePaneMap]);
  useEffect(() => {
    const { next, closedViews } = pruneClosedPinnedViews(pinnedViews, livePaneIds);
    if (!closedViews.length) return;
    setPinnedViews(next);
    closedViews.forEach((view) => showPinNotice(view, "已固定的会话已关闭，恢复跟随"));
  }, [pinnedViews, livePaneIds, showPinNotice]);
  const togglePinView = useCallback((view: PanelId, currentPaneId: string | undefined) => {
    if (!isPinnableView(view)) return;
    clearPinNotice(view);
    setPinnedViews((prev) => {
      if (prev[view]) {
        const next = { ...prev };
        delete next[view];
        return next;
      }
      if (!currentPaneId) return prev;
      return { ...prev, [view]: currentPaneId };
    });
  }, [clearPinNotice]);
  const collaborationTab = tabs.find(t => t.id === activeTabId);
  const collaborationPane = collaborationTab?.panes[collaborationTab.activePane ?? 0];
  const resolveViewTarget = (view: PanelId) => {
    const { paneId, isPinned } = resolvePinnedPane(view, pinnedViews, livePaneIds, collaborationPane?.id);
    const entry = paneId ? livePaneMap.get(paneId) : undefined;
    const tab = entry?.tab ?? (isPinned ? undefined : collaborationTab);
    const pane = entry?.pane;
    const backendId = pane ? (backendIds[pane.id] ?? null) : null;
    const local = pane ? isLocalShell(pane.server) : false;
    return { tab, pane, backendId, local, pinned: isPinned };
  };
  const renderPinButton = (view: PanelId, pinned: boolean, paneId: string | undefined) =>
    isPinnableView(view) ? (
      <PanelPinButton
        pinned={pinned}
        disabled={!paneId}
        onToggle={() => togglePinView(view, paneId)}
      />
    ) : undefined;
  const teamTarget = resolveViewTarget("team");
  // The page panel follows the focused terminal only, and only a real roster match.
  const [pageWaiting, setPageWaiting] = useState(0);
  const pageShown = availablePanels.has("page") && !panelLayout.page.hidden;
  const pageProject = pageShown ? sessionTeamProject(collaborationPane, teamService) : undefined;
  const pageSrc = pageProject
    ? pagePanelAddress(settings.pagePanelUrl, pageProject,
        themeCategory(getTheme(settings.themeId)) === "dark" ? "dark" : "light")
    : undefined;
  const collabTarget = resolveViewTarget("collaboration");
  const monitorTarget = resolveViewTarget("monitor");
  const activeCollaboration=useActiveCollaboration(collaborationProfiles,collaborationPane,backendIds[collaborationPane?.id??""],paneCwds[collaborationPane?.id??""],teamPluginEnabled);
  const pinnedTeamCollaboration = useActiveCollaboration(
    collaborationProfiles,
    teamTarget.pane,
    teamTarget.backendId,
    teamTarget.pane ? paneCwds[teamTarget.pane.id] : undefined,
    teamPluginEnabled && teamTarget.pinned && teamTarget.pane?.id !== collaborationPane?.id,
  );
  const teamCollaboration =
    teamTarget.pinned && teamTarget.pane?.id !== collaborationPane?.id
      ? pinnedTeamCollaboration
      : activeCollaboration;
  const pinnedCollabCollaboration = useActiveCollaboration(
    collaborationProfiles,
    collabTarget.pane,
    collabTarget.backendId,
    collabTarget.pane ? paneCwds[collabTarget.pane.id] : undefined,
    teamPluginEnabled && collabTarget.pinned && collabTarget.pane?.id !== collaborationPane?.id,
  );
  const collabViewCollaboration =
    collabTarget.pinned && collabTarget.pane?.id !== collaborationPane?.id
      ? pinnedCollabCollaboration
      : activeCollaboration;
  const lookupSettings = useLookupSettings();
  const [activeTeamLookup, setActiveTeamLookup] = useState<{paneId:string;scope:TeamLookupScope}>();
  const onLookupScopeChange = useCallback((paneId:string,scope?:TeamLookupScope) => {
    setActiveTeamLookup(current => scope ? (current?.paneId===paneId && current.scope.key===scope.key ? current : {paneId,scope})
      : current?.paneId===paneId ? undefined : current);
  },[]);
  const officeMainVisible = useMainWindowVisibility(teamPluginEnabled);
  const [inlineRoomOpen, setInlineRoomOpen] = useState(false);
  const officeMailDirectory = useRef<OfficeMailDirectory>(new Map());
  const officeSessions = tabs.flatMap(tab=>tab.panes.map(pane=>({pane,backendId:backendIds[pane.id]??""})));
  const officeRoomSnapshot = useTeamOffice({profiles:collaborationProfiles, servers,
    sessions:officeSessions,
    programSnapshots:tmuxProgramSnapshots, lookupSettings, themeId:settings.themeId,
    animationEnabled:settings.teamAvatarAnimation !== false, avatarTheme:settings.teamAvatarTheme ?? "people", enabled:teamPluginEnabled && (inlineRoomOpen || officeExists) && officeMainVisible, officeExists:teamPluginEnabled && officeExists, mailDirectoryRef:officeMailDirectory});
  const officeMail = useOfficeMail({profiles:collaborationProfiles,servers,sessions:officeSessions,enabled:teamPluginEnabled && (inlineRoomOpen || officeExists) && officeMainVisible,directory:officeMailDirectory});
  const officeTargetPane =
    (isViewOpen("team") && teamTarget.pinned && teamTarget.pane) ||
    (isViewOpen("collaboration") && collabTarget.pinned && collabTarget.pane) ||
    collaborationPane;
  const activeOfficeProject = officeActiveProject(officeTargetPane, teamService);
  const officeSnapshot = useMemo(()=>({...officeRoomSnapshot,mail:officeMail,activeProject:activeOfficeProject}),[officeRoomSnapshot,officeMail,activeOfficeProject]);
  useOfficePublisher(officeSnapshot, teamPluginEnabled && officeExists, teamPluginEnabled);
  const statusBoard = teamPluginEnabled ? boardSource(lookupSettings) : undefined;
  const hasTaskboardConfigured = Boolean(statusBoard);
  const teamLockTargetPaneId =
    isViewOpen("team") && teamTarget.pinned && teamTarget.pane
      ? teamTarget.pane.id
      : isViewOpen("collaboration") && collabTarget.pinned && collabTarget.pane
        ? collabTarget.pane.id
        : collaborationPane?.id;
  const paneTaskContext = (pane: SessionInfo) => ({
    source: statusBoard,
    inferred: inferProject(lookupSettings,pane,teamService,
      activeTeamLookup?.paneId===pane.id && teamLockTargetPaneId===pane.id && (isViewOpen("team") || isViewOpen("collaboration")) ? activeTeamLookup.scope : undefined),
  });
  // Status bar member: a card opened from it (same overlay as terminal task links) and the member
  // to locate once the team panel is open.
  const [statusTask, setStatusTask] = useState<{tabId: string; project: string; code: string; seq: number} | null>(null);
  const toggleTaskDetail = useCallback((tabId: string, project: string, code: string) => {
    setStatusTask(prev =>
      prev?.tabId === tabId && prev.project === project && prev.code === code
        ? null
        : { tabId, project, code, seq: (prev?.seq ?? 0) + 1 },
    );
  }, []);
  const [teamFocus, setTeamFocus] = useState<{paneId?: string; project: string; key: string; seq: number}>();
  useEffect(() => {
    if (!teamPluginEnabled) {
      setInlineRoomOpen(false);
      setStatusTask(null);
      setTeamFocus(undefined);
    }
  }, [teamPluginEnabled]);
  const paneTaskLinks = (pane: SessionInfo) => {
    if (!statusBoard || !lookupSettings.terminalLinks) return undefined;
    const { inferred } = paneTaskContext(pane);
    return inferred ? { source: statusBoard, project: inferred.project } : undefined;
  };
  const setPaneCwd = useCallback((paneId: string, cwd: string) => {
    setPaneCwds((prev) =>
      prev[paneId] === cwd ? prev : { ...prev, [paneId]: cwd },
    );
  }, []);

  // ---- 连接 / 标签页 ----

  const connect = (
    server: ServerEntry,
    groupId?: string,
    tmux?: SessionInfo["tmux"],
    tmuxWorkdir?: string,
  ) => {
    // 每点一次开一个新连接（同一服务器可开任意多个标签）
    if (!isLocalShell(server)) setRecentIds((previous) => rememberConnection(previous, server.id));
    const pane: SessionInfo = { id: crypto.randomUUID(), server, tmux, tmuxWorkdir };
    const tab: TabInfo = {
      id: crypto.randomUUID(),
      panes: [pane],
      activePane: 0,
      groupId,
    };
    setTabs((prev) => insertConnection(prev, tab));
    if (groupId)
      setConnectionGroups((prev) =>
        prev.map((g) => (g.id === groupId ? { ...g, collapsed: false } : g)),
      );
    setActiveTabId(tab.id);
    return pane.id;
  };

  /** Reopen by the saved server and path; reuse any live SSH connection, otherwise connect first. */
  const openBookmark = (bookmark: FileBookmark) => {
    setBookmarkError("");
    const server = servers.find(item => item.id === bookmark.serverId);
    if (!server) { setBookmarkError(`服务器已不存在：${bookmark.serverName}`); return; }
    const target = pageTarget(bookmark);
    const existing = webPages.find(page => page.target.kind !== "url" &&
      page.target.path === bookmark.path && pageServerId(page) === server.id);
    if (existing) { setActiveTabId(existing.id); setBookmarksOpen(false); return; }
    const pane = tabs.flatMap(tab => tab.panes).find(item => item.server.id === server.id && backendIds[item.id]);
    if (pane) { openPage(target, backendIds[pane.id]!); setBookmarksOpen(false); return; }
    setPendingBookmark({serverId: server.id, target});
    setBookmarksOpen(false);
    connect(server);
  };
  useEffect(() => {
    if (!pendingBookmark) return;
    const pane = tabs.flatMap(tab => tab.panes)
      .find(item => item.server.id === pendingBookmark.serverId && backendIds[item.id]);
    if (!pane) return;
    openPage(pendingBookmark.target, backendIds[pane.id]!);
    setPendingBookmark(null);
  }, [pendingBookmark, tabs, backendIds]);
  const hasActiveConnection = (tabId: string) => {
    const tab = tabs.find((item) => item.id === tabId);
    return tab?.panes.some((pane) => Boolean(backendIds[pane.id])) ?? false;
  };

  const openTeamMember = async (member: TeamMember, server: ServerEntry, groupId?: string) => {
    const existing = await connectedMemberTab(member, server, tabs, backendIds, activeTabId);
    if (existing) {
      setActiveTabId(existing.tab.id);
      focusPane(existing.tab.id, existing.paneIndex);
      if (existing.tab.groupId) setConnectionGroups(previous => previous.map(group =>
        group.id === existing.tab.groupId ? {...group, collapsed:false} : group));
      return existing.tab.panes[existing.paneIndex].id;
    }
    // TerminalView authenticates using this device's saved connection and checks the
    // tmux incarnation and worktree before attaching, including on reconnect.
    return connect(server, groupId, member.tmux, member.workdir);
  };

  const confirmClose = async (tabIds: string[], message: string) => {
    const hasActiveSession = tabIds.some(hasActiveConnection);
    return !hasActiveSession || await confirmAction(message);
  };

  const removeTabs = (tabIds: string[], focusTabId?: string) => {
    const ids = new Set(tabIds.filter(id=>!detached.entries.some(e=>e.descriptor.sourceId===id)));
    if(!ids.size)return;
    const removedPaneIds = tabs
      .filter((tab) => ids.has(tab.id))
      .flatMap((tab) => tab.panes.map((pane) => pane.id));
    setTabs((prev) => {
      const next = prev.filter((tab) => !ids.has(tab.id));
      if (focusTabId && next.some((tab) => tab.id === focusTabId)) {
        setActiveTabId(focusTabId);
      } else if (activeTabId && ids.has(activeTabId)) {
        setActiveTabId(next[next.length - 1]?.id ?? webPages.at(-1)?.id ?? null);
      }
      return next;
    });
    setBackendIds((prev) => {
      const next = { ...prev };
      removedPaneIds.forEach((id) => delete next[id]);
      return next;
    });
    setPaneCwds((prev) => {
      const next = { ...prev };
      removedPaneIds.forEach((id) => delete next[id]);
      return next;
    });
  };

  const closeTab = (tabId: string) => {
    removeTabs([tabId]);
  };

  const closePane = async (tabId: string, paneIndex: number) => {
    const tab = tabs.find((item) => item.id === tabId);
    if (!tab) return;
    const pane = tab.panes[paneIndex];
    if (!pane) return;
    if (
      backendIds[pane.id] &&
      !(await confirmAction("此窗格仍有终端会话运行中，确定要关闭吗？"))
    )
      return;
    if (tab.panes.length === 1) {
      // 最后一个窗格就是整个标签，避免再次弹出相同确认框。
      removeTabs([tabId]);
      return;
    }
    const panes = tab.panes.filter((_, index) => index !== paneIndex);
    setTabs((prev) =>
      prev.map((item) => {
        if (item.id !== tabId) return item;
        const activePane =
          item.activePane === paneIndex
            ? Math.min(paneIndex, panes.length - 1)
            : item.activePane > paneIndex
              ? item.activePane - 1
              : item.activePane;
        return { ...item, panes, activePane, splitDir: undefined };
      }),
    );
    setBackendIds((prev) => {
      const next = { ...prev };
      delete next[pane.id];
      return next;
    });
  };

  const renameTab = (tabId: string) => {
    const tab = tabs.find((item) => item.id === tabId);
    if (!tab) return;
    setEditingTitle(tab.customTitle ?? "");
    setEditingTabId(tabId);
    setContextMenu(null);
  };

  const saveTabTitle = (tabId: string) => {
    const title = editingTitle.trim();
    setTabs((prev) =>
      prev.map((tab) =>
        tab.id === tabId ? { ...tab, customTitle: title || undefined } : tab,
      ),
    );
    setEditingTabId(null);
  };

  const duplicateTab = (tabId: string) => {
    const tab = tabs.find((item) => item.id === tabId);
    if (!tab) return;
    connect(tab.panes[0].server, tab.groupId, tab.panes[0].tmux, tab.panes[0].tmuxWorkdir);
    setContextMenu(null);
  };

  const closeOtherTabs = async (tabId: string) => {
    const ids = tabs.filter((tab) => tab.id !== tabId).map((tab) => tab.id);
    if (!(await confirmClose(ids, "其他标签仍有终端会话运行中，确定要关闭吗？")))
      return;
    removeTabs(ids, tabId);
    setContextMenu(null);
  };

  const closeTabsToRight = async (tabId: string) => {
    const index = tabs.findIndex((tab) => tab.id === tabId);
    if (index < 0) return;
    const ids = tabs.slice(index + 1).map((tab) => tab.id);
    if (!(await confirmClose(ids, "右侧标签仍有终端会话运行中，确定要关闭吗？")))
      return;
    removeTabs(ids, tabId);
    setContextMenu(null);
  };

  // ---- 分屏 ----

  const splitTab = (tabId: string, dir: "row" | "column") => {
    if(detached.entries.some(e=>e.descriptor.sourceId===tabId))return;
    setTabs((prev) =>
      prev.map((t) => {
        if (t.id !== tabId) return t;
        if (t.panes.length >= 2) {
          // 已分屏：切换方向即可
          return { ...t, splitDir: t.splitDir === dir ? undefined : dir };
        }
        const src = t.panes[t.activePane];
        const pane: SessionInfo = {
          id: crypto.randomUUID(),
          server: src.server,
          tmux: src.tmux,
          tmuxWorkdir: src.tmuxWorkdir,
        };
        return {
          ...t,
          panes: [...t.panes, pane],
          splitDir: dir,
          activePane: 1,
        };
      }),
    );
  };

  const focusPane = (tabId: string, index: number) => {
    setTabs((prev) =>
      prev.map((t) => (t.id === tabId ? { ...t, activePane: index } : t)),
    );
  };

  const railTab = tabs.find((tab) => tab.id === activeTabId);
  const railTeamAvailable =
    serviceTeamsEnabled ||
    hasTaskboardConfigured ||
    Boolean(activeCollaboration?.enabled && activeCollaboration.membersEnabled);
  const railAdventureAvailable = serviceTeamsEnabled || officeExists;
  const railCollaborationAvailable =
    !!activeCollaboration?.enabled &&
    (activeCollaboration.taskboardEnabled || activeCollaboration.mailEnabled);
  const railAvailable = useCallback(
    (id: PanelId) => {
      if (!availablePanels.has(id)) return false;
      if (id === "connections") return true;
      if (id === "team") return railTeamAvailable;
      if (id === "adventure") return railAdventureAvailable;
      if (id === "collaboration") return railCollaborationAvailable;
      return true;
    },
    [availablePanels, railTeamAvailable, railAdventureAvailable, railCollaborationAvailable],
  );
  const railAvailableSet = useMemo(
    () => new Set(PANEL_DEFINITIONS.map((item) => item.id).filter(railAvailable)),
    [railAvailable],
  );

  // 全局快捷键：只响应用户在设置里指定的组合键，其余按键原样交给终端和界面。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isComposingKey(event)) return;
      // macOS 原生菜单把 ⌘W 绑定到“关闭窗口”；页面取消默认行为后菜单才不会触发。
      // 终端本来就不编码 ⌘ 组合键，所以这里取消默认行为不影响输入。
      if (
        event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey &&
        (event.key.toLowerCase() === "w" || event.code === "KeyW")
      )
        event.preventDefault();
      // 普通界面不执行浏览器的整页全选；编辑框和终端保留原有快捷键。
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "a" &&
        !isEditableTarget(event.target) &&
        !(
          event.target instanceof Element &&
          event.target.closest(".terminal-view")
        )
      ) {
        event.preventDefault();
        return;
      }
      // 弹窗和重命名控件自行处理 Esc；不得穿透到当前 SSH 会话。
      if (
        deleteTarget ||
        formTarget !== null ||
        showSettings ||
        showImport ||
        editingTabId ||
        groupEditor
      )
        return;
      if (event.key === "Escape") {
        if (contextMenu) {
          event.preventDefault();
          event.stopPropagation();
          setContextMenu(null);
        } else if (serverPickerOpen) {
          event.preventDefault();
          event.stopPropagation();
          setServerPickerOpen(false);
        } else if (drawers.left || drawers.right) {
          event.preventDefault();
          event.stopPropagation();
          closeDrawers();
        }
        return;
      }
      if (serverPickerOpen || contextMenu) return;
      const inTerminal =
        event.target instanceof Element &&
        event.target.closest(".terminal-view");
      if (isEditableTarget(event.target) && !inTerminal) return;
      const match = matchShortcut(event, settings.shortcuts);
      if (!match) return;
      // 在捕获阶段消费应用快捷键，避免终端先编码成控制字符发给远端。
      event.preventDefault();
      event.stopPropagation();
      const { action } = match;
      // 按住不放只让切换标签连续生效，避免一次按键关掉多个窗格。
      if (event.repeat && action !== "nextTab" && action !== "previousTab") return;
      if (action === "nextTab" || action === "previousTab") {
        if (displayTabs.length > 1) {
          const index = displayTabs.findIndex((tab) => tab.id === activeTabId);
          const step = action === "previousTab" ? -1 : 1;
          setActiveTabId(displayTabs[(index + step + displayTabs.length) % displayTabs.length].id);
        }
      } else if (action === "closePane") {
        if (webPages.some(page => page.id === activeTabId)) { closePage(activeTabId!); return; }
        if (activeTabId) {
          const tab = tabs.find((item) => item.id === activeTabId);
          if (tab) closePane(tab.id, tab.activePane);
        }
      } else if (action === "newTab") {
        setServerPickerOpen(true);
      } else if (action === "toggleLeftSidebar" || action === "toggleRightSidebar") {
        const side: PanelSide = action === "toggleRightSidebar" ? "right" : "left";
        applySideViews((prev) => toggleSide(prev, panelLayout, side, railAvailableSet));
      } else {
        const tab = displayTabs[match.tab! - 1];
        if (tab) setActiveTabId(tab.id);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    activeTabId,
    webPages,
    backendIds,
    contextMenu,
    editingTabId,
    groupEditor,
    formTarget,
    deleteTarget,
    serverPickerOpen,
    showSettings,
    showImport,
    tabs,
    panelLayout,
    railAvailableSet,
    applySideViews,
    drawers.left,
    drawers.right,
    closeDrawers,
    settings.shortcuts,
  ]);

  // ---- 服务器条目 ----

  const submitServer = (
    record: ServerEntry,
    password?: string,
    passphrase?: string,
  ) => {
    const wasEdit = servers.some((s) => s.id === record.id);
    return upsertServer(record, password, passphrase).then((saved) => {
      setServers((prev) =>
        wasEdit
          ? prev.map((s) => (s.id === saved.id ? saved : s))
          : [...prev, saved],
      );
      if (wasEdit) {
        setTabs((prev) =>
          prev.map((t) => ({
            ...t,
            panes: t.panes.map((p) =>
              p.server.id === saved.id ? { ...p, server: saved } : p,
            ),
          })),
        );
      }
      setFormTarget(null);
      if (!wasEdit) connect(saved);
    });
  };

  const removeServer = (id: string) => {
    setDeleteError("");
    setDeleteTarget(servers.find((server) => server.id === id) ?? null);
  };

  const confirmDeleteServer = () => {
    if (!deleteTarget || deleteBusy) return;
    const id = deleteTarget.id;
    setDeleteBusy(true);
    setDeleteError("");
    deleteServerCmd(id)
      .then(() => {
        setServers((prev) => prev.filter((s) => s.id !== id));
        tabs
          .filter((t) => t.panes.some((p) => p.server.id === id))
          .forEach((t) => closeTab(t.id));
        setDeleteTarget(null);
      })
      .catch((e) => setDeleteError(`删除失败：${e}`))
      .finally(() => setDeleteBusy(false));
  };

  const moveToGroup = (tabId: string, groupId?: string) => {
    if (groupId && !connectionGroups.some((g) => g.id === groupId)) return;
    setTabs((prev) => moveConnection(prev, tabId, groupId));
    setContextMenu(null);
  };
  const saveConnectionGroup = (name: string, color: string) => {
    if (!groupEditor) return;
    if (groupEditor.groupId) {
      setConnectionGroups((prev) =>
        prev.map((g) =>
          g.id === groupEditor.groupId ? { ...g, name, color } : g,
        ),
      );
    } else {
      const id = crypto.randomUUID();
      setConnectionGroups((prev) => [
        ...prev,
        { id, name, color, collapsed: false },
      ]);
      if (groupEditor.tabId)
        setTabs((prev) => moveConnection(prev, groupEditor.tabId!, id));
    }
    setGroupEditor(null);
  };
  const dissolveGroup = (id: string) => {
    setTabs((prev) =>
      prev.map((t) => (t.groupId === id ? { ...t, groupId: undefined } : t)),
    );
    setConnectionGroups((prev) => prev.filter((g) => g.id !== id));
    setGroupEditor(null);
  };
  const closeConnectionGroup = async (id: string) => {
    const ids = tabs.filter((t) => t.groupId === id).map((t) => t.id);
    if (
      !(await confirmClose(
        ids,
        "此分组仍有终端会话运行中，确定要关闭组内全部连接吗？",
      ))
    )
      return;
    removeTabs(ids);
    setConnectionGroups((prev) => prev.filter((g) => g.id !== id));
    setGroupEditor(null);
  };
  const detachTab = (id: string, position?: {x:number;y:number}) => {
    if(!desktopFeatures || detached.entries.some(e=>e.descriptor.sourceId===id))return;
    const tab=tabs.find(t=>t.id===id), page=webPages.find(p=>p.id===id);
    let descriptor:TabDescriptor;
    if(page && (page.target.kind==="url" || page.server)) {
      const {sessionId: _sessionId, ...reference}=page;
      descriptor={kind:"preview",sourceId:id,page:reference,settings};
    } else if(canDetach(tab)) descriptor={kind:"terminal",sourceId:id,tab:tab!,settings};
    else return;
    void detached.open(descriptor,position);
  };
  const endDetachDrag = (id:string) => {
    if (desktopFeatures) void finishTabDrag(dragCancelled.current,position=>detachTab(id,position)).catch(()=>{});
  };
  useEffect(()=>{
    if(activeTabId && hiddenTab(detached.entries,activeTabId)) setActiveTabId(displayTabs[0]?.id??null);
    const returning=detached.entries.find(e=>e.phase==="returning");
    if(returning)setActiveTabId(returning.descriptor.sourceId);
  },[detached.entries]);
  useEffect(()=>{
    const cancel=(e:KeyboardEvent)=>{if(e.key==="Escape")dragCancelled.current=true;};
    window.addEventListener("keydown",cancel,true);return()=>window.removeEventListener("keydown",cancel,true);
  },[]);
  useEffect(()=>{
    if (!desktopFeatures) return;
    const strip=document.querySelector(".workspace-tab-header");
    if(!strip)return;
    const report=()=>{const r=strip.getBoundingClientRect();void invoke("tab_drop_zone",{zone:{x:r.x,y:r.y,width:r.width,height:r.height}}).catch(()=>{});};
    report();const observer=new ResizeObserver(report);observer.observe(strip);
    window.addEventListener("resize",report);
    return()=>{observer.disconnect();window.removeEventListener("resize",report);};
  });
  const renderTab = (t: TabInfo) => {
    const page = webPages.find(item => item.id === t.id);
    if (page) {
      const saved = pageBookmark(page);
      return <div key={page.id} role="tab" tabIndex={0} draggable
      onDragStart={event=>{dragCancelled.current=false;event.dataTransfer.setData("application/x-dssh-tab",page.id);}}
      onDragEnd={()=>endDetachDrag(page.id)}
      aria-selected={page.id === activeTabId} className={`tab ${page.id === activeTabId ? "active" : ""}`}
      onClick={() => setActiveTabId(page.id)}
      onKeyDown={event => {
        if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault(); setActiveTabId(page.id);
        }
      }}
      onAuxClick={event => { if (event.button === 1) { event.preventDefault(); closePage(page.id); } }}
      onContextMenu={event => { event.preventDefault(); setPageMenu({pageId: page.id, x: event.clientX, y: event.clientY}); }}>
      {page.target.kind !== "url" && <Button variant="ghost" size="icon-sm" className={`tab-bookmark${saved ? " is-on" : ""}`}
        aria-label={saved ? "取消收藏" : "收藏"} title={saved ? "取消收藏" : "收藏"}
        onClick={event => { event.stopPropagation(); togglePageBookmark(page); }}>{saved ? "★" : "☆"}</Button>}
      <span title={page.title}>🌐 {page.title}</span>
      <Button variant="ghost" size="icon-sm" aria-label={`关闭网页 ${page.title}`}
        onClick={event => { event.stopPropagation(); closePage(page.id); }}><IconClose size={12}/></Button>
    </div>;
    }
    // 未重命名的标签仍以服务器名和 #n 序号显示。
    const sameServer = tabs.filter(
      (x) => x.panes[0].server.id === t.panes[0].server.id,
    );
    const dupSuffix =
      sameServer.length > 1
        ? ` #${sameServer.findIndex((x) => x.id === t.id) + 1}`
        : "";
    const title =
      t.customTitle ||
      `${t.panes[0].server.name}${t.panes[0].tmux ? " · tmux " + t.panes[0].tmux.name : ""}${dupSuffix}`;
    // 任一窗格断开=断开(红)，否则任一连接中=连接中(黄)，全连上=绿
    const dotState = t.panes.some(
      (pane) => paneStates[pane.id] === "disconnected",
    )
      ? "disconnected"
      : t.panes.some((pane) => !backendIds[pane.id])
        ? "connecting"
        : "connected";
    const dotTitle =
      dotState === "disconnected"
        ? "已断开"
        : dotState === "connecting"
          ? "连接中"
          : "已连接";
    return (
      <div
        key={t.id}
        draggable={editingTabId !== t.id}
        onDragEnd={()=>endDetachDrag(t.id)}
        onDragStart={(event) => {
          dragCancelled.current=false;
          event.dataTransfer.setData("application/x-dssh-tab", t.id);
          event.dataTransfer.effectAllowed = "move";
        }}
        role="tab"
        aria-selected={t.id === activeTabId}
        tabIndex={0}
        onKeyDown={(event) => {
          if (
            event.target === event.currentTarget &&
            (event.key === "Enter" || event.key === " ")
          ) {
            event.preventDefault();
            setActiveTabId(t.id);
          }
        }}
        className={`tab ${t.id === activeTabId ? "active" : ""}`}
        onClick={() => setActiveTabId(t.id)}
        onAuxClick={(event) => {
          if (event.button === 1) {
            event.preventDefault();
            closeTab(t.id);
          }
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          setContextMenu({
            tabId: t.id,
            x: event.clientX,
            y: event.clientY,
          });
        }}
      >
        <span className={`tab-dot ${dotState}`} title={dotTitle} />
        {editingTabId === t.id ? (
          <Input
            className="tab-title-input"
            value={editingTitle}
            autoFocus
            onChange={(event) => setEditingTitle(event.target.value)}
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (isComposingKey(event.nativeEvent)) return;
              if (event.key === "Enter") saveTabTitle(t.id);
              if (event.key === "Escape") setEditingTabId(null);
            }}
          />
        ) : (
          <span
            onDoubleClick={(event) => {
              event.stopPropagation();
              renameTab(t.id);
            }}
          >
            {title}
            {t.panes.length > 1 ? ` ⊞${t.panes.length}` : ""}
          </span>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          className="tab-close"
          title="关闭标签"
          onClick={(event) => {
            event.stopPropagation();
            closeTab(t.id);
          }}
        >
          <IconClose size={12} />
        </Button>
      </div>
    );
  };

  const railActiveOn = (side: PanelSide) => (side === "left" ? sideViews.left : sideViews.right);
  const railItems = (side: PanelSide) => railPanels(panelLayout, side).filter(item => railAvailable(item.id));
  const movePanel = (id: PanelId, side: PanelSide, index: number) => {
    const items = railItems(side).filter(item => item.id !== id);
    const ordered = panelsOnSide(panelLayout, side).filter(item => item.id !== id);
    const next = items[index];
    const previous = items[index - 1];
    const position = next ? ordered.indexOf(next) : previous ? ordered.indexOf(previous) + 1 : ordered.length;
    updateLayout(placePanel(panelLayout, id, side, position));
  };
  const rail = (side: PanelSide) => (
    <IconRail
      side={side}
      items={railItems(side)}
      active={railActiveOn(side)}
      onSelect={toggleView}
      onMove={movePanel}
      onOpenSettings={side === "left" ? () => setShowSettings(true) : undefined}
      badges={pageWaiting > 0 ? { page: `图解，${pageWaiting} 个问题等你` } : undefined}
    />
  );

  const renderSideView = (side: PanelSide) => {
    const view = side === "left" ? sideViews.left : sideViews.right;
    // The page panel has its own dock below, which outlives being closed.
    if (!view || view === "page") return null;
    const sideDrawer = side === "left" ? drawers.left : drawers.right;
    if (view === "connections") {
      return (
        <div
          className={`connections-dock connections-dock-${side}${sideDrawer ? " is-drawer" : ""}`}
          data-drawer={String(sideDrawer)}
        >
          <Sidebar
            recentIds={recentIds}
            key={sidebarRevision}
            servers={servers}
            onConnect={connect}
            onAdd={(group) => { setNewServerGroup(group); setFormTarget(undefined); }}
            onImport={() => setShowImport(true)}
            onEdit={(s) => setFormTarget(s)}
            onDelete={removeServer}
            onServersChanged={setServers}
            onHide={() => closeViewSide(side)}
          />
        </div>
      );
    }

    const target = resolveViewTarget(view);
    const activeTab = target.tab;
    const activePane = target.pane;
    const activePaneBackend = target.backendId;
    const activeLocal = target.local;
    const pinButton = renderPinButton(view, target.pinned, activePane?.id);
    const onClose = () => closeViewSide(side);
    const openConnection = () => setServerPickerOpen(true);
    const title = panelDefinition(view)?.label ?? view;

    let content: React.ReactNode = null;
    if (view === "monitor") {
      content = !activeTab || activeLocal ? (
        <ConnectionRequiredPanel title={title} onOpenConnection={openConnection} onClose={onClose} />
      ) : (
        <aside className="monitor-dock" id={`monitor-dock-${activeTab.id}-${side}`} />
      );
    } else if (view === "quota") {
      content = (
        <QuotaPanel
          servers={quotaServers}
          visible={true}
          quotaServerIds={settings.quotaServerIds}
          onQuotaServerIdsChange={(ids) => updateSettings({ ...settings, quotaServerIds: ids })}
          onClose={onClose}
        />
      );
    } else if (view === "tasks") {
      content = (
        <TasksPanel
          sessionId={activePaneBackend ?? undefined}
          serverName={activePane?.server.name}
          statusError={
            activePane
              ? [aiSnapshots[activePane.server.id]?.error, tmuxProgramSnapshots[activePane.server.id]?.error]
                  .filter(Boolean)
                  .join("；")
              : ""
          }
          onClose={onClose}
          onSelect={selectTask}
          headerActions={pinButton}
        />
      );
    } else if (view === "adventure") {
      content = (
        <AdventurePanel
          service={teamService}
          servers={servers}
          sessions={officeSessions}
          avatarTheme={settings.teamAvatarTheme ?? "people"}
          onOpen={(member, server) => openTeamMember(member, server, railTab?.groupId)}
          onViewTeam={async (project, member) => {
            const { server } = memberConnection(member, servers, officeSessions);
            if (!server) throw new Error("未找到对应连接");
            const targetPaneId = await openTeamMember(member, server, railTab?.groupId);
            setPinnedViews(previous =>
              previous.team ? { ...previous, team: targetPaneId } : previous);
            openView("team");
            setTeamFocus(previous => ({ paneId: targetPaneId, project, key: memberKey(member), seq: (previous?.seq ?? 0) + 1 }));
          }}
          onClose={onClose}
        />
      );
    } else if (view === "team") {
      content = (
        <TeamPanel
          standaloneLookup={!teamService.url && hasTaskboardConfigured}
          onLookupScopeChange={onLookupScopeChange}
          officeSnapshot={officeSnapshot}
          officeVisible={officeMainVisible}
          onRoomOpenChange={setInlineRoomOpen}
          onPopOut={desktopFeatures ? openOfficeWindow : undefined}
          teamWindowHost={desktopFeatures}
          key={activePane ? `${activePane.id}:${activePaneBackend}` : "global"}
          sessionId={activePaneBackend ?? ""}
          pane={activePane}
          profile={teamCollaboration}
          focusMember={teamFocus && ((activePane && teamFocus.paneId === activePane.id) || (!activePane && !teamFocus.paneId)) ? teamFocus : undefined}
          onFocused={() => setTeamFocus(undefined)}
          taskLookup={activePane ? paneTaskContext(activePane) : { source: statusBoard }}
          onOpenTaskDetail={activeTab ? (project, code) => toggleTaskDetail(activeTab.id, project, code) : undefined}
          onClose={onClose}
          headerActions={pinButton}
          navigation={{
            server: activePane?.server ?? EMPTY_SERVER,
            servers,
            sessions: officeSessions,
            onOpen: (member, server) => openTeamMember(member, server, activeTab?.groupId),
          }}
        />
      );
    } else if (view === "collaboration") {
      content =
        collabViewCollaboration?.enabled && activePane && activeTab ? (
          <CollaborationPanel
            lookupPaneId={activePane.id}
            onLookupScopeChange={onLookupScopeChange}
            key={`${activePaneBackend}:${collaborationKey(activePane.server.id, collabViewCollaboration)}`}
            sessionId={activePaneBackend ?? ""}
            profile={collabViewCollaboration}
            taskLookup={paneTaskContext(activePane)}
            onOpenTaskDetail={(project, code) => toggleTaskDetail(activeTab.id, project, code)}
            onClose={onClose}
            headerActions={pinButton}
            officeSnapshot={officeSnapshot}
            officeVisible={officeMainVisible}
            onRoomOpenChange={setInlineRoomOpen}
            onPopOut={desktopFeatures ? openOfficeWindow : undefined}
            teamNavigation={{
              server: activePane.server,
              servers,
              sessions: officeSessions,
              onOpen: (member, server) => openTeamMember(member, server, activeTab.groupId),
            }}
          />
        ) : (
          <ConnectionRequiredPanel title={title} onOpenConnection={openConnection} onClose={onClose} />
        );
    } else if (view === "changes") {
      content = (
        <ChangesPanel
          key={activePaneBackend ?? "disconnected"}
          sessionId={activePaneBackend ?? ""}
          cwd={activePane ? paneCwds[activePane.id] : undefined}
          onClose={onClose}
          headerActions={pinButton}
        />
      );
    } else if (view === "sftp") {
      content = !activeTab || !activePane || activeLocal ? (
        <ConnectionRequiredPanel title={title} onOpenConnection={openConnection} onClose={onClose} />
      ) : (
        <SftpPanel
          paneId={activePane.id}
          tmuxSessionName={activePane.tmux?.name}
          serverId={activePane.server.id}
          key={activePaneBackend ?? "disconnected"}
          sessionId={activePaneBackend ?? ""}
          terminalCwd={paneCwds[activePane.id]}
          onOpenPage={openPage}
          onClose={onClose}
          headerActions={pinButton}
        />
      );
    } else if (view === "tmux") {
      content = !activeTab || !activePane ? (
        <ConnectionRequiredPanel title={title} onOpenConnection={openConnection} onClose={onClose} />
      ) : (
        <TmuxPanel
          key={activePaneBackend ?? "disconnected"}
          sessionId={activePaneBackend ?? ""}
          attachedId={activePane.tmux?.id}
          teamGrouping={teamPluginEnabled}
          reuseTabs={settings.reuseTmuxTabs !== false}
          onReuseTabsChange={(enabled) => updateSettings({ ...settings, reuseTmuxTabs: enabled })}
          onClose={onClose}
          headerActions={pinButton}
          onAttach={(remote: TmuxSession, forceNew = false) => {
            const existing =
              !forceNew && settings.reuseTmuxTabs !== false
                ? findTmuxTab(tabs, activePane.server, remote, activeTabId)
                : null;
            if (existing) {
              setActiveTabId(existing.tab.id);
              focusPane(existing.tab.id, existing.paneIndex);
              if (existing.tab.groupId)
                setConnectionGroups((previous) =>
                  previous.map((group) =>
                    group.id === existing.tab.groupId ? { ...group, collapsed: false } : group,
                  ),
                );
              return;
            }
            connect(activePane.server, activeTab.groupId, {
              id: remote.id,
              created: remote.created,
              name: remote.name,
            });
          }}
        />
      );
    } else if (view === "forward") {
      content = (
        <ForwardPanel
          sessionId={activePaneBackend ?? ""}
          onClose={onClose}
          headerActions={pinButton}
        />
      );
    }

    return (
      <PanelDock
        kind={view}
        side={side}
        drawer={sideDrawer}
        notice={pinNotices[view]}
        onSideChange={(next) => movePanelToSide(view, next)}
      >
        {content}
      </PanelDock>
    );
  };

  const renderPageDock = () => {
    const open = isViewOpen("page");
    if (!pageShown || (!open && !pageSrc)) return null;
    const side = panelLayout.page.side;
    return (
      <PanelDock
        kind="page"
        side={side}
        hidden={!open}
        drawer={open && drawers[side]}
        onSideChange={(next) => movePanelToSide("page", next)}
      >
        <PagePanel
          onClose={() => closeViewSide(side)}
          frame={pageSrc && pageProject ? {
            src: pageSrc, project: pageProject, pane: collaborationPane,
            service: teamService, onWaiting: setPageWaiting,
          } : undefined}
        />
      </PanelDock>
    );
  };

  return (
    <div className={`app${linuxTitleBar ? " has-linux-titlebar" : ""}`}>
      <LinuxTitleBar />
      {workspaceError && <div role="alert">{workspaceError}</div>}
      {taskNavigationError && <div role="alert">{taskNavigationError}</div>}
      {closeError && (
        <div className="window-close-error" role="alert">
          {closeError}
        </div>
      )}
      {rail("left")}
      <div
        className="workspace-shell"
        ref={shellRef}
        data-layout={hasDrawer ? "drawer" : "docked"}
      >
      {renderSideView("left")}
      <main
        className="main-area"
        onClick={(event) => {
          if (!(drawers.left || drawers.right)) return;
          const target = event.target as Element | null;
          if (target?.closest(".session-content, .welcome")) closeDrawers();
        }}
      >
        {taskStates.some((task) => task.unread) && (
          <div className="task-reminder" role="status">
            {taskStates
              .filter((task) => task.unread)
              .slice(0, 3)
              .map((task) => (
                <Button
                  variant="outline"
                  size="sm"
                  key={task.id}
                  onClick={() => selectTask(task.id)}
                >
                  {task.name} · {taskLabels[task.phase]}
                  {task.estimated ? "（推测）" : ""} →
                </Button>
              ))}
          </div>
        )}
        <div className="workspace-tab-header">
          <ConnectionTabStrip
            tabs={displayTabs}
            groups={connectionGroups}
            activeTabId={activeTabId}
            renderTab={renderTab}
            onToggle={(id) =>
              setConnectionGroups((prev) =>
                prev.map((g) =>
                  g.id === id ? { ...g, collapsed: !g.collapsed } : g,
                ),
              )
            }
            onEdit={(group) => {
              setContextMenu(null);
              setGroupEditor({ groupId: group.id });
            }}
            onCreate={() => setGroupEditor({ tabId: activeTabId ?? undefined })}
            newTabShortcut={newTabShortcut}
            onNewTab={() => setServerPickerOpen(true)}
            onMove={moveToGroup}
          />
          {activeTabId && tabs.some(tab => tab.id === activeTabId) && (
            <>
              <div
                className="workspace-tab-actions"
                role="toolbar"
                aria-label="终端布局"
              >
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title="左右分屏"
                  aria-label="左右分屏"
                  onClick={() => splitTab(activeTabId, "row")}
                >
                  <IconSplitH />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title="上下分屏"
                  aria-label="上下分屏"
                  onClick={() => splitTab(activeTabId, "column")}
                >
                  <IconSplitV />
                </Button>
              </div>
              <span className="workspace-tab-divider" aria-hidden="true" />
            </>
          )}
          <Button variant="ghost" size="icon-sm" className="file-bookmarks-entry" aria-label="文件书签"
            aria-expanded={bookmarksOpen} title="文件书签" onClick={() => { setBookmarkError(""); setBookmarksOpen(open => !open); }}>
            <span aria-hidden="true">{bookmarks.length ? "★" : "☆"}</span>
          </Button>
          {bookmarksOpen && <FileBookmarks bookmarks={bookmarks} servers={servers} error={bookmarkError}
            onOpen={openBookmark}
            onRemove={bookmark => updateBookmarks(removeBookmark(bookmarks, bookmark.id))}
            onClose={() => setBookmarksOpen(false)}/>}
        </div>
        {detached.error && <p role="alert">独立窗口：{detached.error}</p>}
        {webPages.filter(p=>!hiddenTab(detached.entries,p.id)).map(page => detached.returnedPreviews[page.id]
          ? <ReopenedPreview key={page.id} id={detached.returnedPreviews[page.id]} page={page} active={page.id===activeTabId} onStatus={s=>detached.state(page.id,s)}/>
          : <WebPageView key={page.id} page={page} active={page.id === activeTabId}/>)}
        {tabs.length === 0 && webPages.length === 0 ? (
          <div className="welcome">
            <img src={logoUrl} alt="dssh" />
            <h2>dssh</h2>
            <p>
              稳定、好看的现代 SSH 客户端
              <br />
              支持终端内图片显示 · SFTP · 端口转发
            </p>
            <Button
              variant="default"
              size="sm"
              className="btn-primary"
              onClick={() => setFormTarget(undefined)}
            >
              ＋ 新建服务器
            </Button>
            {desktopFeatures && <Button variant="outline" size="sm" onClick={() => connect(LOCAL_SHELL)}>打开本地终端</Button>}
          </div>
        ) : (
          tabs.filter(t=>!hiddenTab(detached.entries,t.id)).map((t) => {
            const local = isLocalShell(t.panes[t.activePane].server);
            const activePaneBackend =
              backendIds[t.panes[t.activePane]?.id ?? ""] ?? null;
            const collaboration = t.id === activeTabId ? activeCollaboration : undefined;
            return (
              <div
                key={t.id}
                className="session-body"
                hidden={t.id !== activeTabId}
              >
                <div className="session-content">
                  <div
                    className="panes"
                    style={{
                      flexDirection: t.splitDir === "column" ? "column" : "row",
                    }}
                  >
                    {statusTask?.tabId === t.id && statusBoard && (
                      <TerminalTaskLayer
                        source={statusBoard}
                        project={statusTask.project}
                        hover={null}
                        opened={{ code: statusTask.code, seq: statusTask.seq }}
                        onClose={() => setStatusTask(null)}
                      />
                    )}
                    {t.panes.map((p, i) => (
                      <div
                        key={p.id}
                        className={`pane ${i === t.activePane ? "focused" : ""}`}
                        onClick={() => focusPane(t.id, i)}
                      >
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="pane-close"
                          title="关闭窗格"
                          onClick={(event) => {
                            event.stopPropagation();
                            closePane(t.id, i);
                          }}
                        >
                          <IconClose size={12} />
                        </Button>
                        <TerminalView
                          session={p}
                          active={t.id === activeTabId && i === t.activePane}
                          inputEnabled={terminalInputEnabled}
                          settings={settings}
                          onBackendReady={setBackendId}
                          onStateChange={(id,state)=>{setPaneState(id,state);detached.state(t.id,state);}}
                          onCwdChange={setPaneCwd}
                          taskLinks={paneTaskLinks(p)}
                          onOpenPage={openPage}
                        />
                      </div>
                    ))}
                  </div>
                </div>
                {!local && <MonitorBar
                  backendId={activePaneBackend}
                  detailsOpen={isViewOpen("monitor") && t.id === monitorTarget.tab?.id}
                  onDetailsToggle={() => toggleView("monitor")}
                  targetId={`monitor-dock-${t.id}-${panelLayout.monitor.side}`}
                  headerActions={isViewOpen("monitor") && t.id === monitorTarget.tab?.id ? renderPinButton("monitor", monitorTarget.pinned, monitorTarget.pane?.id) : undefined}
                  center={t.id === activeTabId && teamPluginEnabled && (serviceTeamsEnabled || hasTaskboardConfigured) ? <PaneMemberStatus
                    pane={t.panes[t.activePane]}
                    profile={collaboration}
                    board={statusBoard}
                    onOpenTask={task => setStatusTask(previous => ({ tabId: t.id, ...task, seq: (previous?.seq ?? 0) + 1 }))}
                    onOpenMember={member => {
                      setTeamFocus(previous => ({ paneId: t.panes[t.activePane].id, ...member, seq: (previous?.seq ?? 0) + 1 }));
                      openView("team");
                    }}
                  /> : undefined}
                />}
              </div>
            );
          })
        )}
      </main>
      {renderSideView("right")}
      {renderPageDock()}
      </div>
      {rail("right")}
      {pageMenu && (() => {
        const page = webPages.find(item => item.id === pageMenu.pageId);
        if (!page) return null;
        const saved = pageBookmark(page);
        return <PositionedMenu x={pageMenu.x} y={pageMenu.y} onClose={() => setPageMenu(null)} label="文件标签操作">
          {desktopFeatures && <MenuItem disabled={page.target.kind!=="url" && !page.server} onClick={()=>{detachTab(page.id);setPageMenu(null);}}>在新窗口打开</MenuItem>}
          <MenuItem onClick={() => { togglePageBookmark(page); setPageMenu(null); }}>{saved ? "取消收藏" : "收藏"}</MenuItem>
          <MenuItem onClick={() => { closePage(page.id); setPageMenu(null); }}>关闭标签</MenuItem>
        </PositionedMenu>;
      })()}
      {contextMenu && (
        <PositionedMenu
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
          label="标签操作"
        >
          {desktopFeatures && <MenuItem disabled={!canDetach(tabs.find(t=>t.id===contextMenu.tabId))} onClick={()=>{detachTab(contextMenu.tabId);setContextMenu(null);}}>在新窗口打开</MenuItem>}
          <MenuItem onClick={() => renameTab(contextMenu.tabId)}>
            重命名
          </MenuItem>
          <MenuItem onClick={() => duplicateTab(contextMenu.tabId)}>
            复制此会话
          </MenuItem>
          <span className="connection-menu-label">连接分组</span>
          <MenuItem
            onClick={() => {
              setGroupEditor({ tabId: contextMenu.tabId });
              setContextMenu(null);
            }}
          >
            加入新分组…
          </MenuItem>
          {connectionGroups.map((group) => (
            <MenuItem
              key={group.id}
              disabled={
                tabs.find((t) => t.id === contextMenu.tabId)?.groupId ===
                group.id
              }
              onClick={() => moveToGroup(contextMenu.tabId, group.id)}
            >
              移入：{group.name}
              <span
                className="connection-menu-dot"
                style={{ background: group.color }}
              />
            </MenuItem>
          ))}
          {tabs.find((t) => t.id === contextMenu.tabId)?.groupId && (
            <MenuItem onClick={() => moveToGroup(contextMenu.tabId)}>
              移出分组
            </MenuItem>
          )}
          <span className="connection-menu-label">关闭连接</span>
          <MenuItem onClick={() => closeOtherTabs(contextMenu.tabId)}>
            关闭其他
          </MenuItem>
          <MenuItem onClick={() => closeTabsToRight(contextMenu.tabId)}>
            关闭右侧
          </MenuItem>
          <MenuItem
            onClick={() => {
              closeTab(contextMenu.tabId);
              setContextMenu(null);
            }}
          >
            关闭标签
          </MenuItem>
        </PositionedMenu>
      )}
      {groupEditor && (
        <ConnectionGroupEditor
          key={groupEditor.groupId ?? "new"}
          group={connectionGroups.find((g) => g.id === groupEditor.groupId)}
          onSave={saveConnectionGroup}
          onCancel={() => setGroupEditor(null)}
          onUngroup={() => {
            if (groupEditor.groupId) dissolveGroup(groupEditor.groupId);
          }}
          onCloseGroup={() => {
            if (groupEditor.groupId) closeConnectionGroup(groupEditor.groupId);
          }}
        />
      )}
      {serverPickerOpen && (
        <AppDialog title="新建标签" onClose={() => setServerPickerOpen(false)}>
          <div
            ref={serverPickerRef}
            className="modal server-picker"
            aria-labelledby="server-picker-title"
            tabIndex={-1}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <h3 id="server-picker-title">新建标签</h3>
            {desktopFeatures && <Button variant="outline" className="server-picker-item" onClick={() => {
              connect(LOCAL_SHELL); setServerPickerOpen(false);
            }}><strong>本地终端</strong><span>在这台电脑上打开 shell</span></Button>}
            <p className="server-picker-hint">
              选择一个服务器建立新会话 · 最近使用优先
            </p>
            {servers.length === 0 ? (
              <div className="sidebar-empty">暂无服务器，请先添加服务器。</div>
            ) : (
              <div className="server-picker-list">
                {sortByRecentConnections(servers, recentIds).map((server) => (
                  <Button
                    variant="outline"
                    size="sm"
                    key={server.id}
                    className="server-picker-item"
                    onClick={() => {
                      connect(server);
                      setServerPickerOpen(false);
                    }}
                  >
                    <strong>{server.name}</strong>
                    <span>
                      {server.username}@{server.host}:{server.port}
                    </span>
                  </Button>
                ))}
              </div>
            )}
            <div className="form-actions">
              <Button
                variant="outline"
                size="sm"
                className="btn-secondary"
                onClick={() => setServerPickerOpen(false)}
              >
                取消（Esc）
              </Button>
            </div>
          </div>
        </AppDialog>
      )}
      {deleteTarget && (
        <AppDialog
          title="删除保存的连接"
          busy={deleteBusy}
          onClose={() => setDeleteTarget(null)}
        >
          <div className="modal">
            <h3>删除保存的连接？</h3>
            <p style={{ overflowWrap: "anywhere" }}>
              <strong>{deleteTarget.name}</strong>
              <br />
              {deleteTarget.username}@{deleteTarget.host}:{deleteTarget.port}
            </p>
            <p>删除后无法撤销，该连接已打开的会话也会关闭。</p>
            {deleteError && <p role="alert">{deleteError}</p>}
            <div className="form-actions">
              <Button
                autoFocus
                disabled={deleteBusy}
                onClick={() => setDeleteTarget(null)}
              >
                取消
              </Button>
              <Button
                variant="destructive"
                disabled={deleteBusy}
                onClick={confirmDeleteServer}
              >
                {deleteBusy ? "正在删除…" : "确认删除"}
              </Button>
            </div>
          </div>
        </AppDialog>
      )}
      {formTarget !== null && (
        <ServerForm
          initial={formTarget}
          defaultGroup={newServerGroup}
          onSubmit={submitServer}
          onCancel={() => setFormTarget(null)}
        />
      )}
      {showImport && (
        <ServerImport
          servers={servers}
          onImported={(server) =>
            setServers((prev) => [
              ...prev.filter((s) => s.id !== server.id),
              server,
            ])
          }
          onClose={() => setShowImport(false)}
        />
      )}
      {showSettings && (
        <SettingsModal
          teamPluginEnabled={teamPluginEnabled}
          collaborationSessions={tabs.flatMap(t=>t.panes.map(pane=>({pane,backendId:backendIds[pane.id]??""})))}
          servers={servers}
          settings={settings}
          onChange={updateSettings}
          onClose={() => setShowSettings(false)}
          onUpdateFound={appUpdate.presentOffer}
          onServersChanged={() => {
            setSidebarRevision((value) => value + 1);
            // 同步下载已替换磁盘上的 servers.json，重新加载内存列表
            loadServers()
              .then(setServers)
              .catch((e) => console.error("同步后刷新服务器列表失败:", e));
          }}
        />
      )}
      <UpdatePrompt
        state={appUpdate.prompt}
        onLater={appUpdate.dismiss}
        onInstall={() => void appUpdate.install()}
        onOpenRelease={appUpdate.openRelease}
      />
    </div>
  );
}
