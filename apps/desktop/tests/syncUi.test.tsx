import { expect, it, vi } from "vitest";
import { collectSyncUi, restoreSyncUi, SFTP_SYNC_CWD_EVENT, SFTP_SYNC_CWD_KEY } from "../src/lib/syncUi";

const LEGACY_PANEL_SIDE = ["dssh", "panel-side"].join(".");
import { SIDE_VIEWS_EVENT, SIDE_VIEWS_KEY } from "../src/lib/sideViews";
import { PROJECT_ALIAS_EVENT, PROJECT_ALIAS_KEY } from "../src/lib/projectAlias";
import { LEAD_FOCUS_COLLAPSED_EVENT, LEAD_FOCUS_COLLAPSED_KEY } from "../src/lib/leadFocus";
import { defaultLookupSettings, loadLookupSettings, TASK_LOOKUP_KEY, TASK_LOOKUP_EVENT } from "../src/lib/taskLookup";

it("round-trips every task lookup preference and notifies mounted consumers", () => {
  const settings = { boardUrl:"http://board.test:8091/", terminalLinks:false, lockedProject:"demo",
    teamLocks:{[JSON.stringify(["service","https://team.example.invalid/api/v1","demo"])]:"demo"} };
  localStorage.setItem(TASK_LOOKUP_KEY, JSON.stringify(settings));
  const backup = collectSyncUi();
  localStorage.removeItem(TASK_LOOKUP_KEY);
  const listener = vi.fn();
  window.addEventListener(TASK_LOOKUP_EVENT, listener);
  restoreSyncUi(backup);
  expect(loadLookupSettings()).toEqual(settings);
  expect(listener).toHaveBeenCalledOnce();
  window.removeEventListener(TASK_LOOKUP_EVENT, listener);
});

it("exports valid task defaults and preserves local settings when older backups omit them", () => {
  expect(JSON.parse(collectSyncUi()[TASK_LOOKUP_KEY])).toEqual(defaultLookupSettings());
  const settings = {...defaultLookupSettings(),boardUrl:"https://board.test"};
  localStorage.setItem(TASK_LOOKUP_KEY,JSON.stringify(settings));
  restoreSyncUi({"dssh.sidebar.width":"320"});
  expect(loadLookupSettings()).toEqual(settings);
});

it("omits retired local AI settings and ignores them in older bundles", () => {
  localStorage.setItem("dssh.team-ai.v1","old-local-value");
  localStorage.setItem("dssh.team-ai.profiles.v1","old-local-profiles");
  const backup=collectSyncUi();
  expect(backup).not.toHaveProperty("dssh.team-ai.v1");
  expect(backup).not.toHaveProperty("dssh.team-ai.profiles.v1");
  restoreSyncUi({"dssh.team-ai.v1":"invalid-json", "dssh.team-ai.profiles.v1":"ignored", "dssh.sidebar.width":"320"});
  expect(localStorage.getItem("dssh.team-ai.v1")).toBe("old-local-value");
  expect(localStorage.getItem("dssh.team-ai.profiles.v1")).toBe("old-local-profiles");
  expect(localStorage.getItem("dssh.sidebar.width")).toBe("320");
});

it("exports only the supported UI preferences, never arbitrary local storage", () => {
  localStorage.setItem("unrelated-secret", "synthetic-secret");
  localStorage.setItem("dssh.sync.repository", "example/repo");
  localStorage.setItem(`${LEGACY_PANEL_SIDE}.tmux`, "left");
  const prefs = collectSyncUi();
  expect(prefs).not.toHaveProperty(`${LEGACY_PANEL_SIDE}.tmux`);
  expect(Object.keys(prefs).some((key) => key.startsWith(`${LEGACY_PANEL_SIDE}.`))).toBe(false);
  expect(JSON.parse(prefs["dssh.sidebar.tree-layout"])).toEqual({
    folders: [],
    order: {},
  });
  expect(prefs).not.toHaveProperty("unrelated-secret");
  expect(prefs).not.toHaveProperty("dssh.sync.repository");
});
it("restores layout preferences, notifies mounted consumers and rejects retired panel-side keys", () => {
  const listener = vi.fn();
  window.addEventListener(SIDE_VIEWS_EVENT, listener);
  restoreSyncUi({
    [SIDE_VIEWS_KEY]: JSON.stringify({ left: null, right: "sftp", lastLeft: "connections", lastRight: "sftp" }),
    "dssh.sidebar.width": "320",
  });
  expect(localStorage.getItem("dssh.sidebar.width")).toBe("320");
  expect(listener).toHaveBeenCalledTimes(1);
  window.removeEventListener(SIDE_VIEWS_EVENT, listener);
  expect(() => restoreSyncUi({ [`${LEGACY_PANEL_SIDE}.tmux`]: "left" })).toThrow();
  expect(localStorage.getItem(`${LEGACY_PANEL_SIDE}.tmux`)).toBeNull();
});
it("rejects an unknown backup key before changing local state", () => {
  localStorage.setItem("dssh.sidebar.width", "264");
  expect(() =>
    restoreSyncUi({ "dssh.sidebar.width": "500", untrusted: "value" }),
  ).toThrow();
  expect(localStorage.getItem("dssh.sidebar.width")).toBe("264");
});

it("includes team bindings and restores them with an immediate refresh notification", () => {
  const profiles=JSON.stringify({'["source","$1",123,"/repo"]':{project:"demo"}});
  localStorage.setItem("dssh.collaboration.v2",profiles);
  localStorage.setItem("dssh.team-connections.v1",JSON.stringify({member:"source"}));
  const values=collectSyncUi();
  expect(values["dssh.collaboration.v2"]).toBe(profiles);
  expect(values["dssh.team-connections.v1"]).toBe('{"member":"source"}');
  const listener=vi.fn();
  window.addEventListener("dssh-collaboration-changed",listener);
  restoreSyncUi({"dssh.collaboration.v2":"{}","dssh.team-connections.v1":"{}"});
  expect(localStorage.getItem("dssh.collaboration.v2")).toBe("{}");
  expect(listener).toHaveBeenCalledOnce();
  window.removeEventListener("dssh-collaboration-changed",listener);
});

it("drops retired manual project overrides when collecting and restoring old UI preferences",()=>{
 localStorage.setItem(TASK_LOOKUP_KEY,JSON.stringify({...defaultLookupSettings(),overrides:{"server:legacy":"old-project"}}));
 expect(JSON.parse(collectSyncUi()[TASK_LOOKUP_KEY])).not.toHaveProperty("overrides");
 restoreSyncUi({[TASK_LOOKUP_KEY]:JSON.stringify({...defaultLookupSettings(),overrides:{"tmux:legacy:lead":"old-project"}})});
 expect(JSON.parse(localStorage.getItem(TASK_LOOKUP_KEY)!)).not.toHaveProperty("overrides");
});

it("includes side views state in sync backup and notifies mounted consumers on restore", () => {
  const saved = JSON.stringify({ left: null, right: "sftp", lastLeft: "connections", lastRight: "sftp" });
  localStorage.setItem(SIDE_VIEWS_KEY, saved);
  const backup = collectSyncUi();
  expect(backup[SIDE_VIEWS_KEY]).toBe(saved);
  localStorage.removeItem(SIDE_VIEWS_KEY);
  const listener = vi.fn();
  window.addEventListener(SIDE_VIEWS_EVENT, listener);
  restoreSyncUi(backup);
  expect(localStorage.getItem(SIDE_VIEWS_KEY)).toBe(saved);
  expect(listener).toHaveBeenCalledOnce();
  window.removeEventListener(SIDE_VIEWS_EVENT, listener);
});

it("includes SFTP sync-cwd preference in sync backup (default false) and notifies on restore", () => {
  localStorage.removeItem(SFTP_SYNC_CWD_KEY);
  expect(collectSyncUi()[SFTP_SYNC_CWD_KEY]).toBe("false");
  localStorage.setItem(SFTP_SYNC_CWD_KEY, "true");
  const backup = collectSyncUi();
  expect(backup[SFTP_SYNC_CWD_KEY]).toBe("true");
  localStorage.removeItem(SFTP_SYNC_CWD_KEY);
  const listener = vi.fn();
  window.addEventListener(SFTP_SYNC_CWD_EVENT, listener);
  restoreSyncUi(backup);
  expect(localStorage.getItem(SFTP_SYNC_CWD_KEY)).toBe("true");
  expect(listener).toHaveBeenCalledOnce();
  window.removeEventListener(SFTP_SYNC_CWD_EVENT, listener);
});

it("includes project aliases in the UI sync table and notifies mounted consumers on restore", () => {
  const saved = JSON.stringify({ alpha: "阿尔法" });
  localStorage.setItem(PROJECT_ALIAS_KEY, saved);
  const backup = collectSyncUi();
  expect(backup[PROJECT_ALIAS_KEY]).toBe(saved);
  localStorage.removeItem(PROJECT_ALIAS_KEY);
  const listener = vi.fn();
  window.addEventListener(PROJECT_ALIAS_EVENT, listener);
  restoreSyncUi({ [PROJECT_ALIAS_KEY]: JSON.stringify({ beta: "贝塔" }) });
  expect(localStorage.getItem(PROJECT_ALIAS_KEY)).toBe(JSON.stringify({ beta: "贝塔" }));
  expect(listener).toHaveBeenCalledOnce();
  window.removeEventListener(PROJECT_ALIAS_EVENT, listener);
});

it("includes Lead Focus collapsed preference in sync backup (default false) and notifies on restore", () => {
  localStorage.removeItem(LEAD_FOCUS_COLLAPSED_KEY);
  expect(collectSyncUi()[LEAD_FOCUS_COLLAPSED_KEY]).toBe("false");
  localStorage.setItem(LEAD_FOCUS_COLLAPSED_KEY, "true");
  const backup = collectSyncUi();
  expect(backup[LEAD_FOCUS_COLLAPSED_KEY]).toBe("true");
  localStorage.removeItem(LEAD_FOCUS_COLLAPSED_KEY);
  const listener = vi.fn();
  window.addEventListener(LEAD_FOCUS_COLLAPSED_EVENT, listener);
  restoreSyncUi(backup);
  expect(localStorage.getItem(LEAD_FOCUS_COLLAPSED_KEY)).toBe("true");
  expect(listener).toHaveBeenCalledOnce();
  window.removeEventListener(LEAD_FOCUS_COLLAPSED_EVENT, listener);
});
