import {fireEvent,render,screen,within,waitFor} from "@testing-library/react";
import {expect,it,vi} from "vitest";
import TeamDynamics from "../src/components/TeamDynamics";
import {parseAgentSessions,type LiveSessions,briefKey} from "../src/lib/agentSessions";
import {teamPanelStatus,memberDoingTaskFromIndex} from "../src/lib/teamPanelStatus";
import {findProjectDesk} from "../src/lib/teamLead";
import {emptyProfile} from "../src/lib/collaboration";
import type {TeamMember} from "../src/lib/teamMembers";
import type {ServerEntry} from "../src/types";
const office=vi.hoisted(()=>({render:vi.fn()}));
vi.mock("../src/components/TeamOffice",()=>({default:(props:unknown)=>{office.render(props);return <div>office</div>;}}));
const transport=vi.hoisted(()=>({invoke:vi.fn()}));
vi.mock("@tauri-apps/api/core",()=>({invoke:transport.invoke}));
import {boardSource,clearBoardCache,defaultLookupSettings} from "../src/lib/taskLookup";
const server:ServerEntry={id:"s",name:"Server",host:"example.test",port:22,username:"dev",authMethod:"password"};
const member=(name:string,role="worker",currentTask="空闲"):TeamMember=>({project:"demo",email:name+"@example.test",role,host:server.host,port:22,username:"dev",workdir:"/repo",tmux:{id:"$"+name,created:1,name:"worker-"+name},currentTask});
const worker=member("worker-a");const lead=member("lead-a","Lead");
const makeLive=(offline=false):LiveSessions=>({snapshot:parseAgentSessions({sessions:[{host:server.host,session:worker.tmux.name,box:"worker-a",project:"demo",state:"idle",lease_status:offline?"unknown":"expired",collector_last_report_at:100,task_code:"T13",task_status:"doing"}],now:200,last_collected_at:100,collector_offline:offline}),tasks:[{project:"demo",code:"T13",title:"Task",status_key:"doing",assignee:"worker-a",updated_at:""}],taskProjects:["demo"],briefs:{},statusNames:{},offline:false,error:""});
const base={rank:7,tone:"idle" as const,group:"available" as const,label:"空闲·可派活",needsHuman:false,duration:""};
const props=(members:TeamMember[],live=makeLive())=>({sessionId:"ssh",profile:{...emptyProfile(),project:"demo"},navigation:{server,servers:[server],onOpen:vi.fn()},members,live,serviceLive:Object.fromEntries(members.map(m=>[m.email,{match:"matched",state:"idle",stale:false}])),onUpdated:vi.fn()});

it("T93 a doing card no longer forces 工作中: card + idle session is flagged, not hidden",()=>{
 render(<TeamDynamics {...props([worker])}/>);
 expect(screen.queryByText("工作中")).toBeNull();
 expect(screen.getByText("空闲 · 有卡未动")).toBeTruthy();
 expect(screen.getByRole("button",{name:"1 需要处理"})).toBeTruthy();
 expect(screen.getByRole("button",{name:"0 可派活"})).toBeTruthy();
 expect(screen.queryByText("空闲·可派活")).toBeNull();
});
it("T13 offline stays explicit, including without a matched session",()=>{
 const live=makeLive(true);live.snapshot!.sessions=[];
 render(<TeamDynamics {...props([worker,member("free")],live)}/>);
 expect(screen.queryByText("工作中 · 采集离线")).toBeNull();
 expect(screen.getAllByText("采集离线")).toHaveLength(2);
 expect(screen.getByRole("button",{name:"0 可派活"})).toBeTruthy();
});
it("T94 the hand-written note never decides availability; only an unknown board index does",()=>{
 const live=makeLive();live.tasks=[];
 for(const currentTask of ["工作中·demo/T13","待确认","空闲",""]){
   expect(teamPanelStatus({...worker,currentTask},base,undefined,live)).toEqual(base);
 }
 expect(teamPanelStatus(worker,base,undefined,{...live,taskProjects:[]}).group).toBe("other");
 expect(teamPanelStatus(lead,base,undefined,live,true).label).not.toContain("可派活");
 expect(teamPanelStatus(worker,base,undefined,{...live,tasks:[{...makeLive().tasks![0],assignee:"another"}]}).group).toBe("available");
});
it("T14 excludes all Leads from rows and counts, with at most one minimal working shortcut",async()=>{
 const p=props([worker,lead,member("lead-b","Lead","工作中·demo/T99")]);
 const {container}=render(<TeamDynamics {...p} serviceAi={{[lead.email]:{summary:"Lead-only summary"}}}/>);
 expect(container.querySelectorAll(".team-live-row")).toHaveLength(1);
 expect(container.querySelector(".team-live-group-lead")).toBeNull();
 expect(container.querySelectorAll(".team-lead-entry")).toHaveLength(1);
 const entry=screen.getByRole("button",{name:/打开 Lead/});
 expect(entry.textContent).not.toMatch(/T99|空闲|卡住|摘要/);
 expect(entry.querySelectorAll(".team-live-dot")).toHaveLength(1);
 expect(within(screen.getByRole("group",{name:"团队汇总"})).getAllByRole("button").map(e=>e.getAttribute("aria-label"))).toEqual(["1 需要处理","0 等 Lead","0 可派活"]);
 fireEvent.click(entry);await waitFor(()=>expect(p.navigation.onOpen).toHaveBeenCalledWith(lead,server));
});
it("T14 keeps the original office snapshot, including Lead seats",()=>{
 const snapshot={projects:[{id:"demo",sources:[{members:[lead,worker]}]}]} as never;
 render(<TeamDynamics {...props([lead,worker])} officeSnapshot={snapshot}/>);
 fireEvent.click(screen.getByRole("button",{name:"房间"}));
 expect(office.render).toHaveBeenLastCalledWith(expect.objectContaining({snapshot}));
});

it("T13 fetches actual doing ownership even when the collector has no bound card",async()=>{
 clearBoardCache();
 const source=boardSource({...defaultLookupSettings(),boardUrl:"http://board.example.test"})!;
 transport.invoke.mockImplementation(async(_cmd:string,args:{path:string})=>({status:200,body:JSON.stringify(args.path==="/api/v1/projects"?{projects:[{slug:"demo",name:"Demo",parent:""}]}:args.path==="/api/v1/agent-sessions"?{sessions:[],collector_offline:true,last_collected_at:100}:args.path.endsWith("/tasks")?{tasks:makeLive().tasks}:{} )}));
 const p=props([worker]);
 render(<TeamDynamics {...p} live={undefined} board={source}/>);
 await screen.findByText("采集离线");
 expect(transport.invoke).toHaveBeenCalledWith("taskboard_get",expect.objectContaining({path:"/api/v1/projects/demo/tasks"}));
 expect(screen.getByRole("button",{name:"0 可派活"})).toBeTruthy();
 const parsed=parseAgentSessions({sessions:[{session:"x",lease_status:"unknown",collector_last_report_at:123}],collector_offline:true,last_collected_at:123});
 expect(parsed).toMatchObject({collectorOffline:true,collectedAt:123,sessions:[{leaseStatus:"unknown",collectorLastReportAt:123}]});
});
it("T15 shows doing cards in child board projects as the parent roster member's card badge",()=>{
 const parentWorker={...worker,project:"dcollab",email:"dcollab-cw1-codex@example.test",tmux:{...worker.tmux,name:"worker-dcollab-cw1-codex"}};
 const live={...makeLive(),tasks:[{project:"dssh",code:"T15",title:"子项目卡",status_key:"doing",assignee:"dcollab-cw1-codex",updated_at:""}],taskProjects:["dcollab","dssh"],parentBy:{dssh:"dcollab"},
   briefs:{[briefKey("dssh","T15")]:{code:"T15",title:"子项目卡",brief:""}}};
 const baseProps=props([parentWorker],live);
 render(<TeamDynamics {...baseProps}/>);
 expect(screen.queryByText("工作中")).toBeNull();
 expect(screen.getByRole("button",{name:/T15/})).toBeTruthy();
 expect(memberDoingTaskFromIndex(parentWorker, live)).toEqual({ project: "dssh", code: "T15" });
});

it("T113 excludes front-desk members from waitLead/available and doing cards, and renders 问前台 on Lead",async()=>{
 const desk:TeamMember={project:"demo",email:"demo-cw3desk-agy@example.invalid",role:"前台 · agy · x",host:server.host,port:22,username:"dev",workdir:"/repo-desk",tmux:{id:"$9",created:9,name:"demo-desk"}};
 const live:LiveSessions={
   snapshot:parseAgentSessions({sessions:[
     {host:server.host,session:worker.tmux.name,box:"worker-a",project:"demo",state:"idle"},
     {host:server.host,session:desk.tmux.name,box:"demo-cw3desk-agy",project:"demo",state:"idle",task_code:"T99",task_status:"doing",state_since:10},
   ],now:2000,last_collected_at:1990,collector_offline:false}),
   tasks:[{project:"demo",code:"T99",title:"不该计给前台的卡",status_key:"doing",assignee:"demo-cw3desk-agy",updated_at:""}],
   taskProjects:["demo"],briefs:{},statusNames:{},offline:false,error:"",
 };
 expect(teamPanelStatus(desk,base,undefined,live)).toMatchObject({group:"lead",label:"前台 · 在线",needsHuman:false});
 expect(teamPanelStatus(desk,base,undefined,live,false,{state:"offline"})).toMatchObject({group:"lead",label:"前台 · 离线",needsHuman:false});

 const withoutDesk=props([lead,worker],live);
 const view=render(<TeamDynamics {...withoutDesk}/>);
 expect(screen.queryByRole("button",{name:"问前台"})).toBeNull();
 expect(findProjectDesk([lead,worker],"demo")).toBeUndefined();

 const otherProjectDesk={...desk,project:"other"};
 expect(findProjectDesk([lead,worker,otherProjectDesk],"demo")).toBeUndefined();

 const withDesk=props([lead,desk,worker],live);
 withDesk.serviceLive={[lead.email]:{match:"exact",state:"idle",stale:false},[desk.email]:{match:"exact",state:"idle",stale:false},[worker.email]:{match:"exact",state:"idle",stale:false}};
 view.rerender(<TeamDynamics {...withDesk}/>);
 expect(screen.getByText("团队 · 1 人")).toBeTruthy();
 expect(screen.getByRole("button",{name:"1 可派活"})).toBeTruthy();
 expect(screen.getByRole("button",{name:"0 等 Lead"})).toBeTruthy();
 const leadGroup=screen.getByRole("region",{name:"Lead成员"});
 expect(within(leadGroup).getByText("demo-cw3desk-agy")).toBeTruthy();
 expect(within(leadGroup).getByText("前台 · 在线")).toBeTruthy();
 expect(screen.queryByRole("region",{name:"等 Lead成员"})).toBeNull();
 expect(within(screen.getByRole("region",{name:"空闲·可派活成员"})).queryByText(/demo-cw3desk-agy/)).toBeNull();
 expect(leadGroup.textContent).not.toContain("T99");
 expect(leadGroup.textContent).not.toContain("无卡");

 const ask=screen.getByRole("button",{name:"问前台"});
 fireEvent.click(ask);
 await waitFor(()=>expect(withDesk.navigation.onOpen).toHaveBeenCalledWith(desk,server));
});
