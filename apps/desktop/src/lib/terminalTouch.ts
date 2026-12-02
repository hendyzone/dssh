import type { Terminal } from "ghostty-web";
import { terminalScroll } from "./terminalWheel";

const DRAG_THRESHOLD = 8;
const RELEASE_WINDOW_MS = 80;
const DECAY_MS = 160;
const MIN_SPEED = 0.03;
const MAX_SPEED = 3;

interface Drag {
  id: number;
  startX: number;
  startY: number;
  lastY: number;
  lastTime: number;
  velocity: number;
  moved: boolean;
  scrolling: boolean;
  residualPixels: number;
  reporting: boolean;
}

function movedBeyondThreshold(gesture: Drag, point: Touch) {
  return Math.abs(point.clientX - gesture.startX) > DRAG_THRESHOLD ||
    Math.abs(point.clientY - gesture.startY) > DRAG_THRESHOLD;
}

export function attachTerminalTouch(
  terminal: Terminal,
  root: HTMLElement,
  enabled: () => boolean,
) {
  const scroll = terminalScroll(terminal, root);
  let drag: Drag | undefined;
  let multipleTouches = false;
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    frame = 0;
  };

  const scrollPixels = (gesture: Drag, delta: number, point: Touch) => {
    const reporting = scroll.isReporting(false);
    if (reporting !== gesture.reporting) gesture.residualPixels = 0;
    gesture.reporting = reporting;
    const metrics = scroll.metrics();
    const pixels = gesture.residualPixels + delta;
    const whole = Math.trunc(pixels / metrics.lineHeight);
    gesture.residualPixels = pixels - whole * metrics.lineHeight;
    if (whole && reporting) scroll.report(whole, point, metrics);
    if (whole && !reporting) terminal.scrollLines(whole);
  };

  const start = (event: TouchEvent) => {
    // Suppress compatibility mouse events, which also focus Ghostty's input.
    event.preventDefault();
    stop();
    if (event.touches.length !== 1) {
      multipleTouches = true;
      drag = undefined;
      return;
    }
    if (!enabled() || multipleTouches) return;
    const point = event.touches[0];
    drag = {
      id: point.identifier,
      startX: point.clientX,
      startY: point.clientY,
      lastY: point.clientY,
      lastTime: event.timeStamp,
      velocity: 0,
      moved: false,
      scrolling: false,
      residualPixels: 0,
      reporting: scroll.isReporting(false),
    };
  };

  const move = (event: TouchEvent) => {
    if (!drag || event.touches.length !== 1 || !enabled()) return;
    const point = event.touches[0];
    if (point.identifier !== drag.id) return;
    const vertical = point.clientY - drag.startY;
    drag.moved ||= movedBeyondThreshold(drag, point);
    if (!drag.scrolling) {
      if (Math.abs(vertical) <= DRAG_THRESHOLD || Math.abs(vertical) <= Math.abs(point.clientX - drag.startX)) return;
      drag.scrolling = true;
    }
    event.preventDefault();
    const delta = drag.lastY - point.clientY;
    const elapsed = Math.max(1, event.timeStamp - drag.lastTime);
    drag.velocity = Math.max(-MAX_SPEED, Math.min(MAX_SPEED, delta / elapsed));
    drag.lastY = point.clientY;
    drag.lastTime = event.timeStamp;
    scrollPixels(drag, delta, point);
  };

  const coast = (gesture: Drag, point: Touch, time: number) => {
    const tick = (now: number) => {
      frame = 0;
      if (!enabled() || scroll.isReporting(false)) return;
      const elapsed = Math.max(0, now - time);
      const decay = Math.exp(-elapsed / DECAY_MS);
      scrollPixels(gesture, gesture.velocity * DECAY_MS * (1 - decay), point);
      gesture.velocity *= decay;
      time = now;
      const offset = terminal.getViewportY();
      const atEdge = gesture.velocity > 0 ? offset === 0 : offset >= terminal.getScrollbackLength();
      if (!atEdge && Math.abs(gesture.velocity) >= MIN_SPEED) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  };

  const end = (event: TouchEvent) => {
    // Ghostty focuses unconditionally from the canvas touchend listener.
    event.preventDefault();
    event.stopPropagation();
    const gesture = drag;
    drag = undefined;
    if (!event.touches.length) multipleTouches = false;
    if (!gesture || !enabled()) return;
    const point = Array.from(event.changedTouches).find((touch) => touch.identifier === gesture.id);
    if (!point) return;
    if (!event.touches.length && !gesture.moved && !movedBeyondThreshold(gesture, point)) {
      terminal.focus();
    }
    if (!gesture.scrolling || gesture.reporting ||
      event.timeStamp - gesture.lastTime > RELEASE_WINDOW_MS || Math.abs(gesture.velocity) < MIN_SPEED) return;
    coast(gesture, point, event.timeStamp);
  };

  const cancel = () => {
    drag = undefined;
    multipleTouches = false;
    stop();
  };

  root.addEventListener("touchstart", start, { passive: false });
  root.addEventListener("touchmove", move, { passive: false });
  root.addEventListener("touchend", end, { capture: true, passive: false });
  root.addEventListener("touchcancel", cancel);
  return {
    stop,
    dispose() {
      cancel();
      root.removeEventListener("touchstart", start);
      root.removeEventListener("touchmove", move);
      root.removeEventListener("touchend", end, true);
      root.removeEventListener("touchcancel", cancel);
    },
  };
}
