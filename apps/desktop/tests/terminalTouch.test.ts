import { createEvent, fireEvent } from "@testing-library/react";
import type { Terminal } from "ghostty-web";
import { expect, it, vi } from "vitest";
import { attachTerminalTouch } from "../src/lib/terminalTouch";

const finger = (identifier: number, clientX: number, clientY = 0) => ({
  identifier,
  clientX,
  clientY,
});

function setup() {
  const root = document.createElement("div");
  const canvas = document.createElement("canvas");
  root.append(canvas);
  const canvasTouchEnd = vi.fn();
  canvas.addEventListener("touchend", canvasTouchEnd);
  const terminal = { options: { fontSize: 14 }, scrollLines: vi.fn(), focus: vi.fn() };
  const commit = vi.fn();
  const gesture = attachTerminalTouch(terminal as unknown as Terminal, root, () => true, commit);
  return { canvas, terminal, commit, canvasTouchEnd, gesture };
}

it("focuses synchronously during a single-finger touchend", () => {
  const { canvas, terminal, commit, canvasTouchEnd, gesture } = setup();
  fireEvent.touchStart(canvas, { touches: [finger(1, 20, 50)] });
  expect(terminal.focus).not.toHaveBeenCalled();

  const end = createEvent.touchEnd(canvas, { touches: [], changedTouches: [finger(1, 24, 53)] });
  const focusPhases: number[] = [];
  terminal.focus.mockImplementation(() => focusPhases.push(end.eventPhase));
  expect(canvas.dispatchEvent(end)).toBe(false);
  expect(terminal.focus).toHaveBeenCalledTimes(1);
  expect(focusPhases).toEqual([Event.CAPTURING_PHASE]);
  expect(canvasTouchEnd).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
  gesture.dispose();
});

it("rescales from the initial span, clamps both limits, and commits once on release", () => {
  const { canvas, terminal, commit, canvasTouchEnd, gesture } = setup();
  const first = finger(1, 0);
  fireEvent.touchStart(canvas, { touches: [first] });
  fireEvent.touchStart(canvas, { touches: [first, finger(2, 100)] });
  expect(gesture.isPinching()).toBe(true);

  // Match identifiers even when the browser reports them in a different order.
  fireEvent.touchMove(canvas, { touches: [finger(2, 5), first] });
  expect(terminal.options.fontSize).toBe(8);
  fireEvent.touchMove(canvas, { touches: [first, finger(2, 300)] });
  expect(terminal.options.fontSize).toBe(24);
  fireEvent.touchMove(canvas, { touches: [first, finger(2, 80)] });
  expect(terminal.options.fontSize).toBe(11);
  expect(commit).not.toHaveBeenCalled();

  fireEvent.touchEnd(canvas, { touches: [first], changedTouches: [finger(2, 80)] });
  expect(gesture.isPinching()).toBe(false);
  expect(commit).toHaveBeenCalledExactlyOnceWith(11);
  const move = createEvent.touchMove(canvas, { touches: [finger(1, 0, 100)] });
  fireEvent(canvas, move);
  expect(move.defaultPrevented).toBe(true);
  fireEvent.touchEnd(canvas, { touches: [], changedTouches: [first] });
  expect(terminal.scrollLines).not.toHaveBeenCalled();
  expect(terminal.focus).not.toHaveBeenCalled();
  expect(canvasTouchEnd).not.toHaveBeenCalled();

  fireEvent.touchStart(canvas, { touches: [first] });
  fireEvent.touchEnd(canvas, { touches: [], changedTouches: [first] });
  expect(terminal.focus).toHaveBeenCalledTimes(1);
  expect(canvasTouchEnd).not.toHaveBeenCalled();
  gesture.dispose();
});

it("ignores a two-finger pan and saves the latest preview if Android cancels a pinch", () => {
  const { canvas, terminal, commit, canvasTouchEnd, gesture } = setup();
  fireEvent.touchStart(canvas, { touches: [finger(1, 0), finger(2, 100)] });
  fireEvent.touchMove(canvas, { touches: [finger(1, 0, 50), finger(2, 100, 50)] });
  expect(terminal.options.fontSize).toBe(14);
  fireEvent.touchMove(canvas, { touches: [finger(1, 0), finger(2, 75)] });
  fireEvent.touchCancel(canvas, { touches: [finger(1, 0)], changedTouches: [finger(2, 75)] });
  expect(commit).toHaveBeenCalledExactlyOnceWith(11);
  fireEvent.touchEnd(canvas, { touches: [], changedTouches: [finger(1, 0)] });
  expect(terminal.scrollLines).not.toHaveBeenCalled();
  expect(terminal.focus).not.toHaveBeenCalled();
  expect(canvasTouchEnd).not.toHaveBeenCalled();
  gesture.dispose();
});

it("scrolls a one-finger diagonal swipe without focusing the keyboard", () => {
  const { canvas, terminal, commit, canvasTouchEnd, gesture } = setup();
  const start = createEvent.touchStart(canvas, { touches: [finger(1, 20, 80)] });
  fireEvent(canvas, start);
  expect(start.defaultPrevented).toBe(true);
  fireEvent.touchMove(canvas, { touches: [finger(1, 30, 35)] });
  expect(terminal.scrollLines).toHaveBeenCalledWith(2);
  const end = createEvent.touchEnd(canvas, { touches: [], changedTouches: [finger(1, 30, 35)] });
  fireEvent(canvas, end);
  expect(end.defaultPrevented).toBe(true);
  expect(terminal.focus).not.toHaveBeenCalled();
  expect(canvasTouchEnd).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
  gesture.dispose();
});
