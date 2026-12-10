import type { TeamMember } from "./teamMembers";

export type LeadPanelSelf = { tmuxId: string; tmuxCreated: number; workdir: string; username: string };

const DESK_SESSION_RE = /-desk$/i;
const DESK_ROLE_RE = /^(?:前台|desk\b)/i;

/** 前台会话名：`<项目>-desk`。 */
export const isDeskSession = (name: string): boolean => DESK_SESSION_RE.test(name.trim());

/** 从 `<项目>-desk` 提取项目 slug（仿 `leadProject`）。 */
export function deskProject(name: string): string {
  return name.trim().replace(DESK_SESSION_RE, "");
}

/** 前台成员：role trim 后以「前台」或词边界「desk」开头，或 tmux 会话名满足 `isDeskSession`。 */
export function isTeamDesk(m: Pick<TeamMember, "role" | "tmux">): boolean {
  if (DESK_ROLE_RE.test((m.role ?? "").trim())) return true;
  const tmuxName = (m.tmux?.name ?? "").trim();
  return !!tmuxName && isDeskSession(tmuxName);
}

/** 同项目名单里的第一个前台成员。 */
export function findProjectDesk<M extends Pick<TeamMember, "project" | "role" | "tmux">>(
  members: readonly M[],
  project: string,
): M | undefined {
  if (!project) return undefined;
  return members.find((m) => m.project === project && isTeamDesk(m));
}

/** Lead: role 「Lead…」、tmux 名或邮箱本地部分以 -lead 结尾、或即团队面板绑定的 tmux 会话（排除前台）。 */
export function isTeamLead(
  m: Pick<TeamMember, "role" | "tmux" | "email" | "workdir" | "username">,
  self?: LeadPanelSelf,
): boolean {
  if (isTeamDesk(m)) return false;
  if (/^lead\b/i.test((m.role ?? "").trim())) return true;
  const tmuxName = (m.tmux?.name ?? "").trim();
  if (tmuxName && /-lead$/i.test(tmuxName)) return true;
  const local = (m.email ?? "").split("@")[0]?.trim() ?? "";
  if (local && /-lead$/i.test(local)) return true;
  return !!self
    && m.tmux.id === self.tmuxId
    && m.tmux.created === self.tmuxCreated
    && m.workdir === self.workdir
    && m.username === self.username;
}
