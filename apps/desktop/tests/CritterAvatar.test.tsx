import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import CritterAvatar, { CRITTER_SPECIES, teamCritterSpecies } from "../src/components/CritterAvatar";
import TeamMemberAvatar from "../src/components/TeamMemberAvatar";
import SettingsModal from "../src/components/SettingsModal";
import { defaultSettings, loadSettings, saveSettings } from "../src/store";
import type { TeamAvatarStatus } from "../src/lib/teamAvatar";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const states = ["working", "idle", "done", "blocked", "error", "unknown"] as const;
const status = (state: (typeof states)[number], label = `状态-${state}`): TeamAvatarStatus => ({ state, source: "program", label });

function memberForSpecies(target: string) {
  for (let i = 0; i < 10000; i++) {
    const id = `member-${i}`;
    if (teamCritterSpecies(id) === target) return id;
  }
  throw new Error(`no member id for ${target}`);
}

beforeEach(() => localStorage.clear());

it("renders all ten species across all six states with accessible status labels", () => {
  const seen = new Set<string>();
  for (const species of CRITTER_SPECIES) {
    const id = memberForSpecies(species);
    seen.add(teamCritterSpecies(id));
    for (const state of states) {
      const view = render(<CritterAvatar memberId={id} status={status(state)} motionEnabled={false} />);
      const svg = screen.getByRole("img");
      expect(svg.getAttribute("aria-label")).toBe(`状态-${state}`);
      expect(svg.querySelector("title")?.textContent).toBe(`状态-${state}`);
      expect(svg.querySelectorAll("[data-avatar-mail-anchor]")).toHaveLength(1);
      expect(svg.querySelector("[data-avatar-mail-anchor]")?.getAttribute("x")).toBe("13");
      expect(svg.querySelector("[data-avatar-mail-anchor]")?.getAttribute("y")).toBe("-3");
      expect(svg.querySelector(".team-avatar-ground")).toBeTruthy();
      expect(svg.getAttribute("viewBox")).toBe("0 0 28 32");
      expect(svg.getAttribute("shape-rendering")).toBe("crispEdges");
      const wrapper = svg.closest("[data-state]")!;
      expect(wrapper.getAttribute("data-state")).toBe(state);
      expect(wrapper.getAttribute("data-motion")).toBe("off");
      expect(wrapper.getAttribute("data-critter-species")).toBe(species);
      if (state === "idle") expect(svg.querySelector(".team-avatar-sleep")).toBeTruthy();
      if (state === "done") expect(svg.querySelectorAll(".team-avatar-symbol").length).toBeGreaterThan(0);
      if (state === "blocked") expect(svg.querySelectorAll(".team-avatar-symbol").length).toBeGreaterThan(0);
      if (state === "error") expect(svg.querySelectorAll(".team-avatar-symbol").length).toBeGreaterThan(0);
      if (state === "unknown") expect(svg.querySelectorAll(".team-avatar-symbol").length).toBeGreaterThan(0);
      view.unmount();
    }
  }
  expect(seen.size).toBe(10);
  expect(new Set(CRITTER_SPECIES).size).toBe(10);
});

it("assigns a stable species per member id and spreads different ids across species", () => {
  for (const id of ["worker-a", "worker-b", "alpha-lead", "beta-lead", "dcollab-w1"]) {
    expect(teamCritterSpecies(id)).toBe(teamCritterSpecies(id));
  }
  const spread = new Set(Array.from({ length: 200 }, (_, i) => teamCritterSpecies(`member-${i}`)));
  expect(spread.size).toBe(10);
});

it("keeps the people theme identical to the default artwork", () => {
  for (const state of states) {
    const first = render(<TeamMemberAvatar memberId="worker" status={status(state)} motionEnabled={false} />);
    const defaultHtml = first.container.innerHTML;
    first.unmount();
    const second = render(<TeamMemberAvatar memberId="worker" status={status(state)} theme="people" motionEnabled={false} />);
    expect(second.container.innerHTML).toBe(defaultHtml);
    expect(second.container.querySelector(".critter-avatar")).toBeNull();
    expect(second.container.querySelector(".team-avatar-shirt")).toBeTruthy();
    second.unmount();
  }
  const critter = render(<TeamMemberAvatar memberId="worker" status={status("working")} theme="critters" motionEnabled={false} />);
  expect(critter.container.querySelector(".critter-avatar")).toBeTruthy();
  expect(critter.container.querySelector(".team-avatar-shirt")).toBeNull();
  critter.unmount();
});

it("defaults the avatar theme to people and persists the settings choice across remount", () => {
  localStorage.setItem("dssh.settings", JSON.stringify({ themeId: "tokyo-night", fontSize: 14 }));
  expect(defaultSettings().teamAvatarTheme).toBe("people");
  expect(loadSettings().teamAvatarTheme).toBe("people");
  function Harness() {
    const [settings, setSettings] = useState(loadSettings);
    return <SettingsModal settings={settings} onClose={() => {}} onChange={next => { saveSettings(next); setSettings(next); }} />;
  }
  const view = render(<Harness />);
  const people = screen.getByRole("radio", { name: "小人" }) as HTMLInputElement;
  const critters = screen.getByRole("radio", { name: "口袋精灵" }) as HTMLInputElement;
  expect(people.checked).toBe(true);
  expect(critters.checked).toBe(false);
  fireEvent.click(critters);
  expect(critters.checked).toBe(true);
  expect(loadSettings().teamAvatarTheme).toBe("critters");
  view.unmount();
  const again = render(<Harness />);
  expect((screen.getByRole("radio", { name: "口袋精灵" }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: "小人" }));
  expect(loadSettings().teamAvatarTheme).toBe("people");
  again.unmount();
});
