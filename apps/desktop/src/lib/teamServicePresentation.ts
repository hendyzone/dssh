import { DESK_OFFLINE_LABEL, DESK_ONLINE_LABEL, liveStatus, normalizeHost, type AgentSession, type LiveStatus } from "./agentSessions";
import type { TeamAvatarStatus } from "./teamAvatar";
import type { TeamLive } from "./teamService";
import { isTeamDesk } from "./teamLead";
import type { TeamMember } from "./teamMembers";
import { ACTIVITY_VIEW, shownActivity } from "./memberActivity";

/** Only no_agent delegates status to the existing collector. Missing service data stays unknown. */
export function serviceMemberState(member: TeamMember, report: TeamLive | undefined, fallback?: AgentSession): AgentSession | undefined {
  if (report?.match === "no_agent") return fallback;
  const target = memberTaskTarget(fallback);
  const gone = report?.match === "gone";
  return {
    host: member.host, session: member.tmux.name, box: member.email, tool: "", project: target?.project ?? member.project,
    state: gone ? "gone" : report?.state ?? "unknown", stateDetail: report?.detail ?? "",
    stateSince: report?.since ? Date.parse(report.since) / 1000 || 0 : 0,
    hostOk: true, hostError: "", stale: report?.stale === true, seenAt: report?.at ? Date.parse(report.at) / 1000 || 0 : 0,
    taskCode: target?.code ?? "", taskStatus: "", worktree: member.workdir, branch: report?.branch ?? "", commitHash: "", commitTime: 0,
    commitSubject: "", dirty: 0, model: report?.model ?? "", lastLine: report?.last_line ?? "",
    ...(typeof report?.ctx_pct === "number" ? {contextPct: report.ctx_pct} : {}),
  };
}
export function serviceMemberStatus(member: TeamMember, report: TeamLive | undefined, fallback: AgentSession | undefined, now: number, lead: boolean, desk = isTeamDesk(member)): {session?: AgentSession; status: LiveStatus} {
  const session = serviceMemberState(member, report, fallback);
  return {session, status: liveStatus(session, now, 180, lead, desk)};
}
export function serviceMemberAvatar(member: TeamMember, report: TeamLive | undefined, fallback?: AgentSession, lead = false, desk = isTeamDesk(member)): TeamAvatarStatus {
  const session = serviceMemberState(member, report, fallback);
  const state = !session || session.stale || !session.hostOk ? "unknown" : session.state;
  const actState = report?.activity?.state ?? "";
  const fromActivity: Record<string, TeamAvatarStatus["state"]> = {
    working:"working",idle:"idle",stalled:"error",waiting_human:"blocked",offline:"unknown",
    background_running:"working",background_queued:"working",
  };
  let mapped = fromActivity[actState];
  if ((lead || desk) && (actState === "background_running" || actState === "background_queued")) {
    mapped = "idle";
  }
  const activity = !session?.stale ? mapped : undefined;
  const avatar: TeamAvatarStatus["state"] = activity ?? (state === "running" ? "working" : state === "idle" ? "idle"
    : state === "stuck" ? "error" : state === "waiting_input" || state === "input_pending" ? "blocked" : "unknown");
  const labels = {working:"工作中",idle:"空闲",error:"卡住",blocked:"等待处理",unknown:"待确认",done:"已完成"};
  // The activity (plan §3.4) drives the person when the service has one; otherwise the pane state.
  const shown = activity && report?.activity ? shownActivity(report.activity, lead || desk) : undefined;
  const label = !lead && desk
    ? (avatar === "unknown" ? DESK_OFFLINE_LABEL : DESK_ONLINE_LABEL)
    : (shown ? ACTIVITY_VIEW[shown].label : labels[avatar]);
  return {state:avatar,source:"program",label:`${label}（${report?.match === "no_agent" ? "看板状态" : "团队服务"}）`};
}

/** The collector's bound card of a session. The hand-written 「当前在做」 is never parsed for a card (dssh/T94). */
export function memberTaskTarget(session?: AgentSession): {project:string;code:string}|undefined {
  const valid=(value:string)=>/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value);
  if (session && !session.stale && session.hostOk && session.state !== "gone" && valid(session.project) && valid(session.taskCode))
    return {project:session.project,code:session.taskCode};
}
/** Collector has names, not tmux incarnation IDs: require host/name and reject ambiguity. */
export function memberTaskSession(member:TeamMember,sessions:AgentSession[]):AgentSession|undefined {
  let matches=sessions.filter(session=>session.session===member.tmux.name && normalizeHost(session.host)===normalizeHost(member.host));
  if(matches.length>1){const paths=matches.filter(session=>session.worktree===member.workdir);if(paths.length)matches=paths;}
  if(matches.length>1){const box=member.email.toLowerCase().split("@")[0];const boxes=matches.filter(session=>session.box.toLowerCase()===box);if(boxes.length)matches=boxes;}
  return matches.length===1?matches[0]:undefined;
}
