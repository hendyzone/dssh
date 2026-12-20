import { useLayoutEffect, useRef, useState } from "react";
import { boardLink, formatAge, openBoard, shortName, type BoardSource, type TaskCardData } from "../lib/taskLookup";
import TaskLightMembers from "./TaskLightMembers";
import MarkdownText from "./MarkdownText";
import { Button } from "./ui/button";
import "./TaskLookup.css";

export function StatusBadge({ name, color }: { name: string; color?: string }) {
  return <span className="tb-status" style={color ? { ["--tb-status-color" as string]: color } : undefined}>{name}</span>;
}

/** Full card of one task. Read-only; dependencies open the next card in place. */
export default function TaskCard({ card, source, onOpenCode, onClose, now = Date.now() }: {
  card: TaskCardData; source: BoardSource; onClose?: () => void; onOpenCode?: (project: string, code: string) => void; now?: number;
}) {
  const { task, status, project } = card;
  const [openError, setOpenError] = useState("");
  const who = shortName(task.assignee, [project, ...card.slugs]);
  const blocked = task.status_key === "blocked";
  return <article className={`tb-card${onClose ? " tb-card-bounded" : ""}${blocked ? " is-blocked" : ""}`} aria-label={`任务 ${task.code}`}>
    <header className="tb-card-head">
      <strong className="tb-card-code">{task.code}</strong>
      <StatusBadge name={status?.name ?? (task.status_key || "未知状态")} color={status?.color}/>
      <span className="tb-card-project">{project}</span>
      {onClose && <button type="button" className="tb-card-close" aria-label="关闭任务详情" onClick={onClose}>×</button>}
    </header>
    <h4 className="tb-card-title">{task.title || "（无标题）"}</h4>
    <dl className="tb-card-meta">
      <dt>负责人</dt><dd title={task.assignee || undefined}>{who || "未指派"}</dd>
      <dt>在此列</dt><dd title={task.status_changed_at}>{formatAge(task.status_changed_at, now)}</dd>
      <dt>上次更新</dt><dd title={task.updated_at}>{formatAge(task.updated_at, now)}前</dd>
    </dl>
    {(task.blocked_reason || blocked) && <p className={`tb-card-blocked${blocked ? " is-active" : ""}`} role={blocked ? "alert" : undefined}>
      <strong>阻塞原因</strong>{task.blocked_reason || "未填阻塞原因"}
    </p>}
    {task.summary && <div className="tb-card-summary"><strong>摘要</strong><MarkdownText text={task.summary}/></div>}
    {task.acceptance && <Acceptance key={task.acceptance} text={task.acceptance}/>}
    {card.dependencies.length > 0 && <div className="tb-card-deps">
      <strong>前置依赖</strong>
      <ul>{card.dependencies.map(dep => <li key={dep.code}>
        <button type="button" className="tb-card-dep" title={dep.title} onClick={() => onOpenCode?.(project, dep.code)}>
          <span className="tb-card-code">{dep.code}</span>
          <StatusBadge name={dep.status?.name ?? (dep.completed ? "已完成" : dep.status_key || "未完成")} color={dep.status?.color}/>
          <span className="tb-card-dep-title">{dep.title}</span>
        </button>
      </li>)}</ul>
    </div>}
    <TaskLightMembers members={card.lightMembers}/>
    {task.detail && <details className="tb-card-detail"><summary>详细记录</summary><pre>{task.detail}</pre></details>}
    <footer className="tb-card-foot">
      <Button size="sm" variant="outline" title={boardLink(source, project, task.code)} onClick={() => { setOpenError(""); openBoard(boardLink(source, project, task.code)).catch(e => setOpenError(String(e))); }}>在看板中打开</Button>
    </footer>
    {openError && <p role="alert" className="collaboration-error">{openError}</p>}
  </article>;
}

function Acceptance({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(text.split("\n").length > 4);
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = content.current;
    if (!element) return;
    const measure = () => {
      if (!expanded && element.clientHeight > 0) setOverflow(element.scrollHeight > element.clientHeight);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [expanded]);
  return <div className="tb-card-acceptance">
    <strong>验收结论</strong>
    <div ref={content} className={`tb-card-acceptance-text${expanded ? " is-expanded" : " is-collapsed"}`}><MarkdownText text={text}/></div>
    {(overflow || expanded) && <button type="button" className="tb-card-expand" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "收起" : "展开全部"}</button>}
  </div>;
}
