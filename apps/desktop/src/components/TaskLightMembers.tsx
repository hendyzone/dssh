import type { TaskLightMember } from "../lib/taskLookup";
import "./TaskLightMembers.css";

const STATE_CLASS = new Set(["waiting", "running", "closed"]);

/** Read-only list of light members attached to a task card. Renders nothing when empty. */
export default function TaskLightMembers({ members, compact = false }: {
  members?: TaskLightMember[];
  compact?: boolean;
}) {
  if (!members?.length) return null;
  return (
    <div className={`task-light-members${compact ? " is-compact" : ""}`} aria-label="轻成员">
      <strong>轻成员</strong>
      <ul>
        {members.map(m => {
          const toolModel = [m.tool, m.model].filter(Boolean).join("/");
          const stateTone = STATE_CLASS.has(m.state) ? m.state : "waiting";
          return (
            <li key={m.name} className="task-light-member-row">
              <span className="task-light-member-name">{m.name}</span>
              {m.role && <span className="task-light-member-role">{m.role}</span>}
              {toolModel && <span className="task-light-member-tool">{toolModel}</span>}
              <span className={`task-light-member-state is-${stateTone}`}>{m.state}</span>
              <span className="task-light-member-runs">{m.runs} 轮</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
