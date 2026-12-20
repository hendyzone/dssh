import { ChevronDown, ChevronRight } from "lucide-react";
import type { BoardSource } from "../lib/taskLookup";
import type { LeadPanelSelf } from "../lib/teamLead";
import { useLeadFocus, useLeadFocusCollapsed, type LeadMemberLike } from "../lib/leadFocus";
import "./LeadFocus.css";

export default function LeadFocus({
  source,
  project,
  members,
  self,
  onOpenTaskDetail,
  interval,
}: {
  source?: BoardSource;
  project: string;
  members: readonly LeadMemberLike[];
  self?: LeadPanelSelf;
  onOpenTaskDetail?: (project: string, code: string) => void;
  interval?: number;
}) {
  const { snapshot, error } = useLeadFocus(source, project, members, self, interval);
  const [collapsed, setCollapsed] = useLeadFocusCollapsed();
  if (!source || !project) return null;

  if (error) {
    return (
      <section className="lead-focus" aria-label="Lead 关注">
        <div className="lead-focus-header">
          <strong>Lead 关注</strong>
        </div>
        <p role="status" className="lead-focus-error">看板暂不可用</p>
      </section>
    );
  }

  const visibleGroups = snapshot?.groups.filter(g => g.items.length > 0) ?? [];
  if (!visibleGroups.length) return null;

  const totalCount = visibleGroups.reduce((sum, g) => sum + g.total, 0);

  return (
    <section className="lead-focus" aria-label="Lead 关注">
      <div className="lead-focus-header">
        <button
          type="button"
          className="lead-focus-toggle"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? <ChevronRight size={13} aria-hidden="true" className="lead-focus-chevron" /> : <ChevronDown size={13} aria-hidden="true" className="lead-focus-chevron" />}
          <strong>Lead 关注</strong>
          {collapsed && <small className="lead-focus-total">{totalCount} 项</small>}
        </button>
      </div>
      {!collapsed && (
        <div className="lead-focus-groups">
          {visibleGroups.map(group => (
            <div className={`lead-focus-group is-${group.key}`} key={group.key}>
              <div className="lead-focus-group-head">
                <span>{group.label}</span>
                {group.overflow > 0 && <small className="lead-focus-overflow">另有 {group.overflow} 项</small>}
              </div>
              <ul className="lead-focus-list">
                {group.items.map(item => (
                  <li key={`${item.project}/${item.code}`}>
                    <button
                      type="button"
                      className="lead-focus-item"
                      disabled={!onOpenTaskDetail}
                      title={`${item.project}/${item.code} ${item.title}`}
                      onClick={() => onOpenTaskDetail?.(item.project, item.code)}
                    >
                      <span className="lead-focus-code">{item.project}/{item.code}</span>
                      <span className="lead-focus-title">{item.title}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
