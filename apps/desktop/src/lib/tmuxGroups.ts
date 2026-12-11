import { deskProject, isDeskSession } from "./teamLead";

export { deskProject, isDeskSession } from "./teamLead";

export const WORKER_GROUP = "Workers";
export const LEAD_GROUP = "Leads";

// Match worker tokens, not arbitrary project names containing "work".
const WORKER_TOKEN = /(?:^|[-_])(?:cw\d+[a-z]*|worker\d*[a-z]*)(?=$|[-_])/i;
// Machine segment of `worker-<project>-<machine>-<tool>`: cw1, cw1c, cw3b, dev, devc.
const MACHINE_SEGMENT = /^(?:cw\d+[a-z]*|dev[a-z]?)$/i;
const WORKER_SEGMENT = /^worker\d*[a-z]*$/i;

export interface TmuxSessionGroup {
  /** Top-level folder: manual group, "Leads", "Workers" or "" (ungrouped). */
  group: string;
  /** Project sub-folder inside Workers; "" when there is none. */
  subgroup: string;
  /** Compact card label (full name stays available as a tooltip). */
  display: string;
}

export const isLeadSession = (name: string) => /-lead$/i.test(name) || /^lead-/i.test(name);
export const isWorkerSession = (name: string) => WORKER_TOKEN.test(name);

/** Project of a worker session name, or "" when it cannot be told apart from the machine/tool. */
export function workerProject(name: string): string {
  let parts = name.split("-").filter(Boolean);
  if (parts.length && WORKER_SEGMENT.test(parts[0])) parts = parts.slice(1);
  const machine = parts.findIndex((part, index) => index > 0 && (MACHINE_SEGMENT.test(part) || WORKER_SEGMENT.test(part)));
  if (machine > 0) return parts.slice(0, machine).join("-");
  if (parts.some((part) => MACHINE_SEGMENT.test(part))) return "";
  // No machine segment (worker-smart-table-camera-claude): drop the tool and the role.
  if (parts.length >= 3) return parts.slice(0, -2).join("-");
  if (parts.length === 2) return parts[0];
  return "";
}

export function workerDisplayName(name: string, project: string): string {
  const prefix = `worker-${project}-`;
  return project && name.length > prefix.length && name.toLowerCase().startsWith(prefix.toLowerCase())
    ? name.slice(prefix.length)
    : name;
}

/** Project slug of a Lead session (`<project>-lead`, or legacy `lead-<project>`); matches the Workers sub-folder name. */
export function leadProject(name: string): string {
  return name.replace(/-lead$/i, "").replace(/^lead-/i, "");
}

/**
 * Manual group wins; then `*-lead` / `lead-*` / `*-desk` → Leads (shown as the project slug or `<project> 前台`);
 * then worker tokens → Workers, split into project sub-folders.
 */
export function classifyTmuxSession(name: string, manualGroup?: string): TmuxSessionGroup {
  const group = manualGroup || (isLeadSession(name) || isDeskSession(name) ? LEAD_GROUP : isWorkerSession(name) ? WORKER_GROUP : "");
  if (group === LEAD_GROUP) {
    if (isLeadSession(name)) return { group, subgroup: "", display: leadProject(name) || name };
    if (isDeskSession(name)) {
      const project = deskProject(name);
      return { group, subgroup: "", display: project ? `${project} 前台` : name };
    }
  }
  if (group !== WORKER_GROUP) return { group, subgroup: "", display: name };
  const subgroup = workerProject(name);
  return { group, subgroup, display: workerDisplayName(name, subgroup) };
}

export interface SortableTmuxSession {
  id: string;
  name: string;
  order?: number;
}

const baseSessionOrder = (a: SortableTmuxSession, b: SortableTmuxSession) =>
  (a.order ?? Number(a.id.slice(1))) - (b.order ?? Number(b.id.slice(1))) || Number(a.id.slice(1)) - Number(b.id.slice(1));

/**
 * Sort sessions inside one top-level tmux folder: keeps remote `order` / tmux id order,
 * except inside `Leads` where `*-desk` sessions immediately follow their matching project's Lead.
 */
export function sortTmuxGroupSessions<T extends SortableTmuxSession>(group: string, sessions: readonly T[]): T[] {
  const ordered = [...sessions].sort(baseSessionOrder);
  if (group !== LEAD_GROUP) return ordered;
  const desksByProject = new Map<string, T[]>();
  const lastLeadIndex = new Map<string, number>();
  ordered.forEach((session, index) => {
    if (isLeadSession(session.name)) {
      const project = leadProject(session.name).toLowerCase();
      if (project) lastLeadIndex.set(project, index);
    } else if (isDeskSession(session.name)) {
      const project = deskProject(session.name).toLowerCase();
      if (!project) return;
      const list = desksByProject.get(project) ?? [];
      list.push(session);
      desksByProject.set(project, list);
    }
  });
  const attached = new Set<T>();
  for (const [project, desks] of desksByProject) {
    if (lastLeadIndex.has(project)) for (const desk of desks) attached.add(desk);
  }
  if (!attached.size) return ordered;
  const result: T[] = [];
  ordered.forEach((session, index) => {
    if (attached.has(session)) return;
    result.push(session);
    if (isLeadSession(session.name)) {
      const project = leadProject(session.name).toLowerCase();
      if (lastLeadIndex.get(project) === index) {
        const desks = desksByProject.get(project);
        if (desks) result.push(...desks);
      }
    }
  });
  return result;
}

/** Manual folders alphabetically, then Leads, then Workers, ungrouped last. */
export function compareTmuxGroups(a: string, b: string): number {
  const rank = (group: string) => (!group ? 3 : group === WORKER_GROUP ? 2 : group === LEAD_GROUP ? 1 : 0);
  return rank(a) - rank(b) || a.localeCompare(b);
}

/** Key used in the collapsed-folder set for a Workers project sub-folder. */
export const workerSubgroupKey = (project: string) => `${WORKER_GROUP}\u0000${project}`;

export interface PaneRosterMember { project: string; host?: string; port?: number; username?: string; tmux: { id: string; created: number; name?: string } }
export interface PaneTeamService {
  projects: string[];
  snapshots: Record<string, { members: PaneRosterMember[] } | undefined>;
}

/**
 * The team a pane belongs to, in priority order (each candidate must be a subscribed project):
 * the project chosen in this pane → a Lead tmux session's project → a roster member's tmux
 * identity → the collaboration profile → the first subscribed project.
 *
 * The selection is keyed by pane id by the caller, so two tabs never share a manual choice.
 */
export function paneTeamProject(
  pane: ProjectPane | undefined,
  selected: string | undefined,
  profileProject: string | undefined,
  service: PaneTeamService,
): string | undefined {
  const projects = service.projects ?? [];
  const usable = (project: string | undefined): project is string => !!project && projects.includes(project);
  if (usable(selected)) return selected;
  const matched = sessionTeamProject(pane, service);
  if (matched) return matched;
  if (usable(profileProject)) return profileProject;
  return projects[0];
}

type ProjectPane = { server?: {host:string;port:number;username:string}; tmux?: {id:string;created:number;name:string} };
interface RosterService<M extends PaneRosterMember> { projects: string[]; snapshots: Record<string, { members: M[] } | undefined> }

/**
 * Roster members whose tmux incarnation is this pane: endpoint + tmux id/created first; only when
 * nothing matches that strictly, the same tmux id/created under the same session name.
 */
function paneRosterMatches<M extends PaneRosterMember>(pane: ProjectPane | undefined, service: RosterService<M>): { project: string; member: M }[] {
  if (!pane?.tmux) return [];
  const tmux = pane.tmux;
  const endpoint = pane.server;
  const collect = (test: (member: M) => boolean) => [...new Set(service.projects)].flatMap(project =>
    (service.snapshots[project]?.members ?? []).filter(member => member.project === project && test(member)).map(member => ({ project, member })));
  const strict = collect(member => member.tmux.id === tmux.id && member.tmux.created === tmux.created &&
    !!endpoint && member.host?.trim().toLowerCase() === endpoint.host.trim().toLowerCase() &&
    member.port === endpoint.port && member.username === endpoint.username);
  if (strict.length) return strict;
  return collect(member => member.tmux.name === tmux.name && member.tmux.id === tmux.id && member.tmux.created === tmux.created);
}

/** Strict shared identity mapping; UI selection/fallback belongs to the caller. */
export function sessionTeamProject(pane: ProjectPane | undefined, service: PaneTeamService): string | undefined {
  if (!pane?.tmux) return;
  if (isLeadSession(pane.tmux.name) || isDeskSession(pane.tmux.name)) {
    const project = isLeadSession(pane.tmux.name) ? leadProject(pane.tmux.name) : deskProject(pane.tmux.name);
    if (service.projects.includes(project) && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(project)) return project;
  }
  const unique = [...new Set(paneRosterMatches(pane, service).map(match => match.project))];
  return unique.length === 1 ? unique[0] : undefined;
}

/**
 * The roster member this pane is, by the same identity mapping as {@link sessionTeamProject}
 * (team panel follow and pixel office). Ambiguous or unmatched panes have no member.
 */
export function sessionTeamMember<M extends PaneRosterMember>(pane: ProjectPane | undefined, service: RosterService<M>): { project: string; member: M } | undefined {
  const matches = paneRosterMatches(pane, service);
  return matches.length === 1 ? matches[0] : undefined;
}
