import type { TeamId } from "../game/types";

/**
 * Commander colours.
 *
 * Each deployment pad owns a distinct colour, independent of alignment, so two
 * allies never look identical on the field and a pad is identifiable by hue.
 * Teams stay the *alphabetical* pairing for victory conditions and the score
 * board; colour is per commander.
 *
 * Only pads 0-3 exist, so the palette is four entries long.
 */

export interface CommanderColor {
  /** Stable slug used in CSS hooks and data attributes. */
  id: string;
  /** Display name for the deployment table. */
  name: string;
  /** Body colour for vehicles and structures. */
  primary: number;
  /** Emissive accent: lamps, muzzle flashes, selection glow. */
  glow: number;
  /** Dark trim used for panel recesses. */
  trim: number;
  /** Hex strings for the DOM. */
  css: string;
  cssGlow: string;
}

export const COMMANDER_COLORS: readonly CommanderColor[] = [
  {
    id: "verdant",
    name: "Verdant",
    primary: 0x2f7d3c,
    glow: 0x6ee06a,
    trim: 0x17241a,
    css: "#3f9f50",
    cssGlow: "#82f07a"
  },
  {
    id: "ember",
    name: "Ember",
    primary: 0x9a2f26,
    glow: 0xff5a44,
    trim: 0x2a1614,
    css: "#c3402f",
    cssGlow: "#ff8163"
  },
  {
    id: "cobalt",
    name: "Cobalt",
    primary: 0x2b5a9a,
    glow: 0x5aa8ff,
    trim: 0x141c2a,
    css: "#3a74c4",
    cssGlow: "#7dc0ff"
  },
  {
    id: "amber",
    name: "Amber",
    primary: 0xa8762a,
    glow: 0xffc65c,
    trim: 0x2a2114,
    css: "#c99436",
    cssGlow: "#ffd484"
  }
];

/** Number of deployment pads, and therefore of commander colours. */
export const COMMANDER_COLOR_COUNT = COMMANDER_COLORS.length;

/** Colour for a pad, wrapping so a stray index can never return undefined. */
export function commanderColor(slot: number | null | undefined): CommanderColor {
  const index = Math.abs(Math.floor(slot ?? 0)) % COMMANDER_COLORS.length;
  return COMMANDER_COLORS[index];
}

/**
 * How commanders are numbered on screen. Pads are 1-based for humans: pad 0 is
 * "Commander 1".
 */
export function commanderNumber(slot: number | null | undefined): number {
  return (Math.abs(Math.floor(slot ?? 0)) % COMMANDER_COLOR_COUNT) + 1;
}

/** The two alignments. They are named so the table can sort them A-Z. */
export const TEAM_NAMES: Record<TeamId, string> = {
  0: "Crimson",
  1: "Teal"
};

/** Alphabetical order for the table: Crimson before Teal. */
export const ALIGNMENT_ORDER: TeamId[] = [0, 1];

export function teamName(team: TeamId): string {
  return TEAM_NAMES[team] ?? TEAM_NAMES[0];
}

/** The other alignment. */
export function opposingTeam(team: TeamId): TeamId {
  return team === 0 ? 1 : 0;
}
