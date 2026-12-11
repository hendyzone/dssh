import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import TeamMembers from "../src/components/TeamMembers";
import CollaborationPanel from "../src/components/CollaborationPanel";
import TeamDynamics from "../src/components/TeamDynamics";
import TeamPanel from "../src/components/TeamPanel";
import ToolRail from "../src/components/ToolRail";
import { teamLeadPrompt } from "../src/lib/teamLeadPrompt";
import { collaborationKey, emptyProfile, loadCollaboration, saveCollaboration } from "../src/lib/collaboration";
import { connectedMemberTab, matchingServers, parseMember, type TeamMember } from "../src/lib/teamMembers";
import type { ServerEntry } from "../src/types";
import type { AgentSession, LiveSessions } from "../src/lib/agentSessions";
import type { BoardSource } from "../src/lib/taskLookup";

const serviceFixture=vi.hoisted(()=>({current:{} as any}));
vi.mock("../src/lib/teamService",()=>({useTeamService:()=>serviceFixture.current,refreshTeamService:vi.fn()}));
vi.mock("@tauri-apps/api/core", () => ({invoke:vi.fn()}));
const member:TeamMember = {project:"demo", email:"worker@example.test", role:"host-b", host:"remote", port:22, username:"dev", workdir:"/repo", tmux:{id:"$2", created:123, name:"worker"}};
const server:ServerEntry = {id:"local-device-id", name:"开发机", host:"remote", port:22, username:"dev", authMethod:"password"};
const profile = {...emptyProfile(), enabled:true, taskboardEnabled:true, project:"demo", workdir:"/lead", tmuxId:"$1", tmuxCreated:100, tmuxName:"lead", taskboardUrl:"https://board.test"};

/** Open a closed <details> the way the panel's own onToggle state expects. */
async function expand(el: HTMLElement | null) {
  const details = el?.closest("details");
  if (!details) throw new Error("details not found");
  details.open = true;
  fireEvent(details, new Event("toggle"));
  await waitFor(() => expect((el!.closest("details") as HTMLDetailsElement).open).toBe(true));
  await new Promise(resolve => setTimeout(resolve, 20));   // 让 React 提交这次展开
  return details;
}

function serviceRoster(members:TeamMember[]) {
  serviceFixture.current={url:"https://team.example.invalid",projects:["demo"],status:{state:"online",token_configured:true},snapshots:{demo:{project:"demo",identity:"service-demo",seq:1,members,ai:{},machines:{},live:Object.fromEntries(members.map(member=>[member.email||member.id,{match:"no_agent"}])),receivedAt:Date.now(),offline:false,status:"online"}}};
}
beforeEach(() => { serviceRoster([member]); localStorage.clear(); vi.mocked(invoke).mockReset().mockResolvedValue(JSON.stringify([member])); });

it("renders the service roster and keeps navigation with service editing available",async()=>{
  const onOpen=vi.fn().mockResolvedValue(undefined);
  render(<TeamMembers sessionId="" profile={profile} navigation={{server,servers:[server],onOpen}}/>);
  fireEvent.click(await screen.findByRole("button",{name:"打开 · worker"}));
  await waitFor(()=>expect(onOpen).toHaveBeenCalledWith(member,server));
  await expand(await screen.findByText("状态未知"));
  await expand(screen.getByRole("button",{name:"打开 · worker"}));
  for(const name of ["编辑备注 · worker","更新终端","从团队移除"])
    expect((screen.getByRole("button",{name}) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByRole("button",{name:"添加成员"}) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.getByText("AI 摘要由团队服务生成")).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
});
it.each([undefined,profile])("opens subscribed teams without a Lead binding (%s)",async binding=>{
  render(<TeamPanel sessionId="" pane={{id:"terminal",server}} profile={binding} navigation={{server,servers:[server],onOpen:vi.fn()}} onClose={vi.fn()}/>);
  expect(screen.getByText("团队 · demo")).toBeTruthy();
  expect(await screen.findByRole("button",{name:"打开 · worker"})).toBeTruthy();
  expect(screen.queryByText("将当前窗口设为 Lead")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});
it("guides an unconfigured team to settings without remote discovery",()=>{
  serviceFixture.current={...serviceFixture.current,url:"",projects:[],snapshots:{}};
  render(<TeamPanel sessionId="ssh" pane={{id:"terminal",server,tmux:member.tmux}} navigation={{server,servers:[server],onOpen:vi.fn()}} onClose={vi.fn()}/>);
  expect(screen.getByText("请在协作设置中配置团队服务。")).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
});
it("retains the portable Lead guide helper without making remote writes",()=>{
  const p={...profile,workdir:"/lead's repo",tokenFile:"/private/token"};
  const prompt=teamLeadPrompt(p,server);
  expect(prompt).toContain("dssh-team-maintainer skill");
  expect(prompt).toContain("LEAD_TEAM_URL");
  expect(prompt).not.toContain("fcntl.flock");
  expect(prompt).not.toContain("/private/token");
  expect(invoke).not.toHaveBeenCalled();
});
it("shows cached member notes with a service notes editor",async()=>{
  serviceRoster([{...member,responsibilities:"Backend",currentTask:"Task",notes:"Ready for review"}]);
  render(<TeamMembers sessionId="ssh" profile={profile} navigation={{server,servers:[server],onOpen:vi.fn()}}/>);
  await expand(await screen.findByText("状态未知"));
  await expand(screen.getByRole("button",{name:"打开 · worker"}));
  expect(screen.getByLabelText("成员摘要").textContent).toContain("Task");
  fireEvent.click(screen.getByRole("button",{name:"编辑备注 · worker"}));
  expect(screen.getByRole("button",{name:"保存备注"})).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
});
it("portable positions strip secrets and local IDs, reject foreign projects and reused identities", () => {
  expect(parseMember({...member, password:"secret", serverId:"old-device"}, "demo")).toEqual(member);
  for (const invalid of [{...member, project:"other"}, {...member, tmux:{...member.tmux, created:0}}, {...member, port:70000}, {...member, workdir:"relative"}]) {
    expect(() => parseMember(invalid, "demo")).toThrow();
  }
  expect(matchingServers(member, [server, {...server, id:"root", username:"root"}, {...server, id:"other-port", port:2222}])).toEqual([server]);
});

it("reuses a live split pane across saved IDs only after verifying its remote worktree", async () => {
  const tabs = [{id:"old", activePane:0, panes:[{id:"offline", server, tmux:member.tmux}]},
    {id:"live", activePane:0, panes:[{id:"shell", server}, {id:"worker", server:{...server,id:"other-local-id"}, tmux:member.tmux}]}];
  vi.mocked(invoke).mockResolvedValue("/repo");
  expect(await connectedMemberTab(member, server, tabs, {worker:"ssh-worker"}, "old")).toMatchObject({tab:{id:"live"}, paneIndex:1});
  expect(invoke).toHaveBeenCalledWith("collaboration_worktree", {sessionId:"ssh-worker", target:{id:"$2", created:123}});
  vi.mocked(invoke).mockResolvedValue("/different-repo");
  await expect(connectedMemberTab(member, server, tabs, {worker:"ssh-worker"})).rejects.toThrow("工作区已变化");
  vi.mocked(invoke).mockClear();
  expect(await connectedMemberTab({...member, tmux:{...member.tmux, created:999}}, server, tabs, {worker:"ssh-worker"})).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});

it("requires an explicit alias mapping when no endpoint matches and remembers it locally", async () => {
  const alias = {...server, host:"192.0.2.5"};
  // 本窗口的服务器也不是这位成员（否则实时连接会自动解析出可用终端）
  const leadOnly = {...server, id:"lead-device", host:"lead-remote"};
  const onOpen = vi.fn().mockResolvedValue(undefined);
  const props = {sessionId:"lead-ssh", profile, navigation:{server:leadOnly, servers:[alias], onOpen}};
  const view = render(<TeamMembers {...props}/>);
  await expand(await screen.findByText("状态未知"));
  const button = await screen.findByRole("button", {name:"打开 · worker"});
  await expand(button);
  expect((button as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("本机连接 · worker"), {target:{value:alias.id}});
  fireEvent.click(button);
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith(member, alias));
  view.unmount();
  render(<TeamMembers {...props}/>);
  await expand(await screen.findByText("状态未知"));
  await expand(await screen.findByRole("button", {name:"打开 · worker"}));
  expect((await screen.findByLabelText("本机连接 · worker") as HTMLSelectElement).value).toBe(alias.id);
});

it("reports stale sessions and never silently retargets a member", async () => {
  const onOpen = vi.fn().mockRejectedValue(new Error("成员会话已结束"));
  render(<TeamMembers sessionId="lead-ssh" profile={profile} navigation={{server, servers:[server], onOpen}}/>);
  await expand(await screen.findByText("状态未知"));
  fireEvent.click(await screen.findByRole("button", {name:"打开 · worker"}));
  // 合并后打开终端走面板内的状态提示（原成员页用的是 alert，行为等价）
  expect((await screen.findByRole("status")).textContent).toContain("成员会话已结束");
  expect(onOpen).toHaveBeenCalledTimes(1);
});

it("opens the room from the merged toolbar without inline roster avatars and pauses it when hidden",async()=>{
  const officeSnapshot={version:1 as const,themeId:"one-light",animationEnabled:true,mailAvailability:"unavailable" as const,projects:[{id:"demo",name:"demo",sources:[{id:"source",label:"Demo",availability:"ready" as const,notice:"",members:[{id:"worker",name:"Worker",isLead:false,status:{state:"working" as const,source:"activity" as const,label:"工作中（成员活动）"},taskText:"Task",taskSource:"manual" as const,paletteKey:"worker"}]}]}]};
  const props={sessionId:"ssh",pane:{id:"lead",server,tmux:{id:"$1",created:100,name:"lead"}},profile,navigation:{server,servers:[server],onOpen:vi.fn()},onClose:vi.fn(),officeSnapshot,onRoomOpenChange:vi.fn(),onPopOut:vi.fn().mockResolvedValue(undefined)};
  const view=render(<TeamPanel {...props}/>);
  // 列表与房间同一个工具栏入口，标题栏不再有第二个「房间」按钮
  await screen.findByRole("region", {name:"Lead成员"}).catch(()=>undefined);
  const buttons=screen.getAllByRole("button",{name:"房间",exact:true});
  expect(buttons).toHaveLength(1);
  expect(view.container.querySelector(".team-office")).toBeNull();
  expect(props.onRoomOpenChange).toHaveBeenLastCalledWith(false);
  // 打开房间：列表让位给房间，采集门控打开、动画开始
  fireEvent.click(buttons[0]);
  const avatar=view.container.querySelector('.team-office .team-member-avatar')!;
  expect(avatar.getAttribute("data-paused")).toBe("false");
  expect(props.onRoomOpenChange).toHaveBeenLastCalledWith(true);
  expect(view.container.querySelector(".team-members button[aria-pressed=true]")).toBeTruthy();
  // 弹出窗口仍可用
  fireEvent.click(screen.getByRole("button",{name:"弹出窗口"}));
  await waitFor(()=>expect(props.onPopOut).toHaveBeenCalledTimes(1));
  // 主窗口不可见时暂停
  view.rerender(<TeamPanel {...props} officeVisible={false}/>);
  expect(avatar.getAttribute("data-paused")).toBe("true");
  view.rerender(<TeamPanel {...props} officeVisible/>);
  expect(avatar.getAttribute("data-paused")).toBe("false");
  // 再点回列表：房间卸载、门控复位
  fireEvent.click(screen.getByRole("button",{name:"房间",exact:true}));
  expect(view.container.querySelector(".team-office")).toBeNull();
  expect(props.onRoomOpenChange).toHaveBeenLastCalledWith(false);
  expect(view.container.querySelector('.team-members .team-member-avatar')).toBeNull();
  view.unmount();
  expect(props.onRoomOpenChange).toHaveBeenLastCalledWith(false);
});

// ── DS-13：合并后的单列表（概览筛选 / 空闲紧凑行 / 名字去重 / 无当前卡） ──────────

const board: BoardSource = {route:{kind:"direct",url:"https://board.test"},key:"demo-board",webUrl:"https://board.test",label:"看板"};
const NOW = 1_760_000_000;
const asSession = (over: Partial<AgentSession> & {session:string}): AgentSession => ({
  host:"remote", box:"", tool:"codex", project:"demo", state:"idle", stateDetail:"",
  stateSince:NOW-120, hostOk:true, hostError:"", stale:false, seenAt:NOW,
  taskCode:"", taskStatus:"", worktree:"/repo", branch:"main",
  commitHash:"abc1234", commitTime:NOW-3600, commitSubject:"fix(x)", dirty:0,
  model:"gpt-6", lastLine:"", ...over,
});
const liveOf = (sessions: AgentSession[]): LiveSessions => ({
  tasks:[],taskProjects:["demo"],
  snapshot:{sessions, now:NOW, ttlSeconds:180, alertAfterSeconds:600, collectedAt:NOW},
  briefs:{}, statusNames:{}, offline:false, error:"",
});
const worker = (over: Partial<TeamMember>): TeamMember => ({...member,currentTask:"空闲", ...over});

function renderMerged(members: TeamMember[], live: LiveSessions, ai:Record<string,unknown>={}) {
  return render(<TeamDynamics sessionId="ssh" profile={profile} navigation={{server,servers:[server],onOpen:vi.fn()}} members={members} onUpdated={async()=>{}} board={board} live={live} serviceAi={ai}/>);
}

it("filters the merged list by the overview counts and clears on a second click", async () => {
  const stuck = worker({email:"stuck@example.test", role:"a", tmux:{...member.tmux, name:"worker-demo-a"}});
  const running = worker({email:"run@example.test", role:"b", tmux:{...member.tmux, name:"worker-demo-b"}});
  const idle = worker({email:"idle@example.test", role:"c", tmux:{...member.tmux, name:"worker-demo-c"}});
  renderMerged([stuck, running, idle], liveOf([
    asSession({session:"worker-demo-a", state:"stuck"}),
    asSession({session:"worker-demo-b", state:"running"}),
    asSession({session:"worker-demo-c", state:"idle"}),
  ]));
  expect(screen.getByRole("region", {name:"需要处理成员"})).toBeTruthy();
  expect(screen.getByRole("region", {name:"运行中成员"})).toBeTruthy();
  expect(screen.getByRole("region", {name:"空闲·可派活成员"})).toBeTruthy();

  const attention = screen.getByRole("button", {name:/需要处理/});
  expect(attention.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(attention);
  expect(attention.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("region", {name:"需要处理成员"})).toBeTruthy();
  expect(screen.queryByRole("region", {name:"运行中成员"})).toBeNull();
  expect(screen.queryByRole("region", {name:"空闲·可派活成员"})).toBeNull();

  fireEvent.click(attention);   // 再点取消
  expect(attention.getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByRole("region", {name:"运行中成员"})).toBeTruthy();
});

it("shows 没有符合的成员 when the filtered group is empty", async () => {
  const running = worker({email:"run@example.test", role:"b", tmux:{...member.tmux, name:"worker-demo-b"}});
  renderMerged([running], liveOf([asSession({session:"worker-demo-b", state:"running"})]));
  fireEvent.click(screen.getByRole("button", {name:/等 Lead/}));
  expect(screen.getByRole("region", {name:"等 Lead成员"})).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain("没有符合的成员");
});

it("keeps idle members on one compact row while urgent groups stay cards", async () => {
  const stuck = worker({email:"stuck@example.test", role:"a", tmux:{...member.tmux, name:"worker-demo-a"}});
  const idle = worker({email:"idle@example.test", role:"c", tmux:{...member.tmux, name:"worker-demo-c"}});
  const {container} = renderMerged([stuck, idle], liveOf([
    asSession({session:"worker-demo-a", state:"stuck", taskCode:"DS-1", taskStatus:"doing"}),
    asSession({session:"worker-demo-c", state:"idle", taskCode:"DC-16", taskStatus:"done"}),
  ]));
  expect(container.querySelectorAll(".team-live-card")).toHaveLength(1);
  expect(container.querySelectorAll(".team-compact-row")).toHaveLength(1);
  // 空闲行显示上一张卡号，并从「空闲·可派活」组默认折叠开始
  const idleGroup = screen.getByRole("region", {name:"空闲·可派活成员"});
  expect(idleGroup.querySelector("details")?.open).toBe(false);
  expect(idleGroup.textContent).toContain("DC-16");
});

it("names every member by mailbox and never appends a role suffix", async () => {
  const a = worker({email:"a@example.test", role:"worker", tmux:{id:"$2", created:1, name:"worker-demo-host-a-codex"}});
  const b = worker({email:"b@example.test", role:"worker", tmux:{id:"$3", created:2, name:"worker-demo-host-b-codex"}});
  const solo = worker({email:"solo@example.test", role:"reviewer", tmux:{id:"$4", created:3, name:"worker-demo-reviewer"}});
  const { container } = renderMerged([a, b, solo], liveOf([
    asSession({session:"worker-demo-host-a-codex", state:"idle"}),
    asSession({session:"worker-demo-host-b-codex", state:"idle"}),
    asSession({session:"worker-demo-reviewer", state:"idle"}),
  ]));
  expect(screen.getByTitle("a · worker-demo-host-a-codex").firstChild?.textContent).toBe("a");
  expect(screen.getByTitle("b · worker-demo-host-b-codex").firstChild?.textContent).toBe("b");
  expect(screen.getByTitle("solo · worker-demo-reviewer").firstChild?.textContent).toBe("solo");
  // 旧的重名后缀逻辑已删除：没有 suffix 节点，也没有把 tmux 名当后缀显示
  expect(container.querySelector(".team-live-suffix")).toBeNull();
  expect(container.textContent).not.toContain("host-a-codex");
});

it("does not render a 无当前卡 line for idle members without a card", async () => {
  const idle = worker({email:"idle@example.test", role:"c", tmux:{...member.tmux, name:"worker-demo-c"}});
  const {container} = renderMerged([idle], liveOf([asSession({session:"worker-demo-c", state:"idle"})]));
  expect(screen.queryByText("无当前卡")).toBeNull();
  expect(container.querySelectorAll(".team-card-line2")).toHaveLength(0);
});

it("drops the filter when the live summary disappears instead of trapping an empty list", async () => {
  const idle = worker({email:"idle@example.test", role:"c", tmux:{...member.tmux, name:"worker-demo-c"}, currentTask:"空闲116h"});
  const busy = worker({email:"busy@example.test", role:"w", tmux:{...member.tmux, name:"worker-demo-w"}, currentTask:"T1 进行中"});
  const live = liveOf([
    asSession({session:"worker-demo-c", state:"idle"}),
    asSession({session:"worker-demo-w", state:"running"}),
  ]);
  const ui = (value: LiveSessions) => <TeamDynamics sessionId="ssh" profile={profile} navigation={{server,servers:[server],onOpen:vi.fn()}} members={[idle, busy]} onUpdated={async()=>{}} board={board} live={value}/>;
  const view = render(ui(live));
  // 计数块的可读名带数字与空格
  fireEvent.click(screen.getByRole("button", {name:"1 可派活"}));
  expect(screen.getByRole("button", {name:"1 可派活"}).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("region", {name:"空闲·可派活成员"})).toBeTruthy();
  // 看板掉线：没有计数块了，筛选必须一起消失，不能把列表锁在空结果上
  view.rerender(ui({...live, snapshot:undefined, offline:true}));
  await waitFor(() => expect(screen.queryByRole("button", {name:"1 可派活"})).toBeNull());
  expect(screen.queryByText("没有符合的成员")).toBeNull();
  // T94: without live data a hand-written note no longer sorts members into 工作中 / 空闲.
  expect(screen.getByRole("region", {name:"状态未知（看板离线）成员"})).toBeTruthy();
  expect(screen.queryByRole("region", {name:/Lead 手写/})).toBeNull();
});

it("keeps only a compact Lead navigation entry outside the roster", async () => {
  const lead = {...member, email:"lead@example.test", role:"Lead", tmux:{id:"$1", created:100, name:"lead"}, currentTask:"协调团队"};
  const idle = worker({email:"idle@example.test",role:"c"});
  serviceRoster([lead,idle]);
  const onOpen=vi.fn();
  render(<TeamMembers sessionId="ssh" profile={profile} navigation={{server,servers:[server],onOpen}}/>);
  fireEvent.click(await screen.findByRole("button", {name:"打开 Lead · lead"}));
  await waitFor(()=>expect(onOpen).toHaveBeenCalledWith(lead,server));
  expect(screen.queryByRole("region", {name:"Lead成员"})).toBeNull();
  expect(screen.queryByRole("button",{name:"编辑备注 · lead"})).toBeNull();
});

it("keeps a member's details open when it moves to another group", async () => {
  const mover = worker({email:"mover@example.test", role:"m", tmux:{...member.tmux, name:"worker-demo-m"}});
  const ui = (session: AgentSession) => <TeamDynamics sessionId="ssh" profile={profile} navigation={{server,servers:[server],onOpen:vi.fn()}} members={[mover]} onUpdated={async()=>{}} board={board} live={liveOf([session])}
    renderMemberAdmin={(m) => <div className="admin-stub">管理 {m.role}</div>}/>;
  const view = render(ui(asSession({session:"worker-demo-m", state:"running", taskCode:"DS-13", taskStatus:"doing"})));
  const row = (await screen.findByRole("button", {name:"打开 · mover"})).closest(".team-live-row") as HTMLElement;
  await expand(row);
  expect(row.querySelector(".admin-stub")).toBeTruthy();
  // 同一个成员（key 不变）从运行中变成空闲：展开状态保留，管理区仍在
  view.rerender(ui(asSession({session:"worker-demo-m", state:"idle"})));
  const compact = document.querySelector(".team-compact-row") as HTMLDetailsElement;
  await waitFor(() => expect(compact.open).toBe(true));
  expect(compact.querySelector(".admin-stub")).toBeTruthy();
});

it("does not render the empty-card line on a card row without a task", async () => {
  const running = worker({email:"run@example.test", role:"b", tmux:{...member.tmux, name:"worker-demo-b"}});
  const {container} = renderMerged([running], liveOf([asSession({session:"worker-demo-b", state:"running"})]));
  expect(container.querySelector(".team-live-card")).toBeTruthy();
  expect(screen.queryByText("无当前卡")).toBeNull();
  expect(container.querySelectorAll(".team-card-line2")).toHaveLength(0);
});

it("shows service AI on both card rows without replacing current task information", () => {
  const plain=worker({email:"plain@example.invalid",role:"Plain",currentTask:"",tmux:{...member.tmux,name:"plain"}});
  const carded=worker({email:"card@example.invalid",role:"Card",tmux:{...member.tmux,name:"card"}});
  const ai={status:"working",summary:"Storage tests passed",evidence:"ok",model:"example-model",updatedAt:new Date().toISOString()};
  const {container}=renderMerged([plain,carded],liveOf([asSession({session:"plain",state:"running"}),asSession({session:"card",state:"running",taskCode:"TASK-13",taskStatus:"doing"})]),{[plain.email!]:ai,[carded.email!]:ai});
  expect(container.querySelectorAll('[data-ai-view="row"]')).toHaveLength(2);
  for(const row of container.querySelectorAll('[data-ai-view="row"]'))expect(row.textContent).toContain("Storage tests passed");
  expect(container.querySelector(".team-card-line2")?.textContent).toContain("TASK-13");
});

it("shows the empty state when the roster only contains the Lead", async () => {
  const lead = {...member, email:"lead@example.test", role:"Lead", tmux:{...member.tmux, name:"lead"}};
  serviceRoster([lead]);
  render(<TeamMembers sessionId="ssh" profile={profile} navigation={{server,servers:[server],onOpen:vi.fn()}}/>);
  await screen.findByRole("button", {name:"打开 Lead · lead"});
  expect(screen.getByText("把成员终端放在一起")).toBeTruthy();
});

it("does not count front-desk members as workers in empty state or title", async () => {
  const lead = {...member, email:"lead@example.test", role:"Lead", tmux:{...member.tmux, name:"lead"}};
  const desk = {...member, email:"demo-cw3desk-agy@example.invalid", role:"前台 · agy · x", tmux:{id:"$9", created:9, name:"demo-desk"}};
  serviceRoster([lead, desk]);
  render(<TeamMembers sessionId="ssh" profile={profile} navigation={{server,servers:[server],onOpen:vi.fn()}}/>);
  await screen.findByRole("button", {name:"问前台"});
  expect(screen.getByText("团队 · 0 人")).toBeTruthy();
  expect(screen.getByText("把成员终端放在一起")).toBeTruthy();
});

it("counts only workers in the title and omits the Lead group", async () => {
  const lead = {...member, email:"lead@example.test", role:"Lead", tmux:{id:"$1", created:100, name:"lead"}};
  const idle = worker({email:"idle@example.test", role:"c", tmux:{...member.tmux, name:"worker-demo-c"}});
  serviceRoster([lead,idle]);
  render(<TeamMembers sessionId="ssh" profile={profile} navigation={{server,servers:[server],onOpen:vi.fn()}}/>);
  await screen.findByRole("button", {name:"打开 Lead · lead"});
  expect(screen.getByText("团队 · 1 人")).toBeTruthy();          // 口径 = worker 数，不含 Lead
  const groups = [...document.querySelectorAll(".team-live-group")].map(g => g.getAttribute("aria-label"));
  expect(groups).not.toContain("Lead成员");
});

it("shows and honours the 清除筛选 button", async () => {
  const running = worker({email:"run@example.test", role:"b", tmux:{...member.tmux, name:"worker-demo-b"}});
  const idle = worker({email:"idle@example.test", role:"c", tmux:{...member.tmux, name:"worker-demo-c"}});
  renderMerged([running, idle], liveOf([
    asSession({session:"worker-demo-b", state:"running"}),
    asSession({session:"worker-demo-c", state:"idle"}),
  ]));
  const chip = screen.getByRole("button", {name:"1 可派活"});
  expect(chip.getAttribute("aria-label")).toBe("1 可派活");      // 可读名带空格，而非「1可派活」
  fireEvent.click(chip);
  const clear = screen.getByRole("button", {name:"清除筛选"});
  fireEvent.click(clear);
  expect(screen.queryByRole("button", {name:"清除筛选"})).toBeNull();
  expect(screen.getByRole("region", {name:"运行中成员"})).toBeTruthy();
  expect(screen.getByRole("region", {name:"空闲·可派活成员"})).toBeTruthy();
});

it("does not remember the forced expansion of a filtered group", async () => {
  const idle = worker({email:"idle@example.test", role:"c", tmux:{...member.tmux, name:"worker-demo-c"}});
  renderMerged([idle], liveOf([asSession({session:"worker-demo-c", state:"idle"})]));
  fireEvent.click(screen.getByRole("button", {name:"1 可派活"}));
  const group = screen.getByRole("region", {name:"空闲·可派活成员"});
  expect(group.querySelector("details")?.open).toBe(true);       // 筛选期间强制展开
  fireEvent.click(screen.getByRole("button", {name:"清除筛选"}));
  expect(screen.getByRole("region", {name:"空闲·可派活成员"}).querySelector("details")?.open).toBe(false); // 回到默认折叠
});

it("keeps a pinned row expanded while the shell is editing it", async () => {
  const pinnedMember = worker({email:"pinned@example.test", role:"p", tmux:{...member.tmux, name:"worker-demo-p"}});
  render(<TeamDynamics sessionId="ssh" profile={profile} navigation={{server,servers:[server],onOpen:vi.fn()}}
    members={[pinnedMember]} onUpdated={async()=>{}} board={board}
    live={liveOf([asSession({session:"worker-demo-p", state:"idle"})])}
    pinnedKeys={[pinnedMember.email]}
    renderMemberAdmin={(m) => <div className="admin-stub">管理 {m.role}</div>}/>);
  const row = document.querySelector(".team-compact-row") as HTMLDetailsElement;
  expect(row.open).toBe(true);
  expect(row.querySelector(".admin-stub")).toBeTruthy();
});


it("opens the pixel room from the collaboration panel with the same room callbacks", async () => {
  const officeSnapshot={version:1 as const,themeId:"one-light",animationEnabled:true,mailAvailability:"unavailable" as const,
    projects:[{id:"demo",name:"demo",sources:[{id:"source",label:"Demo",availability:"ready" as const,notice:"",
      members:[{id:"worker",name:"Worker",isLead:false,status:{state:"working" as const,source:"activity" as const,label:"工作中（成员活动）"},taskText:"Task",taskSource:"manual" as const,paletteKey:"worker"}]}]}]};
  const lead={...member, email:"lead@example.test", role:"Lead", tmux:{id:"$1", created:100, name:"lead"}};
  vi.mocked(invoke).mockImplementation(async (command:string) =>
    command==="collaboration_request" ? JSON.stringify([lead, member]) : "{}");
  const onRoomOpenChange=vi.fn();
  const onPopOut=vi.fn().mockResolvedValue(undefined);
  const navigation={server,servers:[server],onOpen:vi.fn()};
  render(<CollaborationPanel sessionId="ssh" profile={profile} onClose={vi.fn()} teamNavigation={navigation}
    officeSnapshot={officeSnapshot} onRoomOpenChange={onRoomOpenChange} onPopOut={onPopOut}/>);
  // 协作面板里也能看到唯一的房间入口
  const room=await screen.findByRole("button",{name:"房间",exact:true});
  expect(screen.getAllByRole("button",{name:"房间",exact:true})).toHaveLength(1);
  expect(onRoomOpenChange).toHaveBeenLastCalledWith(false);
  // 打开：房间渲染、列表让位
  fireEvent.click(room);
  expect(screen.getByRole("region",{name:"公司办公室"})).toBeTruthy();
  expect(document.querySelector(".team-live-row")).toBeNull();     // 列表让位给房间
  expect(onRoomOpenChange).toHaveBeenLastCalledWith(true);
  // 弹出窗口
  fireEvent.click(screen.getByRole("button",{name:"弹出窗口"}));
  await waitFor(()=>expect(onPopOut).toHaveBeenCalledTimes(1));
  // 再点回列表
  fireEvent.click(screen.getByRole("button",{name:"房间",exact:true}));
  expect(screen.queryByRole("region",{name:"公司办公室"})).toBeNull();
  expect(document.querySelector(".team-live-row")).toBeTruthy();    // 回到列表
  expect(onRoomOpenChange).toHaveBeenLastCalledWith(false);
});

it("switches subscribed service projects without binding or writing a terminal profile",()=>{
 const other={...member,project:"other",role:"Other worker",email:"other@example.invalid"};
 serviceFixture.current.projects.push("other");
 serviceFixture.current.snapshots.other={...serviceFixture.current.snapshots.demo,identity:"service-other",project:"other",members:[other],live:{}};
 render(<TeamPanel sessionId="" pane={{id:"terminal",server}} navigation={{server,servers:[server],onOpen:vi.fn()}} onClose={vi.fn()}/>);
 fireEvent.change(screen.getByLabelText("团队项目"),{target:{value:"other"}});
 expect(screen.getByText("团队 · other")).toBeTruthy();
 expect(screen.getByRole("button",{name:"打开 · other"})).toBeTruthy();
 expect(screen.queryByRole("button",{name:"打开 · worker"})).toBeNull();
 expect(loadCollaboration()).toEqual({});expect(invoke).not.toHaveBeenCalled();
});
