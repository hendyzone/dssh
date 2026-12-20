import { useEffect, useState } from "react";
import { projectDisplayTitle } from "./teamServiceProjects";
import type { TeamServiceState } from "./teamService";

export const PROJECT_ALIAS_KEY = "dssh.project-aliases.v1";
export const PROJECT_ALIAS_EVENT = "dssh-project-aliases-changed";
export const PROJECT_ALIAS_MAX_LENGTH = 32;

export type ProjectAliases = Record<string, string>;

export function normalizeProjectAlias(value: string): string {
  return value.trim().slice(0, PROJECT_ALIAS_MAX_LENGTH);
}

export function loadProjectAliases(): ProjectAliases {
  try {
    const raw = JSON.parse(localStorage.getItem(PROJECT_ALIAS_KEY) ?? "null");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const aliases: ProjectAliases = {};
    for (const [project, value] of Object.entries(raw)) {
      if (typeof value !== "string") continue;
      const alias = normalizeProjectAlias(value);
      if (project && alias) aliases[project] = alias;
    }
    return aliases;
  } catch {
    return {};
  }
}

export function saveProjectAliases(aliases: ProjectAliases): void {
  const clean: ProjectAliases = {};
  for (const [project, value] of Object.entries(aliases)) {
    const alias = normalizeProjectAlias(value);
    if (project && alias) clean[project] = alias;
  }
  try {
    localStorage.setItem(PROJECT_ALIAS_KEY, JSON.stringify(clean));
  } catch {
    /* storage is optional */
  }
  window.dispatchEvent(new Event(PROJECT_ALIAS_EVENT));
}

export function saveProjectAlias(project: string, value: string): void {
  const aliases = loadProjectAliases();
  const alias = normalizeProjectAlias(value);
  if (alias) aliases[project] = alias;
  else delete aliases[project];
  saveProjectAliases(aliases);
}

export function useProjectAliases(): ProjectAliases {
  const [aliases, setAliases] = useState(loadProjectAliases);
  useEffect(() => {
    const sync = () => setAliases(loadProjectAliases());
    window.addEventListener(PROJECT_ALIAS_EVENT, sync);
    window.addEventListener("storage", sync);
    sync();
    return () => {
      window.removeEventListener(PROJECT_ALIAS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return aliases;
}

/** One display-name rule for adventure cards and the team panel: alias, then service title, then project slug. */
export function projectDisplayName(
  project: string,
  aliases: ProjectAliases,
  service?: Pick<TeamServiceState, "snapshots">,
): string {
  return aliases[project] || (service ? projectDisplayTitle(project, service) : project);
}
