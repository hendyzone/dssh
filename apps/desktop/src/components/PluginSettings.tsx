import type { PluginId } from "../types";
import { BUILTIN_PLUGINS } from "../lib/plugins";
import { Button } from "./ui/button";
import "./PluginSettings.css";

export default function PluginSettings({ flags, onChange, onConfigureTeam }: {
  flags: Record<PluginId, boolean>;
  onChange: (id: PluginId, enabled: boolean) => void;
  onConfigureTeam?: () => void;
}) {
  return <ul className="plugin-settings">
    {BUILTIN_PLUGINS.map(({ id, name, summary }) => <li key={id}>
      <div className="plugin-settings-description">
        <strong>{name}</strong>
        <span>{summary}</span>
      </div>
      {id === "team" && flags.team && onConfigureTeam &&
        <Button size="sm" variant="outline" onClick={onConfigureTeam}>配置团队服务</Button>}
      <label className="plugin-settings-toggle" data-enabled={flags[id]}>
        <input type="checkbox" role="switch" aria-label={`启用 ${name}`} checked={flags[id]}
          onChange={event => onChange(id, event.target.checked)}/>
        {flags[id] ? "已启用" : "未启用"}
      </label>
    </li>)}
  </ul>;
}
