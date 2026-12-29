import { preferences, readChoice, writeChoice, type StorageLike } from "./preferences";
import { PREF_KEYS } from "./preferences";

/**
 * Persistent mouse bindings. The two schemes are complementary: one mouse
 * button selects and drags, the other issues orders and sets rally points.
 */

export type MouseScheme = "right-orders" | "left-orders";

export const MOUSE_SCHEME_KEY = PREF_KEYS.mouseScheme;

const SCHEMES: readonly MouseScheme[] = ["right-orders", "left-orders"];

/**
 * A stored value outside `SCHEMES` — a typo, an older build, hand-edited storage
 * — reads back as the default instead of putting the input layer into a state no
 * scheme describes.
 */
export function loadMouseScheme(storage: StorageLike = preferences()): MouseScheme {
  return readChoice(PREF_KEYS.mouseScheme, SCHEMES, "right-orders", storage);
}

export function saveMouseScheme(scheme: MouseScheme, storage: StorageLike = preferences()): void {
  writeChoice(PREF_KEYS.mouseScheme, scheme, storage);
}

/** Which button does what, spelled for the manual and the command card. */
export function mouseButtonLabels(scheme: MouseScheme): { select: string; order: string } {
  const leftOrders = scheme === "left-orders";
  return {
    select: leftOrders ? "Right-click" : "Left-click",
    order: leftOrders ? "Left-click" : "Right-click"
  };
}
