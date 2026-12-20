import { useEffect, useState, type RefObject } from "react";

/** Below this terminal-area width the side panels float as drawers instead of squeezing the terminal. */
export const DRAWER_BREAKPOINT = 640;

export interface DrawerState {
  left: boolean;
  right: boolean;
}

const LEFT_WIDTH_SELECTORS = [".connections-dock-left .sidebar", ".panel-dock-left"];
const RIGHT_WIDTH_SELECTORS = [".connections-dock-right .sidebar", ".panel-dock-right"];

function dockWidth(shell: HTMLElement, selectors: string[]): number {
  for (const selector of selectors) {
    const element = shell.querySelector<HTMLElement>(selector);
    if (!element) continue;
    const inline = Number.parseFloat(element.style.width);
    if (Number.isFinite(inline) && inline > 0) return inline;
    const rect = element.getBoundingClientRect();
    if (rect.width > 0) return rect.width;
  }
  return 0;
}

/**
 * Decide each side's drawer state from the width the terminal would have if both open
 * side panels stayed docked. Widths are the panels' intended inline widths, so making a
 * panel a drawer never feeds back into the calculation (no oscillation at the threshold).
 */
export function useDrawerLayout(
  ref: RefObject<HTMLElement | null>,
  leftOpen: boolean,
  rightOpen: boolean,
): DrawerState {
  const [drawers, setDrawers] = useState<DrawerState>({ left: false, right: false });
  useEffect(() => {
    const shell = ref.current;
    if (!shell) return;
    const measure = () => {
      const rect = shell.getBoundingClientRect();
      // jsdom has no layout engine (width 0): keep the docked layout unless a real width is measured.
      const shellWidth = rect.width > 0 ? rect.width : Number.POSITIVE_INFINITY;
      const leftWidth = leftOpen ? dockWidth(shell, LEFT_WIDTH_SELECTORS) : 0;
      const rightWidth = rightOpen ? dockWidth(shell, RIGHT_WIDTH_SELECTORS) : 0;
      const mainWithBoth = shellWidth - leftWidth - rightWidth;
      const right = rightOpen && mainWithBoth < DRAWER_BREAKPOINT;
      const mainWithoutRight = shellWidth - leftWidth;
      const left = leftOpen && mainWithoutRight < DRAWER_BREAKPOINT;
      setDrawers((previous) =>
        previous.left === left && previous.right === right
          ? previous
          : { left, right },
      );
    };
    measure();
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : null;
    if (observer) {
      observer.observe(shell);
      shell
        .querySelectorAll(".connections-dock, .panel-dock, .connections-dock .sidebar")
        .forEach((element) => observer.observe(element));
    }
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [ref, leftOpen, rightOpen]);
  return drawers;
}
