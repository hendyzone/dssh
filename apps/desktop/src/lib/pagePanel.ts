import { sessionTeamProject, type PaneTeamService } from "./tmuxGroups";
import { insertIntoTerminal } from "./terminalRegistry";
import type { SessionInfo } from "../types";

/** The configured page of the side panel, or undefined when empty or not an acceptable address. */
export function parsePagePanelUrl(value: unknown): URL | undefined {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value.trim())) return;
  try {
    const url = new URL(value.trim());
    return url.username || url.password ? undefined : url;
  } catch {
    return;
  }
}

export function pagePanelAddress(value: unknown, project: string, theme: "dark" | "light"): string | undefined {
  const url = parsePagePanelUrl(value);
  if (!url) return;
  url.searchParams.set("project", project);
  url.searchParams.set("theme", theme);
  return url.href;
}

/** One line of plain text: nothing left that a terminal could read as Enter or an escape sequence. */
export function cleanReplyText(text: string): string {
  return text
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, "")
    .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]+/g, " ")
    .trim();
}

export type PageMessage =
  | { type: "waiting"; count: number }
  | { type: "reply"; text: string; id: string };

/** Only the given frame's window is heard, and only exactly shaped messages. */
export function parsePageMessage(
  event: Pick<MessageEvent, "source" | "data">,
  frame: Window | null | undefined,
): PageMessage | null {
  if (!frame || event.source !== frame) return null;
  const data = event.data as Record<string, unknown> | null;
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const keys = Object.keys(data).sort().join();
  if (data.type === "panel:waiting" && keys === "count,type") {
    const count = data.count;
    return typeof count === "number" && Number.isInteger(count) && count >= 0 && count <= 99
      ? { type: "waiting", count }
      : null;
  }
  if (data.type === "panel:reply" && keys === "id,text,type") {
    const { id, text } = data;
    if (typeof id !== "string" || id.length > 100 || typeof text !== "string") return null;
    const cleaned = cleanReplyText(text);
    const length = [...cleaned].length;
    return length >= 1 && length <= 500 ? { type: "reply", text: cleaned, id } : null;
  }
  return null;
}

/**
 * Put a reply on the input line of `pane`, never sending it. Refused unless the pane is still
 * matched to the project the page was shown for (no profile or first-project fallback).
 */
export function insertPageReply(
  pane: SessionInfo | undefined,
  project: string,
  service: PaneTeamService,
  text: string,
): boolean {
  if (!pane || sessionTeamProject(pane, service) !== project) return false;
  const line = cleanReplyText(text);
  return !!line && insertIntoTerminal(pane.id, line);
}
