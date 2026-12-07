/**
 * Persistent mouse bindings. The two schemes are complementary: one mouse
 * button selects and drags, the other issues orders and sets rally points.
 */

export type MouseScheme = "right-orders" | "left-orders";

export const MOUSE_SCHEME_KEY = "alloymarch.mouseScheme";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

export function loadMouseScheme(storage: StorageLike = window.localStorage): MouseScheme {
  return storage.getItem(MOUSE_SCHEME_KEY) === "left-orders" ? "left-orders" : "right-orders";
}

export function saveMouseScheme(scheme: MouseScheme, storage: StorageLike = window.localStorage): void {
  storage.setItem(MOUSE_SCHEME_KEY, scheme);
}

export function mouseButtonLabels(scheme: MouseScheme): { select: string; order: string } {
  const leftOrders = scheme === "left-orders";
  return {
    select: leftOrders ? "Right-click" : "Left-click",
    order: leftOrders ? "Left-click" : "Right-click"
  };
}
