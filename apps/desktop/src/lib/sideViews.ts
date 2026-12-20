import {
  panelDefinition,
  railPanels,
  type PanelId,
  type PanelLayout,
  type PanelSide,
} from "./sidePanelLayout";

export const SIDE_VIEWS_KEY = "dssh.side-views.v1";
export const SIDE_VIEWS_EVENT = "dssh-side-views-changed";

export interface SideViewsState {
  left: PanelId | null;
  right: PanelId | null;
  lastLeft: PanelId | null;
  lastRight: PanelId | null;
}

const isPanelId = (value: unknown): value is PanelId =>
  typeof value === "string" && panelDefinition(value) !== undefined;

export function defaultSideViews(layout: PanelLayout): SideViewsState {
  const side = layout.connections?.side ?? "left";
  return side === "right"
    ? { left: null, right: "connections", lastLeft: null, lastRight: "connections" }
    : { left: "connections", right: null, lastLeft: "connections", lastRight: null };
}

function isUsable(
  id: PanelId | null,
  layout: PanelLayout,
  availableIds?: ReadonlySet<PanelId>,
): id is PanelId {
  if (!id) return false;
  const pref = layout[id];
  if (!pref || pref.hidden) return false;
  if (availableIds && !availableIds.has(id)) return false;
  return true;
}

/**
 * Reconcile open views with the current panel layout and plugin availability:
 * - hidden or unavailable open views are closed immediately;
 * - an open view moved to the opposite side follows to its new side (replacing that side's view).
 */
export function reconcileSideViews(
  state: SideViewsState,
  layout: PanelLayout,
  availableIds?: ReadonlySet<PanelId>,
): SideViewsState {
  let left = isUsable(state.left, layout, availableIds) ? state.left : null;
  let right = isUsable(state.right, layout, availableIds) ? state.right : null;
  let lastLeft = state.lastLeft;
  let lastRight = state.lastRight;

  const leftMovedToRight = left && layout[left].side === "right" ? left : null;
  const rightMovedToLeft = right && layout[right].side === "left" ? right : null;

  if (leftMovedToRight && rightMovedToLeft) {
    left = rightMovedToLeft;
    right = leftMovedToRight;
    lastLeft = left;
    lastRight = right;
  } else if (leftMovedToRight) {
    left = null;
    right = leftMovedToRight;
    lastRight = leftMovedToRight;
  } else if (rightMovedToLeft) {
    right = null;
    left = rightMovedToLeft;
    lastLeft = rightMovedToLeft;
  }

  if (
    left === state.left &&
    right === state.right &&
    lastLeft === state.lastLeft &&
    lastRight === state.lastRight
  ) {
    return state;
  }
  return { left, right, lastLeft, lastRight };
}

export function normalizeSideViews(
  raw: unknown,
  layout: PanelLayout,
  availableIds?: ReadonlySet<PanelId>,
): SideViewsState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return reconcileSideViews(defaultSideViews(layout), layout, availableIds);
  }
  const source = raw as Record<string, unknown>;
  const left = isPanelId(source.left) ? source.left : null;
  const right = isPanelId(source.right) ? source.right : null;
  const lastLeft = isPanelId(source.lastLeft) ? source.lastLeft : left;
  const lastRight = isPanelId(source.lastRight) ? source.lastRight : right;
  return reconcileSideViews({ left, right, lastLeft, lastRight }, layout, availableIds);
}

export function loadSideViews(
  layout: PanelLayout,
  availableIds?: ReadonlySet<PanelId>,
): SideViewsState {
  try {
    const raw = localStorage.getItem(SIDE_VIEWS_KEY);
    if (!raw) return reconcileSideViews(defaultSideViews(layout), layout, availableIds);
    return normalizeSideViews(JSON.parse(raw), layout, availableIds);
  } catch {
    return reconcileSideViews(defaultSideViews(layout), layout, availableIds);
  }
}

export function saveSideViews(state: SideViewsState): void {
  try {
    localStorage.setItem(SIDE_VIEWS_KEY, JSON.stringify(state));
  } catch {
    /* storage is optional */
  }
}

export function toggleSideView(
  state: SideViewsState,
  layout: PanelLayout,
  id: PanelId,
): SideViewsState {
  const pref = layout[id];
  if (!pref || pref.hidden) return state;
  const side = pref.side;
  if (side === "left") {
    return state.left === id
      ? { ...state, left: null, lastLeft: id }
      : { ...state, left: id, lastLeft: id };
  }
  return state.right === id
    ? { ...state, right: null, lastRight: id }
    : { ...state, right: id, lastRight: id };
}

export function openSideView(
  state: SideViewsState,
  layout: PanelLayout,
  id: PanelId,
): SideViewsState {
  const pref = layout[id];
  if (!pref || pref.hidden) return state;
  return pref.side === "left"
    ? { ...state, left: id, lastLeft: id }
    : { ...state, right: id, lastRight: id };
}

export function closeSide(state: SideViewsState, side: PanelSide): SideViewsState {
  if (side === "left") {
    return state.left === null ? state : { ...state, left: null, lastLeft: state.left };
  }
  return state.right === null ? state : { ...state, right: null, lastRight: state.right };
}

export function toggleSide(
  state: SideViewsState,
  layout: PanelLayout,
  side: PanelSide,
  availableIds?: ReadonlySet<PanelId>,
): SideViewsState {
  const current = side === "left" ? state.left : state.right;
  if (current !== null) return closeSide(state, side);
  const last = side === "left" ? state.lastLeft : state.lastRight;
  const target =
    isUsable(last, layout, availableIds) && layout[last].side === side
      ? last
      : railPanels(layout, side).find((item) => !availableIds || availableIds.has(item.id))?.id ?? null;
  if (!target) return state;
  return side === "left"
    ? { ...state, left: target, lastLeft: target }
    : { ...state, right: target, lastRight: target };
}

/** Views whose content follows the active terminal pane and can be pinned to a session. */
export const PINNABLE_VIEWS: ReadonlySet<PanelId> = new Set<PanelId>([
  "sftp",
  "tmux",
  "team",
  "collaboration",
  "changes",
  "tasks",
  "forward",
  "monitor",
]);

export function isPinnableView(id: PanelId): boolean {
  return PINNABLE_VIEWS.has(id);
}

/** Per-view pinned session (pane ID), kept in memory only (not persisted across restarts). */
export type PinnedSideViews = Partial<Record<PanelId, string>>;

export function resolvePinnedPane(
  view: PanelId,
  pinned: PinnedSideViews,
  livePaneIds: ReadonlySet<string>,
  activePaneId: string | undefined,
): { paneId: string | undefined; isPinned: boolean } {
  const pinnedPaneId = isPinnableView(view) ? pinned[view] : undefined;
  if (pinnedPaneId && livePaneIds.has(pinnedPaneId)) {
    return { paneId: pinnedPaneId, isPinned: true };
  }
  return { paneId: activePaneId, isPinned: false };
}

export function pruneClosedPinnedViews(
  pinned: PinnedSideViews,
  livePaneIds: ReadonlySet<string>,
): { next: PinnedSideViews; closedViews: PanelId[] } {
  const closedViews: PanelId[] = [];
  let changed = false;
  const next: PinnedSideViews = {};
  for (const [key, paneId] of Object.entries(pinned) as [PanelId, string | undefined][]) {
    if (!paneId) continue;
    if (livePaneIds.has(paneId)) {
      next[key] = paneId;
    } else {
      closedViews.push(key);
      changed = true;
    }
  }
  return changed ? { next, closedViews } : { next: pinned, closedViews };
}
