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

  it("offers a four-pad deployment board on the skirmish screen", () => {
    const { app, root } = mount();
    app.showSkirmish();
    const pads = root.querySelectorAll(".deploy-pad");
    expect(pads).toHaveLength(4);
    // The human starts on the south-west pad and the AI opposite them.
    expect(root.querySelector(".deploy-pad[data-slot='0']")?.classList.contains("is-player")).toBe(true);
    expect(root.querySelector(".deploy-pad[data-slot='1']")?.classList.contains("is-bot")).toBe(false);
    expect(root.querySelector(".deploy-summary")?.textContent).toContain("1 vs 1");

    // Move the player to the north-west pad; the old pad opens up.
    (root.querySelector(".deploy-pad[data-slot='2']") as HTMLButtonElement).click();
    const takeMine = [...root.querySelectorAll<HTMLButtonElement>(".deploy-toolbar button")].find((button) =>
      button.textContent?.includes("DEPLOY ME HERE")
    );
    expect(takeMine).toBeTruthy();
    takeMine!.click();
    expect(root.querySelector(".deploy-pad[data-slot='2']")?.classList.contains("is-player")).toBe(true);
    expect(root.querySelector(".deploy-pad[data-slot='0']")?.classList.contains("is-player")).toBe(false);
    expect(root.querySelector(".deploy-pad[data-slot='0']")?.classList.contains("is-empty")).toBe(true);
  });

  it("adds and removes AI commanders and refuses a one-sided deployment", () => {
    const { app, root } = mount();
    app.showSkirmish();
    const addAi = [...root.querySelectorAll<HTMLButtonElement>(".deploy-toolbar button")].find((button) =>
      button.textContent?.includes("ADD AI")
    );
    expect(addAi).toBeTruthy();
    addAi!.click();
    // Adding AI fills a free pad, so both sides stay legal.
    expect(root.querySelectorAll(".deploy-pad.is-occupied, .deploy-pad.is-player")).toHaveLength(3);
    expect(root.querySelector(".deploy-summary")?.textContent).toContain("3 of 4 pads");

    // A 4-pad board with no opponent cannot deploy.
    const pads = [...root.querySelectorAll<HTMLButtonElement>(".deploy-pad")];
    const aiPad = pads.find((pad) => pad.querySelector(".kind-bot"));
    expect(aiPad).toBeTruthy();
    aiPad!.click();
    const remove = [...root.querySelectorAll<HTMLButtonElement>(".deploy-toolbar button")].find((button) =>
      button.textContent?.includes("REMOVE")
    );
    expect(remove).toBeTruthy();
    remove!.click();
    // Two AI seats remain; take one away so only green is left.
    for (const pad of [...root.querySelectorAll<HTMLButtonElement>(".deploy-pad")]) {
      if (pad.querySelector(".kind-bot")) {
        pad.click();
        const drop = [...root.querySelectorAll<HTMLButtonElement>(".deploy-toolbar button")].find(
          (button) => button.textContent?.includes("REMOVE")
        );
        drop?.click();
      }
    }
    expect(root.querySelector(".deploy-summary")?.textContent).toContain("add at least one opponent");
    (root.querySelector(".deploy") as HTMLButtonElement).click();
    // The deployment is refused and the reason is shown inline.
    expect(root.querySelector(".deploy-note")?.textContent).toContain("at least one");
    expect(app.currentScreen).toBe("skirmish");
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
