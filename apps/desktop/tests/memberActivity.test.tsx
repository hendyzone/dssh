import {render,screen,within} from "@testing-library/react";
import {describe,expect,it,vi} from "vitest";
const transport=vi.hoisted(()=>({invoke:vi.fn()}));
vi.mock("@tauri-apps/api/core",()=>({invoke:transport.invoke}));
vi.mock("../src/components/TeamOffice",()=>({default:()=><div>office</div>}));
import TeamDynamics from "../src/components/TeamDynamics";
import TeamServiceAi from "../src/components/TeamServiceAi";
import AdventurePanel from "../src/components/AdventurePanel";
import {ACTIVITY_VIEW,CARD_IDLE_ALERT_SECONDS,activityStatus,aiIsOld,parseActivity,shownActivity,type ActivityState} from "../src/lib/memberActivity";
import {teamPanelStatus} from "../src/lib/teamPanelStatus";
import {serviceMemberAvatar} from "../src/lib/teamServicePresentation";
import {buildOfficeSnapshot} from "../src/lib/teamOffice";
import {emptyProfile} from "../src/lib/collaboration";
import {memberKey,type TeamMember} from "../src/lib/teamMembers";
import type {LiveSessions,LiveStatus} from "../src/lib/agentSessions";
import type {ServerEntry} from "../src/types";

const NOW=1_793_600_000;
const iso=(minutesAgo:number)=>new Date((NOW-minutesAgo*60)*1000).toISOString();
const server:ServerEntry={id:"s",name:"Server",host:"example.test",port:22,username:"dev",authMethod:"password"};
const member=(box:string,role="worker"):TeamMember=>({project:"demo",email:box+"@example.test",role,host:server.host,port:22,username:"dev",workdir:"/repo",tmux:{id:"$"+box.length,created:1,name:"worker-"+box}});
const task=(code:string,assignee:string)=>({project:"demo",code,title:"标题 "+code,status_key:"doing",assignee,updated_at:""});
const live=(tasks:ReturnType<typeof task>[]=[]):LiveSessions=>({tasks,taskProjects:["demo"],parentBy:{},briefs:{},statusNames:{},offline:false,error:"",
  snapshot:{sessions:[],now:NOW,collectedAt:NOW,collectorOffline:false} as never});
const base:LiveStatus={rank:6,tone:"run",group:"running",label:"运行中",needsHuman:false,duration:""};
const act=(state:ActivityState,reason="r",since=5)=>({state,reason,since:iso(since),source:"events" as const});

describe("activity states on the panel",()=>{
  it("shown worker states carry an icon and a word, each different (readable in greyscale)",()=>{
    const labels=Object.values(ACTIVITY_VIEW).map(v=>`${v.icon} ${v.label}`);
    expect(new Set(labels).size).toBe(7);
    expect(new Set(Object.values(ACTIVITY_VIEW).map(v=>v.icon)).size).toBe(7);
    for(const state of ["working","stalled","waiting_human","idle","offline","background_running","background_queued"] as const){
      const status=teamPanelStatus(member("w"),base,undefined,live(),false,act(state));
      expect(status.label.startsWith(ACTIVITY_VIEW[state].icon+" "+ACTIVITY_VIEW[state].label)).toBe(true);
      expect(status.duration).toBe("5 分钟");
      expect(status.title).toBe("r");
    }
  });
  it("unattached and unknown fall back to the pane status",()=>{
    for(const state of ["unattached","unknown"] as const){
      expect(shownActivity(act(state))).toBeUndefined();
      expect(teamPanelStatus(member("w"),base,undefined,live(),false,act(state))).toEqual(base);
    }
  });
  it("parses the wire value and drops malformed activity",()=>{
    expect(parseActivity({state:"waiting_human",reason:"等确认：Bash",since:iso(1),source:"pane",extra:1})).toEqual({state:"waiting_human",reason:"等确认：Bash",since:iso(1),source:"pane"});
    for(const bad of [undefined,null,1712349999,"working",{state:"busy"},{reason:"x"},[]])expect(parseActivity(bad)).toBeUndefined();
    expect(activityStatus({...act("idle"),source:"pane"},false,NOW)?.title).toBe("r · 据面板推断");
  });
});

describe("three combinations that need a look",()=>{
  const card=live([task("T1","w")]);
  it("card + idle, card + stalled and waiting for a person rank first and need a human",()=>{
    const cardIdle=teamPanelStatus(member("w"),base,undefined,card,false,act("idle","r",10));
    const cardStalled=teamPanelStatus(member("w"),base,undefined,card,false,act("stalled"));
    const waiting=teamPanelStatus(member("w"),base,undefined,live(),false,act("waiting_human"));
    const plainIdle=teamPanelStatus(member("w"),base,undefined,live(),false,act("idle"));
    const working=teamPanelStatus(member("w"),base,undefined,card,false,act("working"));
    expect(cardIdle).toMatchObject({group:"attention",needsHuman:true,label:"⏸ 空闲 · 有卡未动"});
    expect(cardStalled).toMatchObject({group:"attention",needsHuman:true,rank:0});
    expect(waiting).toMatchObject({group:"attention",needsHuman:true});
    expect(plainIdle).toMatchObject({group:"available",needsHuman:false});
    expect(working).toMatchObject({group:"running",needsHuman:false});
    const order=[plainIdle,working,cardIdle,waiting,cardStalled].sort((a,b)=>a.rank-b.rank).map(s=>s.label);
    expect(order.slice(0,3)).toEqual([cardStalled.label,waiting.label,cardIdle.label]);
  });
  it("card + background states stay in running and do not need a human",()=>{
    const card=live([task("T1","w")]);
    for(const state of ["background_running","background_queued"] as const){
      expect(teamPanelStatus(member("w"),base,undefined,card,false,act(state))).toMatchObject({group:"running",needsHuman:false});
    }
  });
  it("Lead shows background activity as idle",()=>{
    expect(activityStatus(act("background_running"),false,NOW,true)?.label).toBe("⏸ 空闲");
    expect(shownActivity(act("background_queued"),true)).toBe("idle");
  });
  it("Lead avatar idle on background; worker avatar working on background_queued",()=>{
    const report=(activity:ReturnType<typeof act>)=>({match:"exact" as const,activity});
    expect(serviceMemberAvatar(member("demo-lead","Lead"),report(act("background_running")),undefined,true).state).toBe("idle");
    expect(serviceMemberAvatar(member("w"),report(act("background_queued")),undefined,false).state).toBe("working");
  });
  it("mutation: Lead background avatar without lead flag stays working",()=>{
    const report=(activity:ReturnType<typeof act>)=>({match:"exact" as const,activity});
    expect(serviceMemberAvatar(member("demo-lead","Lead"),report(act("background_running")),undefined,false).state).toBe("working");
  });
  it("stale session ignores activity for avatar label",()=>{
    const report={match:"exact" as const,stale:true,activity:act("working")};
    const avatar=serviceMemberAvatar(member("w"),report,undefined);
    expect(avatar.state).toBe("unknown");
    expect(avatar.label).toContain("待确认");
    expect(avatar.label).not.toContain("干活中");
  });
  it("card + idle lights up only after 10 minutes idle (user, T93)",()=>{
    expect(CARD_IDLE_ALERT_SECONDS).toBe(600);
    expect(teamPanelStatus(member("w"),base,undefined,card,false,act("idle","r",9))).toMatchObject({group:"available",needsHuman:false,label:"⏸ 空闲"});
    expect(teamPanelStatus(member("w"),base,undefined,card,false,act("idle","r",10))).toMatchObject({group:"attention",needsHuman:true,label:"⏸ 空闲 · 有卡未动"});
    // 没有成立时刻时维持原状（直接亮）。
    expect(teamPanelStatus(member("w"),base,undefined,card,false,{state:"idle"})).toMatchObject({group:"available"});
  });
  it("an old service (no activity) still flags card + idle from the pane status, with the same grace",()=>{
    const idle:LiveStatus={rank:7,tone:"idle",group:"available",label:"空闲·可派活",needsHuman:false,duration:""};
    expect(teamPanelStatus(member("w"),idle,undefined,card)).toMatchObject({group:"attention",label:"空闲 · 有卡未动",needsHuman:true});
    const early=teamPanelStatus(member("w"),idle,undefined,card,false,undefined,NOW-9*60);
    expect(early.needsHuman).toBe(false);
    expect(early.group).not.toBe("attention"); // 原有面板逻辑接手（这里名单没写「空闲」→ 待确认）
    expect(teamPanelStatus(member("w"),idle,undefined,card,false,undefined,NOW-10*60)).toMatchObject({group:"attention",needsHuman:true});
    expect(teamPanelStatus(member("w"),base,undefined,card)).toEqual(base);
  });
});

describe("team panel row",()=>{
  const props=(members:TeamMember[],serviceLive:Record<string,unknown>,l=live())=>({sessionId:"ssh",profile:{...emptyProfile(),project:"demo"},
    navigation:{server,servers:[server],onOpen:vi.fn()},members,live:l,serviceLive:serviceLive as never,onUpdated:vi.fn()});
  const report=(m:TeamMember,extra:Record<string,unknown>={})=>({key:memberKey(m),match:"exact",state:"running",detail:"",...extra});
  it("shows the card badge and the activity side by side; several cards show the first and a count",()=>{
    const a=member("a"),b=member("b"),c=member("c");
    const {container}=render(<TeamDynamics {...props([a,b,c],{
      [memberKey(a)]:report(a,{activity:act("working","工具 Bash 运行 7 分",7)}),
      [memberKey(b)]:report(b,{activity:act("waiting_human","等确认：Bash",3)}),
      [memberKey(c)]:report(c,{state:"idle"}),
    },live([task("T34","a"),task("T37","b"),task("T38","b")]))}/>);
    const rowOf=(box:string)=>container.querySelector(`[data-member-key="${box}@example.test"]`) as HTMLElement;
    const chipsA=rowOf("a").querySelector(".team-member-chips")!;
    expect(within(chipsA as HTMLElement).getByRole("button",{name:/T34/}).textContent).toContain("标题 T34");
    expect(chipsA.textContent).toContain("▶ 干活中");
    expect(chipsA.querySelector(".team-live-badge")?.getAttribute("title")).toBe("工具 Bash 运行 7 分");
    const chipsB=rowOf("b").querySelector(".team-member-chips")!;
    expect(chipsB.textContent).toContain("T37");
    expect(chipsB.textContent).toContain("⚠ +1");
    expect(chipsB.textContent).toContain("✋ 等人");
    // 旧服务端：没有 activity，退回面板状态；没有卡显示「无卡」。
    const chipsC=rowOf("c").querySelector(".team-member-chips")!;
    expect(chipsC.textContent).toContain("无卡");
    expect(chipsC.textContent).toContain("空闲·可派活"); // T94：名单手写不再参与判定
    expect(screen.queryByText("工作中")).toBeNull();
  });
  it("紧凑行只缩写席位，保留完整箱名提示、工具和模型",()=>{
    const seat=member("nst-vision-w3","codex · gpt-6.3-astra"),legacy=member("demo-host-pi");
    const lead=member("demo-lead","Lead");
    lead.tmux.name="demo-lead";
    const {container}=render(<TeamDynamics {...props([lead,seat,legacy],{
      [memberKey(seat)]:report(seat,{state:"idle"}),
      [memberKey(legacy)]:report(legacy,{state:"idle"}),
    })}/>);
    const identity=(m:TeamMember)=>container.querySelector(`[data-member-key="${memberKey(m)}"] .team-compact-head .team-ai-identity`);
    expect(identity(seat)?.firstChild?.textContent).toBe("w3");
    expect(identity(seat)?.getAttribute("title")).toBe("nst-vision-w3");
    expect(identity(seat)?.querySelector(".team-live-subtitle")?.textContent).toBe("codex · gpt-6.3-astra");
    expect(identity(legacy)?.firstChild?.textContent).toBe("demo-host-pi");
    expect(container.querySelector(".team-lead-entry")?.textContent).toBe("demo-lead");
  });
  it("Lead rows carry no card badge",()=>{
    const lead=member("demo-lead","Lead"),w=member("w");
    const {container}=render(<TeamDynamics {...props([lead,w],{[memberKey(lead)]:report(lead,{activity:act("working")}),[memberKey(w)]:report(w)},
      live([task("T9","demo-lead")]))}/>);
    expect(container.textContent).not.toContain("T9");
  });
});

it("office: activity line, doing card with count, Lead without card",()=>{
  const w=member("w"),lead=member("demo-lead","Lead");
  const snapshot=buildOfficeSnapshot([{id:"svc",project:"demo",label:"demo",profile:{...emptyProfile(),project:"demo"},service:true} as never],
    {svc:{availability:"ready",notice:"",members:[w,lead],aiEnabled:true,live:{
      [memberKey(w)]:{key:memberKey(w),match:"exact",state:"idle",detail:"",activity:{...act("idle"),since:new Date(Date.now()-11*60_000).toISOString()}},
      [memberKey(lead)]:{key:memberKey(lead),match:"exact",state:"running",detail:"",activity:act("working")}}}},
    {servers:[server],sessions:[],boards:{svc:{briefs:{},offline:false,tasks:[task("T5","w"),task("T6","w"),task("T7","demo-lead")],parentBy:{}}},themeId:"tokyo-night",animationEnabled:false});
  const [leadSeat,worker]=snapshot.projects[0].sources[0].members;
  expect(leadSeat.isLead).toBe(true);
  expect(leadSeat.doing).toBeUndefined();
  expect(leadSeat.activity?.label).toBe("▶ 干活中");
  expect(worker.doing).toEqual({code:"T5",title:"标题 T5",more:1});
  expect(worker.taskText).toBe("T5 · 标题 T5");
  expect(worker.activity).toMatchObject({label:"⏸ 空闲 · 有卡未动",attention:true});
  expect(worker.status.label).toBe("空闲（团队服务）");
});

it("adventure: Lead shows its activity, never a card badge",()=>{
  const lead=member("demo-lead","Lead");
  const snapshots={demo:{project:"demo",seq:1,lseq:1,members:[lead],ai:{},machines:{},receivedAt:Date.now(),offline:false,status:"online",identity:"demo",
    live:{[memberKey(lead)]:{key:memberKey(lead),match:"exact",state:"idle",detail:"",activity:act("waiting_human","等确认：Bash")}}}};
  const {container}=render(<AdventurePanel service={{url:"https://team.example.invalid/api/v1",projects:["demo"],status:{state:"online",token_configured:true},snapshots} as never}
    servers={[server]} sessions={[]} onOpen={async()=>{}} onClose={()=>{}}/>);
  expect(container.querySelector(".adventure-status")?.textContent).toBe("✋ 等人");
  expect(container.querySelector(".team-card-badge")).toBeNull();
});

it("AI summaries older than 30 minutes are marked 旧, and the AI status word is gone",()=>{
  const now=Date.now();
  const at=(minutes:number)=>new Date(now-minutes*60_000).toISOString();
  expect(aiIsOld({since:at(31)},now)).toBe(true);
  expect(aiIsOld({updatedAt:at(29)},now)).toBe(false);
  expect(aiIsOld({since:at(45),updatedAt:at(1)},now)).toBe(true);
  const {container,rerender}=render(<TeamServiceAi ai={{status:"working",summary:"在跑测试",evidence:"",model:"m",updatedAt:at(1),since:at(45)}}/>);
  expect(container.querySelector(".team-service-ai")?.classList.contains("is-old")).toBe(true);
  expect(container.textContent).toContain("旧");
  expect(container.textContent).not.toContain("工作中");
  rerender(<TeamServiceAi ai={{status:"working",summary:"在跑测试",evidence:"",model:"m",updatedAt:at(5),since:at(5)}}/>);
  expect(container.textContent).not.toContain("旧");
});
