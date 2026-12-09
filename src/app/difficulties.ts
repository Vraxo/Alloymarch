import type { BotDifficulty } from "../game/types";

/** AI ranks offered in skirmish, practice and lobby seating. */
export const DIFFICULTIES: { id: BotDifficulty; name: string; blurb: string }[] = [
  { id: "easy", name: "RECRUIT", blurb: "Slow build-up, small waves, forgiving economy." },
  { id: "normal", name: "MARSHAL", blurb: "Balanced expansion, timed armoured pushes." },
  { id: "hard", name: "VETERAN", blurb: "Fast tech, heavier income, relentless attacks." }
];
