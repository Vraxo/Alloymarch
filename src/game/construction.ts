import type { EntityState } from "./types";

/**
 * A planned structure has been paid for and queued, but no engineer has
 * reached it yet. It exists only for its owner as a translucent blueprint:
 * enemies cannot see, target, collide with or damage it, and it contributes no
 * vision. Once construction actually begins (`buildProgress > 0`) it becomes a
 * real site and stays real even if every engineer later walks away.
 */
export function isPlannedStructure(entity: EntityState): boolean {
  return entity.category === "building" && !entity.built && entity.buildProgress <= 0;
}
