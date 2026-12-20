import { useEffect, useState, type RefObject } from "react";

/** Below this workspace width the side panels float as drawers instead of squeezing the terminal. */
export const DRAWER_BREAKPOINT = 640;

export function useDrawerLayout(ref: RefObject<HTMLElement | null>): boolean {
  const [drawer, setDrawer] = useState(false);
  useEffect(() => {
    const measure = () => {
      const rect = ref.current?.getBoundingClientRect();
      const width = rect && rect.width > 0 ? rect.width : window.innerWidth;
      setDrawer(width < DRAWER_BREAKPOINT);
    };
    measure();
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : null;
    if (ref.current) observer?.observe(ref.current);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [ref]);
  return drawer;
}
