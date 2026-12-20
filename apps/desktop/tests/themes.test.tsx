import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { THEMES, applyTheme, getTheme, themeCategory } from "../src/themes";
import { loadSettings } from "../src/store";
import SettingsModal from "../src/components/SettingsModal";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

it("preserves legacy themes and applies separate UI and terminal palettes", () => {
  expect(new Set(THEMES.map((t) => t.id)).size).toBe(THEMES.length);
  expect(THEMES).toHaveLength(20);
  expect(THEMES[0].id).toBe("graphite");
  expect(getTheme("nord").id).toBe("graphite");
  expect(getTheme("unknown").id).toBe("graphite");
  expect(getTheme("hybrid-emerald").id).toBe("hybrid-github");
  expect(getTheme("hybrid-blue").id).toBe("hybrid-github");
  expect(getTheme("hybrid-paper").id).toBe("hybrid-github");
  expect(getTheme("hybrid-rose").id).toBe("hybrid-github");
  const mixed = getTheme("hybrid-github");
  expect(themeCategory(mixed)).toBe("mixed");
  expect(mixed.ui.panel).not.toBe(mixed.term.background);
  applyTheme(mixed);
  expect(document.documentElement.style.getPropertyValue("--term-bg")).toBe(
    mixed.term.background,
  );
  expect(document.documentElement.style.getPropertyValue("--ui-panel")).toBe(
    mixed.ui.panel,
  );
  expect(getTheme("one-dark-pro").term.brightBlue).toBe("#4dc4ff");
  expect(getTheme("monokai-pro").term.red).toBe("#ff6188");
});

it("filters mixed themes, searches by name and selects a preset", () => {
  const onChange = vi.fn();
  const { container } = render(
    <SettingsModal
      settings={{ themeId: "graphite", fontSize: 14, fontFamily: "monospace" }}
      onChange={onChange}
      onClose={() => {}}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "明暗混合", exact: true }),
  );
  expect(
    container.querySelectorAll(".theme-card").length ||
      document.querySelectorAll(".theme-card").length,
  ).toBe(3);
  fireEvent.click(screen.getByRole("button", { name: /GitHub · 柔夜/ }));
  expect(onChange).toHaveBeenCalledWith(
    expect.objectContaining({ themeId: "hybrid-github" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "全部", exact: true }));
  fireEvent.change(screen.getByLabelText("搜索主题"), {
    target: { value: "One Dark Pro" },
  });
  expect(document.querySelectorAll(".theme-card")).toHaveLength(1);
  expect(screen.getByRole("button", { name: /One Dark Pro/ })).toBeTruthy();
});

it("normalizes legacy theme ids when loading settings and marks the migrated theme active", () => {
  localStorage.setItem("dssh.settings", JSON.stringify({ themeId: "hybrid-blue" }));
  const settings = loadSettings();
  expect(settings.themeId).toBe("hybrid-github");
  render(
    <SettingsModal
      settings={settings}
      onChange={() => {}}
      onClose={() => {}}
    />,
  );
  const card = screen.getByRole("button", { name: /GitHub · 柔夜/ });
  expect(card.textContent).toContain("使用中");
  expect(card.getAttribute("aria-pressed")).toBe("true");
});
