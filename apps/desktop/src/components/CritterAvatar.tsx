import type { CSSProperties, ReactNode } from "react";
import type { TeamAvatarStatus } from "../lib/teamAvatar";
import "./TeamMemberAvatar.css";

/** Ten original pixel critters, drawn on the same 28×32 integer grid as the people avatars. */
export const CRITTER_SPECIES = ["sprout", "spike", "cloud", "lantern", "rock", "shroom", "chick", "jelly", "firefly", "acorn"] as const;
export type CritterSpecies = (typeof CRITTER_SPECIES)[number];

/** Separate seed from the shirt palette so species and shirt colour do not move together. */
export function teamCritterSpecies(memberId: string): CritterSpecies {
  let hash = 5381;
  for (const character of memberId) hash = (Math.imul(hash, 33) ^ character.codePointAt(0)!) >>> 0;
  hash = (Math.imul(hash ^ 0x9e3779b9, 2654435761) >>> 0);
  return CRITTER_SPECIES[hash % CRITTER_SPECIES.length];
}

const r = (x: number, y: number, w: number, h: number) => `M${x} ${y}h${w}v${h}h-${w}z`;

function EyePair({ left, right, y, state }: { left: number; right: number; y: number; state: string }) {
  const eye = (x: number) => state === "idle" ? r(x, y + 1, 2, 1)
    : state === "blocked" ? r(x, y, 1, 2)
    : state === "error" ? r(x, y, 1, 1) + r(x + 2, y, 1, 1) + r(x + 1, y + 1, 1, 1) + r(x, y + 2, 1, 1) + r(x + 2, y + 2, 1, 1)
    : r(x, y, 2, 2);
  return <path className="critter-ink" d={eye(left) + eye(right)} />;
}

function SpeciesArt({ species, state }: { species: CritterSpecies; state: string }) {
  const done = state === "done";
  switch (species) {
    case "sprout": {
      const leaf = done ? r(15, 6, 4, 4) + r(7, 7, 4, 3)
        : state === "idle" ? r(15, 10, 3, 2) + r(10, 10, 3, 2)
        : r(15, 7, 4, 4) + r(9, 8, 4, 3);
      return <>
        <path className="critter-outline" d={r(8, 12, 12, 2) + r(6, 14, 16, 4) + r(5, 18, 18, 8) + r(7, 26, 14, 2)} />
        <path className="critter-main" d={r(9, 13, 10, 2) + r(7, 15, 14, 4) + r(6, 19, 16, 7) + r(8, 26, 12, 2)} />
        <path className="critter-light" d={r(9, 22, 10, 4)} />
        <path className="critter-outline" d={r(13, 9, 2, 5)} />
        <path className="critter-accent" d={leaf} />
        <path className="critter-dark" d={done ? r(16, 7, 2, 1) + r(8, 8, 2, 1) : r(16, 8, 2, 1) + r(10, 9, 2, 1)} />
        <path className="critter-dark" d={r(8, 27, 4, 2) + r(16, 27, 4, 2)} />
        <EyePair left={10} right={16} y={18} state={state} />
        <path className="critter-ink" d={state === "idle" ? r(13, 21, 2, 1) : r(12, 21, 4, 1)} />
      </>;
    }
    case "spike": {
      const spikes = done
        ? r(2, 12, 3, 5) + r(6, 9, 3, 7) + r(11, 8, 3, 7) + r(16, 9, 3, 7) + r(21, 12, 3, 5)
        : state === "idle" ? r(6, 15, 2, 2) + r(10, 14, 2, 3) + r(14, 13, 2, 4) + r(18, 14, 2, 3) + r(21, 16, 2, 2)
        : r(4, 13, 2, 4) + r(8, 11, 2, 5) + r(12, 10, 2, 6) + r(16, 11, 2, 5) + r(20, 13, 2, 4);
      return <>
        <path className="critter-outline" d={r(9, 13, 10, 2) + r(6, 15, 16, 4) + r(5, 19, 18, 5) + r(7, 24, 14, 4)} />
        <path className="critter-main" d={r(10, 14, 8, 2) + r(8, 16, 12, 4) + r(7, 20, 14, 4) + r(9, 24, 10, 3)} />
        <path className="critter-light" d={r(10, 23, 8, 3)} />
        <path className="critter-accent" d={spikes} />
        <path className="critter-outline" d={r(7, 26, 4, 2) + r(17, 26, 4, 2)} />
        <path className="critter-accent" d={r(8, 26, 2, 1) + r(18, 26, 2, 1)} />
        <EyePair left={9} right={17} y={18} state={state} />
        <path className="critter-ink" d={r(13, 22, 2, 2)} />
      </>;
    }
    case "cloud": {
      return <>
        <path className="critter-outline" d={r(8, 12, 5, 3) + r(14, 11, 6, 4) + r(19, 14, 4, 4) + r(5, 15, 4, 5) + r(6, 16, 16, 8) + r(8, 24, 12, 2)} />
        <path className="critter-main" d={r(9, 13, 3, 2) + r(15, 12, 4, 3) + r(19, 15, 2, 3) + r(6, 16, 2, 4) + r(7, 17, 14, 6) + r(9, 23, 10, 1)} />
        <path className="critter-light" d={r(8, 22, 12, 2)} />
        <path className="critter-ink" d={r(9, 26, 3, 2) + r(16, 26, 3, 2)} />
        <EyePair left={10} right={16} y={18} state={state} />
        <path className="critter-ink" d={r(12, 21, 4, 1)} />
      </>;
    }
    case "lantern": {
      const fin = done ? r(2, 18, 4, 6) : r(4, 20, 3, 3);
      return <>
        <path className="critter-outline" d={r(9, 13, 10, 2) + r(7, 15, 14, 4) + r(6, 19, 16, 6) + r(8, 25, 12, 2)} />
        <path className="critter-main" d={r(10, 14, 8, 2) + r(8, 16, 12, 4) + r(7, 20, 14, 5) + r(9, 25, 10, 1)} />
        <path className="critter-light" d={r(9, 22, 10, 2)} />
        <path className="critter-outline" d={r(16, 9, 1, 5)} />
        <path className="critter-outline" d={r(15, 3, 3, 1) + r(14, 4, 5, 1) + r(13, 5, 7, 3) + r(14, 8, 5, 1) + r(15, 9, 3, 1)} />
        <path className="critter-glow" d={r(15, 4, 3, 1) + r(14, 5, 5, 3) + r(15, 8, 3, 1)} />
        <path className="critter-accent" d={fin} />
        <path className="critter-dark" d={r(7, 20, 1, 2)} />
        <EyePair left={10} right={17} y={19} state={state} />
        <path className="critter-ink" d={r(13, 22, 2, 1)} />
      </>;
    }
    case "rock": {
      const moss = done ? r(4, 12, 20, 2) + r(6, 14, 3, 3) + r(12, 14, 5, 2) + r(19, 14, 4, 4)
        : r(6, 13, 16, 3) + r(8, 16, 3, 2) + r(14, 16, 4, 2) + r(19, 16, 2, 3);
      return <>
        <path className="critter-outline" d={r(7, 13, 14, 2) + r(6, 15, 16, 12) + r(8, 27, 12, 1)} />
        <path className="critter-main" d={r(8, 15, 12, 1) + r(7, 16, 14, 10) + r(9, 26, 10, 1)} />
        <path className="critter-dark" d={r(17, 17, 4, 8)} />
        <path className="critter-accent" d={moss} />
        <path className="critter-dark" d={r(8, 27, 4, 2) + r(16, 27, 4, 2)} />
        <EyePair left={10} right={16} y={20} state={state} />
        <path className="critter-ink" d={r(13, 24, 2, 1)} />
      </>;
    }
    case "shroom": {
      return <>
        <path className="critter-outline" d={r(8, 9, 12, 2) + r(5, 11, 18, 2) + r(4, 13, 20, 5) + r(6, 18, 16, 1)} />
        <path className="critter-accent" d={r(9, 10, 10, 1) + r(6, 12, 16, 2) + r(5, 14, 18, 3)} />
        <path className="critter-light" d={r(8, 13, 3, 2) + r(15, 11, 3, 2) + r(19, 15, 2, 2) + r(12, 15, 2, 1)} />
        <path className="critter-outline" d={r(7, 18, 14, 9)} />
        <path className="critter-main" d={r(8, 19, 12, 7)} />
        <path className="critter-dark" d={r(8, 26, 4, 2) + r(16, 26, 4, 2)} />
        <EyePair left={10} right={16} y={21} state={state} />
        <path className="critter-ink" d={r(13, 24, 2, 1)} />
      </>;
    }
    case "chick": {
      const wings = done ? r(3, 19, 3, 5) + r(22, 19, 3, 5) : r(4, 20, 3, 4) + r(21, 20, 3, 4);
      return <>
        <path className="critter-outline" d={r(9, 13, 10, 2) + r(7, 15, 14, 4) + r(6, 19, 16, 6) + r(8, 25, 12, 2)} />
        <path className="critter-main" d={r(10, 14, 8, 2) + r(8, 16, 12, 4) + r(7, 20, 14, 5) + r(9, 25, 10, 2)} />
        <path className="critter-light" d={r(10, 22, 8, 3)} />
        <path className="critter-accent" d={r(12, 7, 1, 4) + r(14, 6, 1, 5) + r(16, 8, 1, 3)} />
        <path className="critter-accent" d={wings} />
        <path className="critter-dark" d={r(9, 27, 3, 2) + r(16, 27, 3, 2)} />
        <EyePair left={9} right={17} y={18} state={state} />
        <path className="critter-dark" d={r(13, 20, 3, 2) + r(14, 22, 1, 1)} />
      </>;
    }
    case "jelly": {
      return <>
        <path className="critter-outline" d={r(9, 13, 10, 2) + r(6, 15, 16, 3) + r(5, 18, 18, 8) + r(7, 26, 14, 2)} />
        <path className="critter-main" d={r(10, 14, 8, 1) + r(7, 16, 14, 3) + r(6, 19, 16, 6) + r(8, 26, 12, 1)} />
        <path className="critter-light" d={r(8, 17, 2, 2) + r(9, 22, 10, 2)} />
        <path className="critter-bubble" d={r(15, 21, 3, 3)} opacity=".9" />
        <path className="critter-light" d={r(16, 21, 1, 1)} />
        <path className="critter-dark" d={r(8, 27, 4, 1) + r(16, 27, 4, 1)} />
        <EyePair left={9} right={17} y={20} state={state} />
        <path className="critter-ink" d={r(13, 24, 2, 1)} />
      </>;
    }
    case "firefly": {
      const wings = done
        ? r(1, 13, 6, 5) + r(21, 13, 6, 5) + r(0, 20, 5, 4) + r(23, 20, 5, 4)
        : r(3, 15, 6, 4) + r(19, 15, 6, 4) + r(2, 21, 5, 4) + r(21, 21, 5, 4);
      return <>
        <path className="critter-wing" d={wings} />
        <path className="critter-outline" d={r(11, 11, 6, 3) + r(9, 14, 10, 4) + r(7, 17, 14, 7) + r(9, 24, 10, 3)} />
        <path className="critter-main" d={r(12, 12, 4, 2) + r(10, 15, 8, 3) + r(8, 18, 12, 5) + r(10, 23, 8, 2)} />
        <path className="critter-dark" d={r(11, 9, 1, 3) + r(16, 9, 1, 3)} />
        <path className="critter-outline" d={r(12, 23, 4, 4)} />
        <path className="critter-glow" d={r(13, 24, 2, 2)} />
        <EyePair left={11} right={16} y={14} state={state} />
      </>;
    }
    case "acorn": {
      return <>
        <path className="critter-outline" d={r(13, 6, 2, 4) + r(8, 9, 12, 2) + r(6, 11, 16, 4) + r(5, 15, 18, 2)} />
        <path className="critter-accent" d={r(9, 10, 10, 1) + r(7, 12, 14, 3) + r(6, 15, 16, 1)} />
        <path className="critter-dark" d={r(9, 12, 2, 2) + r(13, 12, 2, 2) + r(17, 12, 2, 2) + r(11, 14, 2, 1) + r(15, 14, 2, 1)} />
        <path className="critter-outline" d={r(9, 17, 10, 2) + r(7, 19, 14, 5) + r(8, 24, 12, 4)} />
        <path className="critter-main" d={r(10, 18, 8, 2) + r(8, 20, 12, 4) + r(9, 24, 10, 3)} />
        <path className="critter-light" d={r(11, 22, 6, 4)} />
        <path className="critter-dark" d={r(8, 27, 4, 2) + r(16, 27, 4, 2)} />
        <EyePair left={10} right={16} y={20} state={state} />
        <path className="critter-ink" d={r(13, 24, 2, 1)} />
      </>;
    }
  }
}

function statusSymbols(state: string): ReactNode {
  return <>
    {state === "idle" && <path className="team-avatar-symbol team-avatar-motion team-avatar-sleep" d="M16 7h4v1h-1v1h-1v1h2v1h-4v-1h1V9h1V8h-2zm5-6h6v1h-2v1h-2v1h4v1h-6V4h2V3h2V2h-4z"/>}
    {state === "done" && <path className="team-avatar-symbol" d="M10 5h2v2h2V5h2V3h2v3h-2v2h-2v2h-2V8h-2z"/>}
    {state === "blocked" && <path className="team-avatar-symbol" d="M11 1h6v1h2v3h-2v1h-2v1h-2V5h2V4h2V3h-4v1h-2zm2 7h2v1h-2z"/>}
    {state === "error" && <path className="team-avatar-symbol" d="M13 1h2v6h-2zm0 8h2v2h-2z"/>}
    {state === "unknown" && <path className="team-avatar-symbol" d="M9 5h2v2H9zm4 0h2v2h-2zm4 0h2v2h-2z"/>}
  </>;
}

export default function CritterAvatar({ memberId, status, motionEnabled = true, paused = false, scale = 1 }: {
  memberId: string;
  status: TeamAvatarStatus;
  motionEnabled?: boolean;
  paused?: boolean;
  scale?: 1 | 2 | 3;
}) {
  const state = status.state;
  const species = teamCritterSpecies(memberId);
  const pose = state === "working" ? "translate(-1 1)" : state === "idle" ? "translate(0 1)"
    : state === "done" ? "translate(0 -2)" : state === "blocked" ? "translate(1 0)" : undefined;
  return <span className={`team-member-avatar critter-avatar critter-${species}`} data-critter-species={species}
    data-state={state} data-motion={motionEnabled ? "on" : "off"} data-paused={String(paused)}
    style={{width: 28 * scale, height: 32 * scale, flexBasis: 28 * scale} as CSSProperties}>
    <svg width={28 * scale} height={32 * scale} viewBox="0 0 28 32" shapeRendering="crispEdges" role="img" aria-label={status.label}>
      <title>{status.label}</title>
      <rect data-avatar-mail-anchor="true" x="13" y="-3" width="2" height="1" fill="none" pointerEvents="none"/>
      <path className="team-avatar-ground" d="M3 29h22v1H3z"/>
      <g className={state === "working" ? undefined : state === "error" ? "team-avatar-motion critter-jitter" : "team-avatar-motion"} transform={pose}>
        <SpeciesArt species={species} state={state}/>
        {state === "error" && <path className="critter-danger critter-jitter" d={r(2, 13, 1, 2) + r(3, 15, 1, 1) + r(24, 13, 1, 2) + r(23, 15, 1, 1) + r(11, 3, 1, 1) + r(13, 2, 1, 1) + r(15, 3, 1, 1)}/>}
      </g>
      {state === "working" && <>
        <path className="critter-outline" d={r(3, 25, 22, 3)}/>
        <path className="critter-key" d={r(5, 26, 18, 1)}/>
        <path className="critter-key critter-hands team-avatar-motion" d={r(6, 24, 2, 1) + r(20, 24, 2, 1)}/>
      </>}
      {statusSymbols(state)}
    </svg>
  </span>;
}
