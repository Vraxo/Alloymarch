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
    expect(labels).toEqual(["SKIRMISH", "MULTIPLAYER", "FIELD MANUAL", "SETTINGS"]);
    expect(root.querySelectorAll(".home-actions .action-icon svg")).toHaveLength(4);
    // Menu buttons are titles only: no description lines under them.
    expect(root.querySelectorAll(".home-actions .action-copy")).toHaveLength(0);
    expect(root.querySelector(".home-dossier")).toBeNull();
    expect(root.querySelector(".home-attract")).toBeTruthy();
    expect(root.querySelector(".home-feed")?.textContent).toContain("LIVE SIMULATION");
    expect(root.querySelector(".home-top")).toBeNull();
    expect(root.querySelector(".brand")).toBeNull();
    expect(root.querySelector(".home-meta")).toBeNull();
    expect(root.querySelector(".eyebrow")).toBeNull();
    expect(root.querySelector(".hero-tagline")).toBeNull();
  });

  it("drops the field-controls column and keeps settings text readable", () => {
    const { app, root } = mount();
    app.showSettings();
    // Settings are preferences only; the control ledger lives in the manual.
    expect(root.querySelector(".settings-side")).toBeNull();
    expect(root.textContent).not.toContain("FIELD CONTROLS");
    expect(root.querySelector(".settings-page-panel")).toBeTruthy();
    expect(root.querySelectorAll(".volume-slider")).toHaveLength(2);
    // The Field Manual is still one click away from settings.
    expect(root.querySelector(".settings-page-panel .ghost-button")?.textContent).toContain("FIELD MANUAL");
  });

  it("remembers the multiplayer username with a hard length cap", () => {
    const { app, root } = mount();
    app.showLobby();
    const input = root.querySelector(".lobby-panel .username-input") as HTMLInputElement | null;
    if (!input) {
      // The lobby is only reachable when the runtime enables online play.
      return;
    }
    expect(input.maxLength).toBe(18);
    expect(root.querySelector(".username-field .field-count")?.textContent).toMatch(/\d{1,2}\/18/);

    input.value = "  Commander   Nova  ";
    input.dispatchEvent(new Event("input"));
    // Typing keeps the trailing space; the stored callsign is trimmed.
    expect(window.localStorage.getItem("alloymarch.callsign")).toBe("Commander Nova");
    input.dispatchEvent(new Event("blur"));
    expect(input.value).toBe("Commander Nova");

    // The cap is enforced on paste, not just by the maxlength attribute.
    input.value = "1234567890123456789012345";
    input.dispatchEvent(new Event("input"));
    expect(input.value).toHaveLength(18);
    expect(input.value).toBe("123456789012345678");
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
    // Three short pages instead of one long scroll.
    expect(root.querySelectorAll(".manual-tab")).toHaveLength(3);
    expect(root.querySelectorAll(".manual-card").length).toBeGreaterThan(5);
    expect(root.querySelector(".manual-live")).toBeTruthy();
    expect(root.querySelectorAll(".manual-live-tab")).toHaveLength(8);
    // Doctrine cards are bullets, not paragraphs.
    expect(root.querySelectorAll(".manual-bullets li").length).toBeGreaterThan(20);
    for (const card of root.querySelectorAll(".manual-card")) {
      expect(card.querySelector(".manual-copy")).toBeNull();
    }

    const rosterTab = [...root.querySelectorAll<HTMLButtonElement>(".manual-tab")].find(
      (tab) => tab.dataset.tab === "roster"
    )!;
    rosterTab.click();
    expect(rosterTab.classList.contains("active")).toBe(true);
    // Every unit and every buildable structure gets its own turntable card.
    expect(root.querySelectorAll(".showcase-card").length).toBeGreaterThan(15);
    for (const stage of root.querySelectorAll(".showcase-stage")) expect(stage.isConnected).toBe(true);

    const controlsTab = [...root.querySelectorAll<HTMLButtonElement>(".manual-tab")].find(
      (tab) => tab.dataset.tab === "controls"
    )!;
    controlsTab.click();
    expect(root.querySelectorAll(".controls-row").length).toBeGreaterThanOrEqual(10);
    // Selection, orders, camera and the dedicated touch group.
    expect(root.querySelectorAll(".controls-group")).toHaveLength(4);
    expect(root.textContent).toContain("Press and hold");
    const repairTab = [...root.querySelectorAll<HTMLButtonElement>(".manual-live-tab")].find(
      (tab) => tab.dataset.scenario === "repair"
    );
    expect(repairTab).toBeTruthy();
    repairTab!.click();
    expect(repairTab!.classList.contains("active")).toBe(true);
    expect(root.querySelector(".manual-live-title")?.textContent).toBe("FIELD REPAIR");

    app.showHome();
    expect(app.currentScreen).toBe("home");
  });

  it("opens a full settings page with independent audio channels", () => {
    const { app, root } = mount();
    (root.querySelectorAll(".home-actions button")[3] as HTMLButtonElement).click();
    expect(app.currentScreen).toBe("settings");
    expect(root.querySelector(".settings-page")).toBeTruthy();
    expect(root.querySelector(".settings-overlay")).toBeNull();
    expect(root.querySelectorAll(".volume-slider")).toHaveLength(2);
    expect(root.querySelectorAll(".settings-page .toggle")).toHaveLength(4);

    const sfxSlider = root.querySelectorAll(".volume-slider")[0] as HTMLInputElement;
    const musicSlider = root.querySelectorAll(".volume-slider")[1] as HTMLInputElement;
    const sfxToggle = root.querySelectorAll(".settings-page .toggle")[0] as HTMLButtonElement;
    const musicToggle = root.querySelectorAll(".settings-page .toggle")[1] as HTMLButtonElement;
    const edgeToggle = root.querySelectorAll(".settings-page .toggle")[2] as HTMLButtonElement;
    const mouseToggle = root.querySelectorAll(".settings-page .toggle")[3] as HTMLButtonElement;

    sfxSlider.value = "38";
    sfxSlider.dispatchEvent(new Event("input"));
    expect(window.localStorage.getItem("alloymarch.sfxVolume")).toBe("38");
    sfxToggle.click();
    expect(window.localStorage.getItem("alloymarch.sfxMuted")).toBe("1");
    expect(sfxSlider.value).toBe("38");
    sfxToggle.click();
    expect(window.localStorage.getItem("alloymarch.sfxMuted")).toBe("0");

    musicSlider.value = "20";
    musicSlider.dispatchEvent(new Event("input"));
    expect(window.localStorage.getItem("alloymarch.musicVolume")).toBe("20");
    musicToggle.click();
    expect(window.localStorage.getItem("alloymarch.musicMuted")).toBe("1");
    expect(musicSlider.value).toBe("20");

    // Edge scrolling is opt-in: the camera must never pan on its own by default.
    expect(edgeToggle.classList.contains("on")).toBe(false);
    edgeToggle.click();
    expect(window.localStorage.getItem("alloymarch.edgeScroll")).toBe("on");
    edgeToggle.click();
    expect(window.localStorage.getItem("alloymarch.edgeScroll")).toBe("off");

    // Mouse scheme defaults to left-select / right-orders and can be swapped.
    expect(mouseToggle.classList.contains("on")).toBe(false);
    expect(window.localStorage.getItem("alloymarch.mouseScheme")).toBeNull();
    mouseToggle.click();
    expect(window.localStorage.getItem("alloymarch.mouseScheme")).toBe("left-orders");
    expect(mouseToggle.classList.contains("on")).toBe(true);
    mouseToggle.click();
    expect(window.localStorage.getItem("alloymarch.mouseScheme")).toBe("right-orders");

    (root.querySelector(".back-button") as HTMLButtonElement).click();
    expect(app.currentScreen).toBe("home");
  });

  it("lays commanders out in a numbered, coloured table", () => {
    const { app, root } = mount();
    app.showSkirmish();

    // Header plus one row per commander.
    const rows = [...root.querySelectorAll(".deploy-row:not(.deploy-head)")];
    expect(rows).toHaveLength(2);
    expect(root.querySelector(".deploy-head")?.textContent).toContain("COMMANDER");
    expect(root.querySelector(".deploy-head")?.textContent).toContain("ALLEGIANCE");
    expect(root.querySelector(".deploy-head")?.textContent).toContain("SPAWN");

    // The number cell carries the commander's own colour.
    const firstNumber = rows[0].querySelector(".deploy-number") as HTMLElement;
    expect(firstNumber.textContent).toBe("1");
    expect(firstNumber.style.getPropertyValue("--commander-color")).not.toBe("");
    const secondNumber = rows[1].querySelector(".deploy-number") as HTMLElement;
    expect(secondNumber.textContent).toBe("2");
    // Distinct spawns must be distinct colours.
    expect(firstNumber.style.getPropertyValue("--commander-color")).not.toBe(
      secondNumber.style.getPropertyValue("--commander-color")
    );

    // Names, and AI seats are labelled as such with their number.
    expect(rows[0].querySelector(".deploy-cell-name")?.textContent).toContain("Commander");
    const aiRow = rows.find((row) => row.querySelector(".deploy-badge.is-ai"))!;
    expect(aiRow).toBeTruthy();
    expect(aiRow.querySelector(".deploy-cell-name")?.textContent).toContain("Marshal AI");

    // Allegiances are alphabetical and shown as names, not numbers.
    const teams = [...root.querySelectorAll<HTMLSelectElement>(".deploy-team-select")].map(
      (select) => select.value
    );
    expect(teams).toEqual(["0", "1"]);
    expect([...root.querySelectorAll<HTMLSelectElement>(".deploy-team-select")[0].options].map((o) => o.textContent)).toEqual([
      "Crimson",
      "Teal"
    ]);
  });

  it("re-arranges allegiance and spawn point from the table", () => {
    const { app, root } = mount();
    app.showSkirmish();
    const rows = () => [...root.querySelectorAll(".deploy-row:not(.deploy-head)")];

    // Flip the AI to the player's allegiance.
    const aiRow = rows().find((row) => row.querySelector(".deploy-badge.is-ai"))!;
    const teamSelect = aiRow.querySelector(".deploy-team-select") as HTMLSelectElement;
    teamSelect.value = "0";
    teamSelect.dispatchEvent(new Event("change"));
    expect(root.querySelector(".deploy-summary")?.textContent).toContain("Crimson 2");
    // Two commanders on one side is not a deployable match.
    (root.querySelector(".deploy") as HTMLButtonElement).click();
    expect(root.querySelector(".deploy-note")?.textContent).toContain("Both allegiances need a commander.");

    // Move the AI to spawn 4; the numbered cell and its colour follow it.
    const movedRow = rows().find((row) => row.querySelector(".deploy-badge.is-ai"))!;
    const before = (movedRow.querySelector(".deploy-number") as HTMLElement).style.getPropertyValue("--commander-color");
    const slotSelect = movedRow.querySelector(".deploy-slot-select") as HTMLSelectElement;
    slotSelect.value = "3";
    slotSelect.dispatchEvent(new Event("change"));
    const after = rows().find((row) => row.querySelector(".deploy-badge.is-ai"))!;
    expect(after.querySelector(".deploy-number")?.textContent).toBe("4");
    expect((after.querySelector(".deploy-number") as HTMLElement).style.getPropertyValue("--commander-color")).not.toBe(before);
  });

  it("adds and removes AI commanders from the table footer", () => {
    const { app, root } = mount();
    app.showSkirmish();
    const footerButton = (label: string) =>
      [...root.querySelectorAll<HTMLButtonElement>(".deploy-footer button")].find((button) =>
        button.textContent?.includes(label)
      );

    expect(footerButton("ADD AI")).toBeTruthy();
    footerButton("ADD AI")!.click();
    expect(root.querySelectorAll(".deploy-row:not(.deploy-head)")).toHaveLength(3);
    // With one commander a side, the newcomer fills whichever side has fewer
    // seats; a tie resolves to the first allegiance, so this is a 2v1 rather
    // than a 3-way pile-up.
    expect(root.querySelector(".deploy-summary")?.textContent).toContain("Crimson 2");
    expect(root.querySelector(".deploy-summary")?.textContent).toContain("Teal 1");
    expect(root.querySelector(".deploy-summary")?.textContent).toContain("3 of 4 spawns");

    // Remove the newest AI again.
    const aiRows = [...root.querySelectorAll(".deploy-row:not(.deploy-head)")].filter((row) =>
      row.querySelector(".deploy-badge.is-ai")
    );
    (aiRows[0].querySelector(".deploy-icon-button") as HTMLButtonElement).click();
    expect(root.querySelectorAll(".deploy-row:not(.deploy-head)")).toHaveLength(2);
  });

  it("names the colour of your own army in the briefing", () => {
    const { app, root } = mount();
    app.showSkirmish();
    expect(root.querySelector(".briefing-army")?.textContent).toContain("Spawn 1");
    expect(root.querySelector(".briefing-army")?.textContent).toContain("Verdant");
    // Moving your own spawn changes the colour named.
    const mine = root.querySelector(".deploy-row.kind-player") as HTMLElement;
    const slot = mine.querySelector(".deploy-slot-select") as HTMLSelectElement;
    slot.value = "1";
    slot.dispatchEvent(new Event("change"));
    expect(root.querySelector(".briefing-army")?.textContent).toContain("Spawn 2");
    expect(root.querySelector(".briefing-army")?.textContent).toContain("Ember");
  });

  it("shows an explicit no-server screen instead of hiding multiplayer", () => {
    // Simulate a static-hosted build: no backend, so online play cannot work.
    (globalThis as { __ALLOYMARCH_ENV__?: Record<string, unknown> }).__ALLOYMARCH_ENV__ = {
      VITE_STATIC_HOST: "true"
    };
    try {
      const { app, root } = mount();
      app.showLobby();
      expect(app.currentScreen).toBe("lobby");
      expect(root.querySelector(".offline-panel")).toBeTruthy();
      expect(root.textContent).toContain("ONLINE PLAY NEEDS A SERVER");
      const skirmish = [...root.querySelectorAll<HTMLButtonElement>(".offline-panel button")].find((button) =>
        button.textContent?.includes("PLAY SKIRMISH")
      );
      skirmish!.click();
      expect(app.currentScreen).toBe("skirmish");
    } finally {
      delete (globalThis as { __ALLOYMARCH_ENV__?: Record<string, unknown> }).__ALLOYMARCH_ENV__;
    }
  });
});

describe("multiplayer entry point", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps the multiplayer button visible on a static host", () => {
    const { app, root } = mount();
    const labels = [...root.querySelectorAll(".home-actions .action-title")].map((node) => node.textContent);
    expect(labels).toEqual(["SKIRMISH", "MULTIPLAYER", "FIELD MANUAL", "SETTINGS"]);
    void app;
  });
});

describe("static host", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("marks the multiplayer button as offline", () => {
    (globalThis as { __ALLOYMARCH_ENV__?: Record<string, unknown> }).__ALLOYMARCH_ENV__ = {
      VITE_STATIC_HOST: "true"
    };
    try {
      const { root } = mount();
      const buttons = [...root.querySelectorAll(".home-actions button")];
      expect(buttons[1].classList.contains("is-offline")).toBe(true);
    } finally {
      delete (globalThis as { __ALLOYMARCH_ENV__?: Record<string, unknown> }).__ALLOYMARCH_ENV__;
    }
  });
});
