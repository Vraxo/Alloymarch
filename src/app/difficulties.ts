import { DIFFICULTY_LIST, type DifficultyProfile } from "../game/difficulty";

/**
 * AI ranks offered in skirmish, practice and lobby seating.
 *
 * The data lives with the simulation (`src/game/difficulty.ts`), because a rank
 * decides a bot's income as well as its display name. This module only reshapes
 * it into what a menu row needs, so a new rank is added in exactly one place.
 */

export interface DifficultyOption {
  id: DifficultyProfile["id"];
  /** Uppercase rank label, e.g. `MARSHAL`. */
  name: string;
  blurb: string;
}

export const DIFFICULTIES: DifficultyOption[] = DIFFICULTY_LIST.map((profile) => ({
  id: profile.id,
  name: profile.rank,
  blurb: profile.blurb
}));
