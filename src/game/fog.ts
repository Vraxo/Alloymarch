/**
 * Per-match fog settings, modelled on Rusted Warfare's three fog modes.
 *
 * - `los` (default): only tiles currently inside a unit's sight radius are
 *   clear. Explored ground stays dim and remembers the last seen structures.
 * - `basic`: explored ground never re-fogs. Once a tile has been seen, enemy
 *   movement through it is visible for the rest of the match.
 * - `none`: the whole battlefield, including every enemy, is visible. Useful
 *   for spectating and for learning the map.
 *
 * Fog is a view concern: the simulation always resolves combat with line of
 * sight. The mode chooses what the server is allowed to put in a snapshot and
 * how the client draws the fog plane and minimap.
 */

export const FOG_MODES = ["los", "basic", "none"] as const;

export type FogMode = (typeof FOG_MODES)[number];

export const DEFAULT_FOG_MODE: FogMode = "los";

export const FOG_MODE_LABELS: Record<FogMode, string> = {
  los: "LOS FOG",
  basic: "BASIC FOG",
  none: "NO FOG"
};

export function isFogMode(value: unknown): value is FogMode {
  return value === "los" || value === "basic" || value === "none";
}

/** Sanitise an untrusted option; unknown values fall back to line of sight. */
export function normalizeFogMode(value: unknown): FogMode {
  return isFogMode(value) ? value : DEFAULT_FOG_MODE;
}
