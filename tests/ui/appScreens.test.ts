// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/app/app";
import { MAP_PRESETS } from "../../src/game/map";

function mount(): { app: App; root: HTMLElement } {
  document.body.innerHTML = '<div id="app"></div>';
  const root = document.getElementById("app") as HTMLElement;
  const app = new App(root);
  app.showHome();
  return { app, root };
}

describe("application shell", () => {
  beforeEach(() => {
    window.localStorage.clear();
    // jsdom has no WebGL; the live attract skirmish must degrade to a blank backdrop.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders the title screen with primary navigation", () => {
    const { app, root } = mount();
    expect(app.currentScreen).toBe("home");
    expect(root.querySelector(".hero-title")?.textContent).toBe("ALLOYMARCH");
    const labels = [...root.querySelectorAll(".home-actions .action-title")].map((node) => node.textContent);
    expect(labels).toEqual(["SKIRMISH", "MULTIPLAYER", "FIELD MANUAL"]);
    expect(root.querySelectorAll(".home-actions .action-icon svg")).toHaveLength(3);
    expect(root.querySelectorAll(".home-actions .action-copy")).toHaveLength(3);
    expect(root.querySelector(".home-dossier")).toBeNull();
    expect(root.querySelector(".home-attract")).toBeTruthy();
    expect(root.querySelector(".home-feed")?.textContent).toContain("LIVE SIMULATION");
    expect(root.querySelector(".settings-button")).toBeTruthy();
  });

  it("opens skirmish setup with every map and difficulty", () => {
    const { app, root } = mount();
    (root.querySelector(".home-actions button") as HTMLButtonElement).click();
    expect(app.currentScreen).toBe("skirmish");
    expect(root.querySelectorAll(".map-card")).toHaveLength(MAP_PRESETS.length);
    expect(root.querySelectorAll(".difficulty-card")).toHaveLength(3);
    expect(root.querySelectorAll(".map-card .map-preview svg")).toHaveLength(MAP_PRESETS.length);
    expect(root.querySelectorAll(".difficulty-card .rank-icon svg")).toHaveLength(3);
    expect(root.querySelector(".setup-panel")?.textContent).toContain("DEPLOY FORCES");

    const fogSelect = root.querySelector(".fog-field .fog-select") as HTMLSelectElement;
    expect(fogSelect).toBeTruthy();
    expect([...fogSelect.options].map((option) => option.value)).toEqual(["los", "basic", "none"]);
    expect(fogSelect.value).toBe("los");
    fogSelect.value = "none";
    fogSelect.dispatchEvent(new Event("change"));
    expect(root.querySelector(".fog-field .field-hint")?.textContent).toContain("whole battlefield");
  });

  it("remembers the selected map and difficulty", () => {
    const { app, root } = mount();
    (root.querySelectorAll(".home-actions button")[0] as HTMLButtonElement).click();
    const maps = root.querySelectorAll(".map-card");
    (maps[1] as HTMLButtonElement).click();
    expect(maps[1].classList.contains("selected")).toBe(true);
    expect(maps[0].classList.contains("selected")).toBe(false);

    const difficulties = root.querySelectorAll(".difficulty-card");
    (difficulties[2] as HTMLButtonElement).click();
    expect(difficulties[2].classList.contains("selected")).toBe(true);
    expect(root.querySelector(".setup-panel")?.textContent).toContain("VETERAN");
    expect(app.currentScreen).toBe("skirmish");
  });

  it("opens the multiplayer lobby and the field manual", () => {
    const { app, root } = mount();
    (root.querySelectorAll(".home-actions button")[1] as HTMLButtonElement).click();
    expect(app.currentScreen).toBe("lobby");
    expect(root.querySelector(".lobby-title")?.textContent).toBe("FIND A WAR");
    expect(root.querySelectorAll(".lobby-actions button")).toHaveLength(2);
    expect(root.querySelectorAll(".lobby-actions .btn-icon svg")).toHaveLength(2);
    expect(root.querySelector(".status-icon svg")).toBeTruthy();
    expect(root.querySelector(".code-input")).toBeTruthy();
    expect(root.querySelector(".fog-field .fog-select")).toBeTruthy();

    app.showManual();
    expect(app.currentScreen).toBe("manual");
    expect(root.querySelectorAll(".manual-card").length).toBeGreaterThan(5);
    expect(root.querySelectorAll(".controls-row").length).toBeGreaterThanOrEqual(10);

    app.showHome();
    expect(app.currentScreen).toBe("home");
  });

  it("persists audio and camera preferences in one settings tray", () => {
    const { root } = mount();
    (root.querySelector(".settings-button") as HTMLButtonElement).click();
    expect(root.querySelector(".settings-overlay")).toBeTruthy();
    const toggles = root.querySelectorAll(".settings-overlay .toggle");
    expect(toggles).toHaveLength(2);
    (toggles[0] as HTMLButtonElement).click();
    expect(window.localStorage.getItem("alloymarch.muted")).toBe("1");
    (toggles[0] as HTMLButtonElement).click();
    expect(window.localStorage.getItem("alloymarch.muted")).toBe("0");
    // Edge scrolling is opt-in: the camera must never pan on its own by default.
    expect((toggles[1] as HTMLButtonElement).classList.contains("on")).toBe(false);
    (toggles[1] as HTMLButtonElement).click();
    expect(window.localStorage.getItem("alloymarch.edgeScroll")).toBe("on");
    (toggles[1] as HTMLButtonElement).click();
    expect(window.localStorage.getItem("alloymarch.edgeScroll")).toBe("off");

    (root.querySelector(".settings-close") as HTMLButtonElement).click();
    expect(root.querySelector(".settings-overlay.closing")).toBeTruthy();
  });
});
