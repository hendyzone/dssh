import {RefreshCw} from "lucide-react";
import {useEffect, useRef, useState} from "react";
import {refreshServiceAi} from "../lib/teamService";
import type {ServiceAi} from "../lib/serviceAi";
import {aiIsOld} from "../lib/memberActivity";

function relativeTime(value: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(value)) / 60000));
  return minutes < 1 ? "刚刚" : minutes < 60 ? `${minutes} 分钟前` : minutes < 1440 ? `${Math.floor(minutes / 60)} 小时前` : `${Math.floor(minutes / 1440)} 天前`;
}
/** Evidence is untrusted text, never HTML or Markdown. */
export default function TeamServiceAi({ai, enabled, target, compact = false}: {
  ai?: ServiceAi; enabled?: boolean | null;
  target?: {project: string; key: string; identity: string}; compact?: boolean;
}) {
  const [notice, setNotice] = useState("");
  const [disabledByService, setDisabledByService] = useState(false);
  const [pending, setPending] = useState(false);
  const [deadline, setDeadline] = useState(0);
  const [now, setNow] = useState(Date.now);
  const generation = useRef(0);
  const busy = useRef(false);
  const identity = target ? JSON.stringify([target.identity, target.project, target.key]) : "";
  useEffect(() => {
    generation.current++; busy.current = false;
    setNotice(""); setDisabledByService(false); setPending(false); setDeadline(0); setNow(Date.now());
    return () => { generation.current++; };
  }, [identity]);
  useEffect(() => {
    if (!ai && !deadline) return;
    const timer = window.setInterval(() => setNow(Date.now()), deadline ? 1000 : 60000);
    return () => window.clearInterval(timer);
  }, [ai?.updatedAt, deadline]);
  useEffect(() => {
    setNotice(previous => previous === "已请求，等待服务更新" ? "" : previous);
  }, [ai?.updatedAt, ai?.summary]);
  const remaining = Math.max(0, Math.ceil((deadline - now) / 1000));
  useEffect(() => { if (deadline && !remaining) setDeadline(0); }, [deadline, remaining]);
  const refresh = async () => {
    if (!target || busy.current || remaining || enabled === false || disabledByService) return;
    busy.current = true; setPending(true); setNotice("");
    const epoch = generation.current;
    try {
      const result = await refreshServiceAi(target.project, target.key);
      if (epoch !== generation.current) return;
      if (result.status === 202) setNotice("已请求，等待服务更新");
      else if (result.status === 429) {
        const seconds = Number.isInteger(result.retry_after) && result.retry_after! > 0 ? Math.min(3600, result.retry_after!) : 30;
        setNow(Date.now()); setDeadline(Date.now() + seconds * 1000); setNotice("请求受限，请稍后重试");
      } else if (result.status === 409 && result.code === "no_live_session") setNotice("该成员当前没有在线会话");
      else if (result.status === 503 && result.code === "ai_disabled") setDisabledByService(true);
      else setNotice("重新总结失败，请稍后重试");
    } catch { if (epoch === generation.current) setNotice("重新总结失败，请稍后重试"); }
    finally { if (epoch === generation.current) { busy.current = false; setPending(false); } }
  };
  // The summary only says what the member is doing; whether it is doing it is the activity chip.
  const refreshLabel = pending ? "请求中…" : remaining ? `重新总结（${remaining} 秒）` : "重新总结";
  const old = aiIsOld(ai, now);
  return <span className={`team-service-ai${old ? " is-old" : ""}`} data-ai-view={compact ? "row" : "detail"}>
    {(enabled === false || disabledByService) && <span>AI 摘要未启用</span>}
    {ai ? <><span className="team-service-ai-summary" title={ai.summary}>{ai.summary || "暂无 AI 摘要"}</span>
      <small title={ai.model ? `AI 摘要 · 由 ${ai.model} 生成` : "AI 摘要"}><span className="team-service-ai-label">AI 摘要 · </span>{relativeTime(ai.since ?? ai.updatedAt, now)}{old && <b className="team-service-ai-old" title="超过 30 分钟没有更新，可能已过时">旧</b>}</small>
      {!compact && ai.evidence && <details><summary>AI 摘要依据</summary><pre>{ai.evidence}</pre></details>}
    </> : enabled !== false && !disabledByService && <span>暂无 AI 摘要</span>}
    {target && <button type="button" aria-label={compact ? refreshLabel : undefined} title={compact ? refreshLabel : undefined}
      disabled={pending || remaining > 0 || enabled === false || disabledByService} onClick={event => {event.preventDefault(); event.stopPropagation(); void refresh();}}>
      {compact ? <RefreshCw size={12}/> : refreshLabel}
    </button>}
    {notice && <span role="status" title={compact ? notice : undefined}>{notice}</span>}
  </span>;
}
