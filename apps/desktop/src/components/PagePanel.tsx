import { useLayoutEffect, useRef } from "react";
import { insertPageReply, parsePageMessage } from "../lib/pagePanel";
import type { PaneTeamService } from "../lib/tmuxGroups";
import type { SessionInfo } from "../types";
import { Button } from "./ui/button";
import { IconClose } from "./Icons";
import "./PagePanel.css";

interface FrameProps {
  src: string;
  project: string;
  pane: SessionInfo | undefined;
  service: PaneTeamService;
  onWaiting: (count: number) => void;
}

/** The sandboxed page. Keyed by address, so `project` is fixed for the life of one frame. */
export function PageFrame(props: FrameProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const latest = useRef(props);
  latest.current = props;
  // Layout effect: listening before the frame can load, so its first message is never missed.
  useLayoutEffect(() => {
    const { project, onWaiting } = latest.current;
    const receive = (event: MessageEvent) => {
      const target = frame.current?.contentWindow;
      const message = parsePageMessage(event, target);
      if (!message) return;
      if (message.type === "waiting") return onWaiting(message.count);
      const { pane, service } = latest.current;
      const ok = insertPageReply(pane, project, service, message.text);
      // The sandboxed page has the opaque origin "null", which cannot be named as a target.
      target!.postMessage({ type: "panel:replied", id: message.id, ok }, "*");
    };
    window.addEventListener("message", receive);
    return () => {
      window.removeEventListener("message", receive);
      onWaiting(0);
    };
  }, []);
  return <iframe ref={frame} title="图解" src={props.src} sandbox="allow-scripts" referrerPolicy="no-referrer"/>;
}

export default function PagePanel({ frame, onClose }: {
  /** Absent when the focused terminal belongs to no team project. */
  frame: FrameProps | undefined;
  onClose: () => void;
}) {
  return (
    <aside className="workspace-panel page-panel">
      <header data-panel-drag-handle tabIndex={0}>
        <strong>图解</strong>
        <Button variant="ghost" size="icon-sm" aria-label="关闭图解" onClick={onClose}>
          <IconClose />
        </Button>
      </header>
      {frame
        ? <PageFrame key={frame.src} {...frame}/>
        : <p className="workspace-hint">当前终端不属于任何团队项目</p>}
    </aside>
  );
}
