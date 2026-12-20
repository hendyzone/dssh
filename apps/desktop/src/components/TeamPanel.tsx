import { useEffect, useState, type ReactNode } from "react";
import { emptyProfile, type CollaborationProfile } from "../lib/collaboration";
import { useTeamService } from "../lib/teamService";
import type { SessionInfo } from "../types";
import TeamMembers, { type TeamNavigation } from "./TeamMembers";
import { Button } from "./ui/button";
import { IconClose } from "./Icons";
import "./Collaboration.css";
import TaskLookup from "./TaskLookup";
import LeadFocus from "./LeadFocus";
import type { OfficeSnapshot } from "../lib/teamOffice";
import { rosterTaskboardProject, teamLookupScope, type BoardSource, type ProjectReason, type TeamLookupScope } from "../lib/taskLookup";
import { paneTeamProject } from "../lib/tmuxGroups";
import { projectDisplayName, useProjectAliases } from "../lib/projectAlias";
import { restoreTeamWindowOnce } from "../lib/teamWindowSync";

export default function TeamPanel({sessionId, pane, profile, onLookupScopeChange, navigation, onClose, standaloneLookup = false, taskLookup, onOpenTaskDetail, officeSnapshot, officeVisible = true, onPopOut, onRoomOpenChange, focusMember, onFocused, teamWindowHost, headerActions}: {
  onLookupScopeChange?: (paneId:string,scope?:TeamLookupScope)=>void;
  sessionId: string; pane?: SessionInfo; profile?: CollaborationProfile; navigation: TeamNavigation; onClose: () => void;
  standaloneLookup?: boolean;
  taskLookup?: { source?: BoardSource; inferred?: { project: string; reason: ProjectReason } };
  onOpenTaskDetail?: (project: string, code: string) => void;
  onRoomOpenChange?: (open: boolean) => void;
  officeSnapshot?: OfficeSnapshot; officeVisible?: boolean; onPopOut?: () => Promise<void>;
  /** Member to locate (status bar): switches this pane's team to the member's project first. */
  focusMember?: {project: string; key: string; seq: number}; onFocused?: () => void;
  /** Set only by the app shell: enables publishing to (and restoring) the standalone team window. */
  teamWindowHost?: boolean;
  headerActions?: ReactNode;
}) {
  // At most once per app launch, and only for the real host instance: reopen a team window
  // left open last session (工作现场恢复). A module-level guard survives this panel being
  // toggled closed/open repeatedly without reopening a window the user explicitly closed.
  useEffect(() => { if (teamWindowHost) restoreTeamWindowOnce(); }, [teamWindowHost]);
  const service = useTeamService();
  const aliases = useProjectAliases();
  // Manual choice is per pane (tab): switching tabs must not lock another tab's project.
  const [selected, setSelected] = useState<Record<string, string>>({});
  const paneKey = pane?.id ?? "__global__";
  const project = paneTeamProject(pane, selected[paneKey], profile?.project, service);
  useEffect(()=>{
    if(focusMember && focusMember.project!==project && service.projects.includes(focusMember.project))
      setSelected(old=>({...old,[paneKey]:focusMember.project}));
  },[focusMember?.seq,focusMember?.project,project,paneKey]);
  // A local terminal is only a navigation destination; it never identifies this team.
  const lookupScope = teamLookupScope(service.url, project ?? profile?.project ?? "", pane?.server, profile);
  useEffect(()=>{if(!pane)return;onLookupScopeChange?.(pane.id,lookupScope);return()=>onLookupScopeChange?.(pane.id,undefined);},[pane?.id,lookupScope?.key,onLookupScopeChange]);
  const active = {...emptyProfile(), ...(profile?.project===project?profile:{}), enabled:true, membersEnabled:true, project:project??""};
  const projectName = project ? projectDisplayName(project, aliases, service) : "";
  const projectAliased = project ? !!aliases[project] : false;
  const teamSnapshot = project ? service.snapshots[project] : undefined;
  const focusRootProject = project ? rosterTaskboardProject(project, teamSnapshot?.boardProject) : "";
  const focusSelf = active.tmuxId ? { ...active, username: navigation.server.username } : undefined;
  return <aside className="workspace-panel collaboration-panel">
    <header data-panel-drag-handle tabIndex={0}><strong>团队{project ? ` · ${projectName}` : ""}{projectAliased && <small title={project}> {project}</small>}</strong><span className="panel-header-actions">{headerActions}<Button variant="ghost" size="icon-sm" aria-label="关闭团队" onClick={onClose}><IconClose/></Button></span></header>
    <div className="collaboration-content">
      {taskLookup?.source && (lookupScope || standaloneLookup) && onOpenTaskDetail && <TaskLookup source={taskLookup.source} inferred={taskLookup.inferred} teamScope={lookupScope} onOpenTaskDetail={onOpenTaskDetail}/>}
      {!service.url ? (profile?.enabled && profile.membersEnabled ?
        <TeamMembers sessionId={sessionId} profile={profile} navigation={navigation} board={taskLookup?.source}
          onOpenTaskDetail={onOpenTaskDetail}/> :
        !standaloneLookup && <p role="status">请在协作设置中配置团队服务。</p>) : !project ? <p role="status">请在团队服务设置中添加要订阅的项目。</p> : <>
        <label className="collaboration-field">团队项目<select value={project} onChange={event=>setSelected(old=>({...old,[paneKey]:event.target.value}))}>
          {service.projects.map(name=>{const shown=projectDisplayName(name,aliases,service);return <option key={name} value={name} title={shown!==name?name:undefined}>{shown}</option>;})}
        </select></label>
        {taskLookup?.source && <LeadFocus source={taskLookup.source} project={focusRootProject} members={teamSnapshot?.members ?? []} self={focusSelf} onOpenTaskDetail={onOpenTaskDetail}/>}
        <TeamMembers key={JSON.stringify([service.url,project])} sessionId={sessionId} profile={active} navigation={navigation} board={taskLookup?.source}
          officeSnapshot={officeSnapshot} officeVisible={officeVisible} onPopOut={onPopOut} onRoomOpenChange={onRoomOpenChange}
          focusMember={focusMember?.project===project ? focusMember : undefined} onFocused={onFocused} onOpenTaskDetail={onOpenTaskDetail} teamWindowHost={teamWindowHost}/>
      </>}
    </div>
  </aside>;
}
