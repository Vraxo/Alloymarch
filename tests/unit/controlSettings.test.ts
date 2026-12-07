import { describe, expect, it } from "vitest";
import {
  MOUSE_SCHEME_KEY,
  loadMouseScheme,
  mouseButtonLabels,
  saveMouseScheme
} from "../../src/app/controlSettings";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    }
  };
}

describe("control settings", () => {
  it("defaults to left-select and right-orders", () => {
    const storage = memoryStorage();
    expect(loadMouseScheme(storage)).toBe("right-orders");
    expect(mouseButtonLabels("right-orders")).toEqual({ select: "Left-click", order: "Right-click" });
  });

  it("persists the swapped scheme", () => {
    const storage = memoryStorage();
    saveMouseScheme("left-orders", storage);
    expect(storage.getItem(MOUSE_SCHEME_KEY)).toBe("left-orders");
    expect(loadMouseScheme(storage)).toBe("left-orders");
    expect(mouseButtonLabels("left-orders")).toEqual({ select: "Right-click", order: "Left-click" });
  });
});
