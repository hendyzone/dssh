import {presentTeamRow,teamLeadStatus,teamMemberStatus,memberDoingTasks} from "../lib/teamPanelStatus";
import {findProjectDesk,isTeamDesk} from "../lib/teamLead";
import TeamServiceAi from "./TeamServiceAi";
import {serviceAi} from "../lib/serviceAi";
import type { TeamLive } from "../lib/teamService";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {AppWindow,ExternalLink,Plus,RefreshCw} from "lucide-react";
import {type CollaborationProfile} from "../lib/collaboration";
import {memberConnection,memberKey,type TeamMember} from "../lib/teamMembers";
import {memberDisplay} from "../lib/memberDisplay";
import type {TeamNavigation} from "./TeamMembers";
import {Button} from "./ui/button";
import {loadTaskLightMembers, type BoardSource, type TaskLightMember} from "../lib/taskLookup";
import TaskLightMembers from "./TaskLightMembers";
import {STATUS_GROUPS,ago,briefKey,isLeadMember,liveSnapshot,rankMembers,summarizeTeam,useAgentSessions,type LiveSessions,type LiveStatus,type StatusGroup} from "../lib/agentSessions";
import TeamLiveSummary from "./TeamLiveSummary";
import TeamOffice from "./TeamOffice";
import type { OfficeSnapshot } from "../lib/teamOffice";



/** Groups rendered as one compact row per member; everything else gets a full card. */
const COMPACT_GROUPS:ReadonlySet<StatusGroup>=new Set(["lead","available","other","rosterUnknown"]);
const FILTER_KEYS:readonly StatusGroup[]=["attention","waitLead","available"];
/** Lead rows (front-desk) stay above workers when present; Lead itself stays in the compact header. */
const GROUP_ORDER:readonly {key:StatusGroup;label:string;title?:string}[]=[
  ...STATUS_GROUPS,
];

const taskTargetKey = (project: string, code: string) => `${project}/${code}`;

function useTaskLightMembers(board: BoardSource | undefined, targets: { project: string; code: string }[]): Record<string, TaskLightMember[]> {
  const unique = useMemo(() => {
    const map = new Map<string, { project: string; code: string }>();
    for (const t of targets) {
      if (t.project && t.code) map.set(taskTargetKey(t.project, t.code), t);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [targets]);
  const signature = board ? `${board.key}|${unique.map(([k]) => k).join(",")}` : "";
  const [byTask, setByTask] = useState<Record<string, TaskLightMember[]>>({});
  useEffect(() => {
    if (!board || !unique.length) { setByTask({}); return; }
    let alive = true;
    void Promise.all(unique.map(async ([key, t]) => [key, await loadTaskLightMembers(board, t.project, t.code)] as const))
      .then(entries => { if (alive) setByTask(Object.fromEntries(entries)); })
      .catch(() => { if (alive) setByTask({}); });
    return () => { alive = false; };
  }, [signature]);
  return byTask;
}

/** `live`: the panel's shared collector data (so the merged view shows one snapshot); polled here when omitted. */
export default function TeamDynamics({sessionId,profile,navigation,members:rosterMembers,board,live:shared,
  serviceLive,serviceAi:aiMap={},aiEnabled,serviceIdentity="",onRefresh,onAddMember,disabled,more,addForm,renderMemberAdmin,pinnedKeys,officeSnapshot,officeVisible=true,onPopOut,onRoomOpenChange,focusMember,onFocused,onOpenTaskDetail,onOpenWindow}:{
  sessionId:string;profile:CollaborationProfile;navigation:TeamNavigation;members:TeamMember[];onUpdated:()=>Promise<void>;board?:BoardSource;live?:LiveSessions;
  serviceLive?:Record<string,TeamLive>;
  serviceAi?:Record<string,unknown>; aiEnabled?:boolean|null; serviceIdentity?:string;
  /** Shell actions owned by TeamMembers: the merged view keeps one toolbar row. */
  onRefresh?:()=>void;onAddMember?:()=>void;disabled?:boolean;more?:ReactNode;addForm?:ReactNode;
  /** Opens (or focuses) this panel in its own window; hidden when absent, so the window's own copy never shows it. */
  onOpenWindow?:()=>void;
  /** Management block (notes, connection, edit/update/remove) owned by TeamMembers, placed in each member's details. */
  renderMemberAdmin?:(member:TeamMember)=>ReactNode;
  /** Rows that must stay expanded while the shell is editing them (notes editor / terminal update). */
  pinnedKeys?:string[];
  /** Pixel room, shared by the team panel and the collaboration panel. */
  officeSnapshot?:OfficeSnapshot; officeVisible?:boolean; onPopOut?:()=>Promise<void>;
  onRoomOpenChange?:(open:boolean)=>void;
  /** Locate this member (status bar click): unfold its group and row, scroll it into view and focus it. */
  focusMember?:{key:string;seq:number}; onFocused?:()=>void;
  onOpenTaskDetail?:(project:string,code:string)=>void;
}){
  const self={...profile,username:navigation.server.username};
  const isLead=(m:TeamMember)=>isLeadMember(m,self);
  const isDesk=(m:TeamMember)=>!isLead(m)&&isTeamDesk(m);
  const members=rosterMembers.filter(m=>!isLead(m));      // Worker and front-desk rows feed the shared live collector.
  const workers=members.filter(m=>!isDesk(m));
  const own=useAgentSessions(shared?undefined:board,members);
  const live=shared??own;
  const snapshot=liveSnapshot(live);
  const leadMember=rosterMembers.find(isLead);
  const deskMember=leadMember?findProjectDesk(rosterMembers,leadMember.project||profile.project):undefined;
  const hasServiceStatus=serviceLive !== undefined && members.some(member=>serviceLive[memberKey(member)]?.match!=="no_agent");
  const ranked=rankMembers(members,snapshot,isLead,isDesk).map(row=>presentTeamRow(row,serviceLive,live,isLead(row.member)))
    .sort((a,b)=>a.status.rank-b.status.rank||a.index-b.index);
  const taskTargets = useMemo(() => ranked.flatMap(({ member: m, session }) => {
    if (isDesk(m)) return [];
    const doing = memberDoingTasks(m, live);
    if (doing.length) return doing.map(t => ({ project: t.project, code: t.code }));
    if (serviceLive === undefined && session?.project && session?.taskCode) return [{ project: session.project, code: session.taskCode }];
    return [];
  }), [ranked, live, serviceLive]);
  const lightByTask = useTaskLightMembers(board, taskTargets);
  const pinned=new Set(pinnedKeys??[]);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  // Filter and group folding are view state only: never persisted, reset on a new session/panel.
  const [filter,setFilter]=useState<StatusGroup>();
  const [openGroups,setOpenGroups]=useState<Record<string,boolean>>({});
  // Per-member expansion, keyed by memberKey: a member moving to another group keeps its state.
  const [openMembers,setOpenMembers]=useState<Record<string,boolean>>({});
  const [roomOpen,setRoomOpen]=useState(false);
  const [officeError,setOfficeError]=useState("");
  const running=useRef(false);
  const alive=useRef(true);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const connection=(member:TeamMember)=>{
    const sessions=[...(navigation.sessions??[]),{pane:{server:navigation.server},backendId:sessionId}];
    return memberConnection(member,navigation.servers,sessions);
  };
  const perform=async(action:()=>Promise<unknown>)=>{
    if(running.current)return;
    running.current=true;setBusy(true);setNotice("");
    try{await action();}catch(e){if(alive.current)setNotice(e instanceof Error?e.message:String(e));}
    finally{running.current=false;if(alive.current)setBusy(false);}
  };
  // The room consumes the same collection gate as the team panel: App turns it into
  // inlineRoomOpen and pauses/stops collecting when the panel is closed.
  useEffect(()=>{onRoomOpenChange?.(roomOpen);return()=>onRoomOpenChange?.(false);},[roomOpen,onRoomOpenChange]);
  // Board offline / still loading: there are no count chips, so a leftover filter would trap the
  // list on "没有符合的成员" with no way to clear it. Drop the filter with the summary.
  const liveReady=hasServiceStatus || !!snapshot;
  useEffect(()=>{if(!liveReady)setFilter(undefined);},[liveReady]);

  // Locating waits until the roster has the member, then unfolds its group/row and focuses it once.
  const sectionRef=useRef<HTMLElement>(null);
  const [locating,setLocating]=useState<string>();
  const [located,setLocated]=useState<string>();
  const groupOf=(key?:string)=>key?ranked.find(row=>memberKey(row.member)===key)?.status.group:undefined;
  const focusGroup=groupOf(focusMember?.key);
  const focusLead=!!focusMember && !!leadMember && memberKey(leadMember)===focusMember.key;
  useEffect(()=>{
    if(!focusMember||(!focusGroup&&!focusLead))return;
    if(focusGroup){
      setRoomOpen(false);setFilter(undefined);
      setOpenGroups(old=>({...old,[focusGroup]:true}));
      setOpenMembers(old=>({...old,[focusMember.key]:true}));
    }
    setLocated(focusMember.key);setLocating(focusMember.key);
  },[focusMember?.seq,focusMember?.key,focusGroup,focusLead]);
  // Live data arriving after the click can move the located row to another group: keep that group
  // open and give the remounted row its focus back.
  const locatedGroup=groupOf(located);
  const lastLocatedGroup=useRef(locatedGroup);
  useEffect(()=>{
    const moved=!!lastLocatedGroup.current && !!locatedGroup && lastLocatedGroup.current!==locatedGroup;
    lastLocatedGroup.current=locatedGroup;
    if(moved && document.activeElement===document.body)setLocating(located);
  },[locatedGroup]);
  useEffect(()=>{
    if(!locating)return;
    const target=[...(sectionRef.current?.querySelectorAll<HTMLElement>("[data-member-key]")??[])].find(element=>element.dataset.memberKey===locating);
    if(!target)return;
    target.scrollIntoView?.({block:"nearest"});
    (target.querySelector<HTMLElement>("summary")??target).focus();
    setLocating(undefined);onFocused?.();
  });
  const toggleFilter=(key:StatusGroup)=>setFilter(old=>old===key?undefined:key);
  const activeFilter=liveReady?filter:undefined;                   // never filter without live counts
  const groupOpen=(key:StatusGroup)=>{
    if(activeFilter===key)return true;                             // a filtered group must be visible
    if(key===locatedGroup&&openGroups[key]===undefined)return true; // the member located from the status bar
    if(key==="lead")return openGroups[key]??true;                  // front-desk members under Lead start visible
    return openGroups[key]??!COMPACT_GROUPS.has(key);              // idle rows start folded
  };
  const filtered=!!activeFilter;
  const memberOpen=(key:string)=>pinned.has(key)||!!openMembers[key];
  const toggleMember=(key:string,open:boolean)=>{
    if(pinned.has(key))return;                                     // forced open while the shell edits it
    setOpenMembers(old=>old[key]===open?old:{...old,[key]:open});
  };
  const renderMember=(row:{member:TeamMember;session?:ReturnType<typeof rankMembers>[number]["session"];status:LiveStatus})=>{
    const {member:m,session,status}=row;
    const compact=COMPACT_GROUPS.has(status.group);
    const key=memberKey(m);
    const display=memberDisplay(m,{model:session?.model,host:session?.host},undefined,isLead(m));
    const ai=serviceAi(aiMap[key]);
    const aiTarget=serviceIdentity ? {project:profile.project,key,identity:serviceIdentity} : undefined;
    const open=memberOpen(key);
    const {server}=connection(m);
    // Collector mode only: the bound card's caption. With the team service the card is the board's doing card.
    const brief=session?.taskCode ? live.briefs[briefKey(session.project,session.taskCode)] : undefined;
    const now=snapshot?.now??Math.floor(Date.now()/1000);
    const seat=compact ? display.title.match(/^.+-(w\d+)$/)?.[1] : undefined;
    const identity=<strong className="team-ai-identity" title={seat ? display.title : `${display.title} · ${m.tmux.name}`}>{seat ?? display.title}{display.subtitle&&<small className="team-live-subtitle" title={compact ? display.subtitle : undefined}>{display.subtitle}</small>}</strong>;
    const actions=<span className="team-ai-row-actions">
      <Button size="icon-sm" variant="ghost" disabled={!server||busy} aria-label={`打开 · ${display.title}`} title={server?"打开终端":"未找到对应连接"} onClick={e=>{e.preventDefault();e.stopPropagation();if(server)void perform(()=>navigation.onOpen(m,server));}}><ExternalLink size={14}/></Button>
    </span>;
    const desk=isDesk(m);
    // 「在干哪张卡」只看看板 doing 卡；与下面「有没有在干」的活动态并排，各说各的。前台不计 doing 卡。
    const doing=desk?[]:memberDoingTasks(m,live);
    const activeTasks = desk ? [] : (doing.length ? doing : (serviceLive === undefined && session?.project && session?.taskCode ? [{ project: session.project, code: session.taskCode }] : []));
    const lightMembers = (() => {
      const seen = new Set<string>();
      const out: TaskLightMember[] = [];
      for (const t of activeTasks) {
        for (const lm of lightByTask[taskTargetKey(t.project, t.code)] ?? []) {
          if (!seen.has(lm.name)) { seen.add(lm.name); out.push(lm); }
        }
      }
      return out;
    })();
    const cardBadge=desk?null:doing.length
      ?<button type="button" className="team-card-badge" disabled={!onOpenTaskDetail}
        title={doing.map(t=>`${t.code} ${t.title}`).join("\n")+(doing.length>1?"\n同一个箱有多张进行中的卡，分配可能有问题":"")}
        onClick={event=>{event.preventDefault();event.stopPropagation();onOpenTaskDetail?.(doing[0].project,doing[0].code);}}>
        <b>{doing[0].code}</b><span className="team-card-badge-title">{doing[0].title}</span>
        {doing.length>1&&<em className="team-card-badge-more">⚠ +{doing.length-1}</em>}
      </button>
      :<span className="team-card-badge is-none" title="看板上没有这个箱名下进行中的卡">无卡</span>;
    const stateChip=<span className={`team-live-badge is-${status.tone}`} title={status.title}>{status.label}</span>;
    const lastCard=!desk&&session?.taskCode
      ?<span className="team-compact-card" title={`上一张卡 ${session.taskCode}${brief?.brief||brief?.title?` · ${brief.brief||brief.title}`:""}`}>{session.taskCode} ✓</span>
      :null;
    const details=<div className="team-card-expanded">
      {session&&<p className="team-live-detail">分支 {session.branch||"—"} · {session.commitHash||"—"}{session.lastLine&&<><br/>最后一行：{session.lastLine}</>}</p>}
      {compact&&<TaskLightMembers members={lightMembers} compact/>}
      <TeamServiceAi ai={ai} enabled={aiEnabled}/>
      {open&&renderMemberAdmin?.(m)}
      <Button size="sm" aria-label={`打开终端 · ${display.title}`} disabled={!server||busy} onClick={()=>server&&void perform(()=>navigation.onOpen(m,server))}>打开终端</Button>
    </div>;
    if(compact){
      return <details className={`team-compact-row team-live-row${status.needsHuman?" team-live-alert":status.group==="waitLead"?" team-live-wait-lead":""}`} key={key} data-member-key={key} open={open} onToggle={e=>toggleMember(key,(e.currentTarget as HTMLDetailsElement).open)} data-state={session?.state??"none"} data-group={status.group}>
        <summary className="team-compact-head">
          <span className={`team-live-dot is-${status.tone}`} aria-hidden="true"/>
          {identity}
          <span className="team-compact-state team-member-chips">{serviceLive===undefined?lastCard:cardBadge}{stateChip}{status.duration&&<small>{status.duration}</small>}</span>
          <TeamServiceAi ai={ai} enabled={aiEnabled} target={aiTarget} compact/>
          {actions}
        </summary>
        {details}
      </details>;
    }
    return <details className={`team-ai-row team-live-row team-live-card${status.needsHuman?" team-live-alert":status.group==="waitLead"?" team-live-wait-lead":""}`} key={key} data-member-key={key} open={open} onToggle={e=>toggleMember(key,(e.currentTarget as HTMLDetailsElement).open)} data-state={session?.state??"none"} data-group={status.group}>
      <summary className="team-card-head">
        <span className={`team-live-dot is-${status.tone}`} aria-hidden="true"/>
        {identity}
        {serviceLive===undefined&&<span className="team-live-status">{stateChip}{status.duration&&<small>{status.duration}</small>}</span>}
        {actions}
        {serviceLive!==undefined&&<div className="team-card-line2 team-live-status team-member-chips">{cardBadge}{stateChip}{status.duration&&<small>{status.duration}</small>}</div>}
        {serviceLive !== undefined ? null : session?.taskCode
          ?<div className="team-card-line2"><b>{session.taskCode}</b>{session.taskStatus&&<em>{live.statusNames[briefKey(session.project,session.taskStatus)]??session.taskStatus}</em>}{(brief?.brief||brief?.title)&&<span className="team-card-brief">{brief.brief||brief.title}</span>}</div>
          :!session&&m.currentTask?.trim()
            ?<div className="team-card-line2 is-roster" title={m.currentTask}><b>Lead 备注</b><span className="team-card-brief">{m.currentTask.trim().split(/\r?\n/)[0]}</span></div>
            :null}
        <TeamServiceAi ai={ai} enabled={aiEnabled} target={aiTarget} compact/>
        {(session?.commitTime||session?.model||session?.host||session?.dirty||(!session&&m.host))
          ?<div className="team-card-line3" title={[session?.commitHash,session?.branch].filter(Boolean).join(" · ")}>
            {session&&session.commitTime>0&&<span>提交 {ago(session.commitTime,now)}前 · {session.commitSubject}</span>}
            {session?.model&&<span>{session.model}</span>}
            {display.machine&&<span>{display.machine}</span>}
            {session&&session.dirty>0&&<span className="team-live-dirty">未提交 {session.dirty} 个文件</span>}
          </div>
          :null}
        <TaskLightMembers members={lightMembers} compact/>
      </summary>
      {details}
    </details>;
  };
  return <section className="team-dynamics" aria-label="团队动态" ref={sectionRef}>
    <div className="team-toolbar">
      <div className="team-toolbar-title"><strong>团队 · {workers.length} 人</strong><small>{serviceLive !== undefined?"团队服务实时同步":"看板实时 · 每分钟刷新"}</small></div>
      {leadMember&&(()=>{const {server}=connection(leadMember);const display=memberDisplay(leadMember,undefined,undefined,true);const status=teamLeadStatus(leadMember,serviceLive,live);const deskTarget=deskMember?connection(deskMember):undefined;const deskStatus=deskMember?teamMemberStatus(deskMember,{serviceLive,live,lead:false}):undefined;return <span className="team-lead-entry-group"><Button size="sm" variant="ghost" className="team-lead-entry" data-member-key={memberKey(leadMember)} aria-label={`打开 Lead · ${display.title}`} disabled={!server||busy} onClick={()=>server&&void perform(()=>navigation.onOpen(leadMember,server))}><span className={`team-live-dot is-${status.tone}`} aria-hidden="true"/>{display.title}</Button>{deskMember&&<Button size="sm" variant="ghost" className="team-desk-entry" title={deskTarget?.server?`打开前台 · ${deskMember.tmux.name}`:"未找到对应连接"} disabled={!deskTarget?.server||busy} onClick={()=>deskTarget?.server&&void perform(()=>navigation.onOpen(deskMember,deskTarget.server))}>{deskStatus&&<span className={`team-live-dot is-${deskStatus.tone}`} aria-hidden="true"/>}问前台</Button>}</span>;})()}
      <TeamLiveSummary serviceMode={hasServiceStatus} board={board} live={live} summary={summarizeTeam(ranked,snapshot??(hasServiceStatus?{sessions:[],now:Date.now()/1000,ttlSeconds:180,alertAfterSeconds:600,collectedAt:0}:undefined))} filter={activeFilter} onFilter={toggleFilter}/>
      {activeFilter&&<Button size="sm" variant="ghost" onClick={()=>setFilter(undefined)}>清除筛选</Button>}
      <div className="team-toolbar-actions">
        {officeSnapshot&&<Button size="sm" variant={roomOpen?"secondary":"ghost"} aria-pressed={roomOpen} onClick={()=>setRoomOpen(open=>!open)}>房间</Button>}
        {onOpenWindow&&<Button size="icon-sm" variant="ghost" aria-label="在新窗口打开团队面板" title="在新窗口打开团队面板（已打开则切到该窗口）" onClick={()=>onOpenWindow()}><AppWindow size={14}/></Button>}
        <Button size="icon-sm" variant="ghost" aria-label="刷新成员" title="刷新成员" disabled={!!disabled||busy} onClick={()=>onRefresh?.()}><RefreshCw size={15}/></Button>
        {onAddMember&&<Button size="sm" disabled={!!disabled||busy} onClick={()=>onAddMember()}><Plus size={14}/> 添加成员</Button>}
        <p>AI 摘要由团队服务生成</p>
        {more&&<details className="team-ai-options team-toolbar-details"><summary>更多</summary><div className="team-more-body">{more}</div></details>}
      </div>
    </div>
    {(busy||notice)&&<small role="status">{busy?"正在更新…":notice}</small>}
    {officeSnapshot&&roomOpen
      ? <div className="team-room-view">
          {officeError&&<p role="alert">{officeError}</p>}
          <TeamOffice snapshot={officeSnapshot} visible={officeVisible&&roomOpen} onPopOut={onPopOut?()=>{
            setOfficeError("");void onPopOut().catch(()=>setOfficeError("房间窗口未能打开，请重试。"));
          }:undefined}/>
        </div>
      : <>
    {addForm}
    {GROUP_ORDER.map(group=>{
      if(filtered&&group.key!==activeFilter)return null;
      const rows=ranked.filter(r=>r.status.group===group.key);
      if(!rows.length&&!filtered)return null;
      const open=groupOpen(group.key);
      return <section className={`team-live-group team-live-group-${group.key}${COMPACT_GROUPS.has(group.key)?" is-compact":""}`} key={group.key} aria-label={`${group.label}成员`}>
        <details open={open} onToggle={e=>{
          if(activeFilter===group.key){e.currentTarget.open=true;return;}   // 筛选强制展开，不记作用户状态
          const next=(e.currentTarget as HTMLDetailsElement).open;setOpenGroups(old=>old[group.key]===next?old:{...old,[group.key]:next});
        }}>
          <summary className="team-activity-heading" title={group.title}><strong>{group.label}</strong><span>{rows.length}</span></summary>
          <div className="team-live-group-body">
            {rows.length?rows.map(renderMember):<p className="team-live-empty" role="status">没有符合的成员</p>}
          </div>
        </details>
      </section>;
    })}
      </>}
  </section>;
}
