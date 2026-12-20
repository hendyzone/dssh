import { Pin } from "lucide-react";
import { Button } from "./ui/button";

export interface PanelPinButtonProps {
  pinned: boolean;
  disabled?: boolean;
  onToggle: () => void;
}

export default function PanelPinButton({
  pinned,
  disabled = false,
  onToggle,
}: PanelPinButtonProps) {
  const label = pinned ? "取消固定" : "固定到当前会话";
  return (
    <Button
      variant={pinned ? "secondary" : "ghost"}
      size={pinned ? "sm" : "icon-sm"}
      type="button"
      className={`panel-pin-btn${pinned ? " is-pinned" : ""}`}
      aria-pressed={pinned}
      data-pinned={String(pinned)}
      aria-label={label}
      title={label}
      disabled={!pinned && disabled}
      onClick={onToggle}
    >
      <Pin
        size={14}
        fill={pinned ? "currentColor" : "none"}
        aria-hidden="true"
      />
      {pinned && <span className="panel-pin-label">已固定</span>}
    </Button>
  );
}
