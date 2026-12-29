/**
 * Commander colours — the one table of deployment-pad palettes.
 *
 * This used to be two tables that had to be edited together: the menu shell kept
 * a list with hex strings for CSS, and the renderer kept a mirror of the same four
 * hues as packed numbers. A fifth pad, or a re-tuned green, meant remembering to
 * change both, and nothing checked it. The values live in `src/content` because
 * they are content, not presentation: a pad's colour is part of what the game *is*
 * to a player, and both hosts have to agree on it.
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
  /**
   * Hex strings for the DOM.
   *
   * Deliberately brighter than `primary`: the same value that reads as armour
   * plate under scene lighting reads as mud at UI opacity on a dark panel.
   */
  css: string;
  cssGlow: string;
}

/** Only pads 0-3 exist, so the palette is four entries long. */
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

/** Pad index for a slot, wrapping so a stray index can never return undefined. */
export function commanderColorIndex(slot: number | null | undefined): number {
  return Math.abs(Math.floor(slot ?? 0)) % COMMANDER_COLOR_COUNT;
}

/** Colour for a pad. */
export function commanderColor(slot: number | null | undefined): CommanderColor {
  return COMMANDER_COLORS[commanderColorIndex(slot)];
}

/**
 * How commanders are numbered on screen. Pads are 1-based for humans: pad 0 is
 * "Commander 1".
 */
export function commanderNumber(slot: number | null | undefined): number {
  return commanderColorIndex(slot) + 1;
}
