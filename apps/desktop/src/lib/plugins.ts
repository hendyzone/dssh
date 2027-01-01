import type { AppSettings, PluginId } from "../types";
import { COLLABORATION_KEY } from "./collaboration";
import type { PanelId } from "./sidePanelLayout";
import { parsePagePanelUrl } from "./pagePanel";

export const BUILTIN_PLUGINS = [
  { id: "team", name: "团队协作", summary: "成员终端、任务看板、像素冒险团与邮件协作",
    panels: ["team", "page", "adventure", "collaboration"] },
  { id: "quota", name: "AI 模型额度", summary: "远端服务器 AI 工具用量与额度统计",
    panels: ["quota"] },
  { id: "imagePreview", name: "图片预览", summary: "悬停或点击终端里的图片编号与图片路径查看原图", panels: [] },
] as const;

function nonempty(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export function hasLegacyTeamConfig(storage?: Pick<Storage, "getItem">): boolean {
  const read = (key: string) => {
    try { return JSON.parse((storage ?? localStorage).getItem(key) ?? "null"); }
    catch { return null; }
  };
  const team = read("dssh.team-service.config.v1");
  if (nonempty(team?.url) || (Array.isArray(team?.projects) && team.projects.length > 0)) return true;
  const lookup = read("dssh.task-lookup.v1");
  if (nonempty(lookup?.boardUrl) || nonempty(lookup?.lockedProject)) return true;

  const profiles = read(COLLABORATION_KEY);
  return Boolean(profiles && typeof profiles === "object" && !Array.isArray(profiles) &&
    Object.values(profiles).some(value => {
      const profile = value as Record<string, unknown> | null;
      return profile?.enabled === true ||
        ["taskboardUrl", "mailctlPath", "workdir"].some(key => nonempty(profile?.[key]));
    }));
}

export function isPluginEnabled(
  settings: Pick<AppSettings, "plugins"> | undefined,
  id: PluginId,
  hint?: { hasActiveTeamRuntime?: boolean },
): boolean {
  const explicit = settings?.plugins?.[id];
  if (typeof explicit === "boolean") return explicit;
  if (id === "imagePreview") return true;
  return id === "team" && (Boolean(hint?.hasActiveTeamRuntime) || hasLegacyTeamConfig());
}

export function enabledPanelIds(
  flags: Partial<Record<PluginId, boolean>>,
  pagePanelUrl?: string,
): Set<PanelId> {
  const ids = new Set<PanelId>(["connections", "sftp", "tmux", "forward", "tasks", "changes", "monitor"]);
  for (const { id, panels } of BUILTIN_PLUGINS) {
    if (flags[id]) for (const panel of panels) ids.add(panel);
  }
  if (!parsePagePanelUrl(pagePanelUrl)) ids.delete("page");
  return ids;
}

export function setPluginEnabled(settings: AppSettings, id: PluginId, enabled: boolean): AppSettings {
  return { ...settings, plugins: { ...settings.plugins, [id]: enabled } };
}
