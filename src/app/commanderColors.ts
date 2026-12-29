import type { TeamId } from "../game/types";

/**
 * Commander colours, as the menu shell needs them.
 *
 * The palette itself is content and lives in `src/content/commanderColors.ts`, so
 * the renderer and the DOM shell cannot drift apart on what pad two looks like.
 * This module adds only what belongs to the shell: the alignment names and the
 * ordering the deployment table sorts by.
 */

export {
  COMMANDER_COLORS,
  COMMANDER_COLOR_COUNT,
  commanderColor,
  commanderColorIndex,
  commanderNumber,
  type CommanderColor
} from "../content/commanderColors";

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
