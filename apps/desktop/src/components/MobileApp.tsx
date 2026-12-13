import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, ArrowLeft, ChevronRight, Pencil, Plus, Power, TerminalSquare, Trash2 } from "lucide-react";
import { confirmAction } from "../lib/confirm";
import { defaultSettings, deleteServer, loadServers, loadSettings, upsertServer } from "../store";
import {
  loadMobileFontSize,
  MAX_MOBILE_FONT_SIZE,
  MIN_MOBILE_FONT_SIZE,
  saveMobileFontSize,
} from "../lib/mobileTerminalFont";
import { applyTheme, getTheme } from "../themes";
import type { ServerEntry, SessionInfo } from "../types";
import type { TmuxSession } from "../lib/tmux";
import ServerForm from "./ServerForm";
import ConnectionDiagnosticsDialog from "./ConnectionDiagnosticsDialog";
import MobileSync from "./MobileSync";
import TerminalView from "./TerminalView";
import TmuxPanel from "./TmuxPanel";
import { Button } from "./ui/button";
import { useMobileUpdate } from "./MobileUpdate";
import "./MobileApp.css";

const defaultFontSize = defaultSettings().fontSize;
const fontSizes = Array.from(
  { length: MAX_MOBILE_FONT_SIZE - MIN_MOBILE_FONT_SIZE + 1 },
  (_, index) => MIN_MOBILE_FONT_SIZE + index,
);

export default function MobileApp() {
  const [servers, setServers] = useState<ServerEntry[]>([]);
  const [form, setForm] = useState<ServerEntry | "new" | null>(null);
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [backend, setBackend] = useState<{ pane: string; id: string | null }>();
  const [page, setPage] = useState<"connections" | "terminal" | "tmux">("connections");
  const [settings, setSettings] = useState(() => {
    const previous = loadSettings();
    return { ...previous, fontSize: loadMobileFontSize(previous.fontSize, defaultFontSize) };
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [diagnosingServer, setDiagnosingServer] = useState<ServerEntry | null>(null);
  const [logsOpen, setLogsOpen] = useState(false);
  const deleting = useRef(false);
  const { check: checkForUpdate, banner: updateBanner } = useMobileUpdate();
  const pullStart = useRef<{ x: number; y: number }>();
  const changeFontSize = (fontSize: number) => {
    saveMobileFontSize(fontSize);
    setSettings((previous) => previous.fontSize === fontSize ? previous : { ...previous, fontSize });
  };

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.platform = "android";
    const viewport = window.visualViewport;
    const update = () => {
      root.style.setProperty("--android-height", `${viewport?.height ?? window.innerHeight}px`);
      root.style.setProperty("--android-top", `${viewport?.offsetTop ?? 0}px`);
    };
    update();
    window.addEventListener("resize", update);
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    return () => {
      delete root.dataset.platform;
      root.style.removeProperty("--android-height");
      root.style.removeProperty("--android-top");
      window.removeEventListener("resize", update);
      viewport?.removeEventListener("resize", update);
      viewport?.removeEventListener("scroll", update);
    };
  }, []);

  useEffect(() => {
    applyTheme(getTheme(settings.themeId));
  }, [settings.themeId]);

  useEffect(() => {
    let disposed = false;
    void loadServers().then((records) => {
      if (!disposed) setServers(records);
    }).catch((reason) => {
      if (!disposed) setError(`读取连接失败：${String(reason)}`);
    }).finally(() => {
      if (!disposed) setLoading(false);
    });
    return () => { disposed = true; };
  }, []);

  const connect = (server: ServerEntry, tmux?: TmuxSession) => {
    if (session?.server.id !== server.id || (tmux &&
      (session.tmux?.id !== tmux.id || session.tmux.created !== tmux.created))) {
      setSession({
        id: crypto.randomUUID(),
        server,
        tmux: tmux && { id: tmux.id, name: tmux.name, created: tmux.created },
      });
    }
    setPage("terminal");
  };

  const disconnect = () => {
    setSession(null);
    setPage("connections");
  };

  const submit = async (record: ServerEntry, password?: string, passphrase?: string) => {
    const saved = await upsertServer(record, password, passphrase);
    setServers((previous) => previous.some((server) => server.id === saved.id)
      ? previous.map((server) => server.id === saved.id ? saved : server)
      : [...previous, saved]);
    setForm(null);
    if (form === "new") connect(saved);
    else if (session?.server.id === saved.id) setSession(null);
  };

  const remove = async (server: ServerEntry) => {
    if (deleting.current) return;
    deleting.current = true;
    try {
      if (!(await confirmAction(`删除连接「${server.name}」？`))) return;
      await deleteServer(server.id);
      if (session?.server.id === server.id) disconnect();
      setServers((previous) => previous.filter((item) => item.id !== server.id));
    } catch (reason) {
      setError(`删除连接失败：${String(reason)}`);
    } finally {
      deleting.current = false;
    }
  };

  const onBackendReady = useCallback((pane: string, id: string | null) => {
    setBackend((previous) => (id || previous?.pane === pane) ? { pane, id } : previous);
  }, []);
  const sessionId = backend && backend.pane === session?.id ? backend.id : null;
  const groups = new Map<string, ServerEntry[]>();
  for (const server of servers) {
    const group = server.group || "";
    const entries = groups.get(group) ?? [];
    if (!groups.has(group)) groups.set(group, entries);
    entries.push(server);
  }

  return (
    <main className="mobile-app">
      {page === "connections" && (
        <section className="mobile-connections">
          <header className="mobile-connections-header">
            <div className="mobile-connections-title">
              <TerminalSquare size={23} aria-hidden="true" />
              <h1>连接</h1>
            </div>
            <div className="mobile-sync-actions">
              <MobileSync disabled={loading || deleting.current} hasConnections={servers.length > 0}
                onDownloaded={async () => {
                  setServers(await loadServers());
                  setError("");
                  setSession(null);
                }} />
              <Button type="button" className="mobile-add-server" disabled={loading} onClick={() => setForm("new")}>
                <Plus size={18} aria-hidden="true" /> 新建
              </Button>
            </div>
          </header>
          <div
            className="mobile-connections-list"
            onTouchStart={(event) => {
              const touch = event.touches[0];
              pullStart.current = event.touches.length === 1 && event.currentTarget.scrollTop <= 0
                ? { x: touch.clientX, y: touch.clientY }
                : undefined;
            }}
            onTouchCancel={() => { pullStart.current = undefined; }}
            onTouchEnd={(event) => {
              const start = pullStart.current;
              pullStart.current = undefined;
              const touch = event.changedTouches[0];
              if (!start || !touch || event.touches.length || event.currentTarget.scrollTop > 0) return;
              const vertical = touch.clientY - start.y;
              if (vertical >= 72 && vertical > Math.abs(touch.clientX - start.x)) {
                void checkForUpdate();
              }
            }}
          >
            {updateBanner}
            {error && <p className="mobile-error" role="alert">{error}</p>}
            {loading && <p role="status">读取连接中…</p>}
            {!loading && !error && !servers.length && <p className="mobile-empty">暂无连接</p>}
            {[...groups].map(([group, entries]) => (
              <section key={group} className="mobile-server-group">
                {(group || groups.size > 1) && <h2>{group || "未分组"}</h2>}
                {entries.map((server) => (
                  <div key={server.id} className="mobile-server-row">
                    <button type="button" className="mobile-server-open" onClick={() => connect(server)}>
                      <TerminalSquare size={18} aria-hidden="true" />
                      <span>{server.name}</span>
                      <ChevronRight size={16} aria-hidden="true" />
                    </button>
                    <button type="button" aria-label={`诊断 ${server.name}`} onClick={() => setDiagnosingServer(server)}>
                      <Activity size={16} aria-hidden="true" />
                    </button>
                    <button type="button" aria-label={`编辑 ${server.name}`} onClick={() => setForm(server)}>
                      <Pencil size={16} aria-hidden="true" />
                    </button>
                    <button type="button" aria-label={`删除 ${server.name}`} onClick={() => void remove(server)}>
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </section>
            ))}
          </div>
          <div className="mobile-font-setting">
            <label htmlFor="mobile-terminal-font-size">终端字号</label>
            <div className="mobile-font-controls">
              <select id="mobile-terminal-font-size" value={settings.fontSize}
                onChange={(event) => changeFontSize(Number(event.target.value))}>
                {fontSizes.map((size) => <option key={size} value={size}>{size} px</option>)}
              </select>
              <Button type="button" variant="outline" size="sm" onClick={() => changeFontSize(defaultFontSize)}>
                恢复默认字号
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={() => setLogsOpen(true)}>
                诊断日志
              </Button>
            </div>
          </div>
        </section>
      )}
      {session && (
        <section className="mobile-session" hidden={page !== "terminal"}>
          <header className="mobile-session-header">
            <button type="button" aria-label="返回连接" onClick={() => setPage("connections")}>
              <ArrowLeft size={21} aria-hidden="true" />
            </button>
            <h1>{session.server.name}{session.tmux ? ` · ${session.tmux.name}` : ""}</h1>
            <button type="button" disabled={!sessionId} onClick={() => setPage("tmux")}>tmux</button>
            <button type="button" className="mobile-disconnect" aria-label="断开连接" onClick={disconnect}>
              <Power size={18} aria-hidden="true" />
            </button>
          </header>
          <TerminalView
            key={session.id}
            session={session}
            mobile
            active={page === "terminal"}
            settings={settings}
            onMobileFontSizeChange={changeFontSize}
            onBackendReady={onBackendReady}
          />
        </section>
      )}
      {session && page === "tmux" && (
        <section className="mobile-tmux-page">
          <TmuxPanel
            mobile
            sessionId={sessionId ?? ""}
            attachedId={session.tmux?.id}
            onClose={() => setPage("terminal")}
            onAttach={(remote) => connect(session.server, remote)}
          />
        </section>
      )}
      {form && (
        <ServerForm
          initial={form === "new" ? undefined : form}
          onSubmit={submit}
          onCancel={() => setForm(null)}
        />
      )}
      {diagnosingServer && (
        <ConnectionDiagnosticsDialog
          server={diagnosingServer}
          onClose={() => setDiagnosingServer(null)}
        />
      )}
      {logsOpen && (
        <ConnectionDiagnosticsDialog
          onClose={() => setLogsOpen(false)}
        />
      )}
    </main>
  );
}
