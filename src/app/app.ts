import { DEFAULT_FOG_MODE, FOG_MODES, normalizeFogMode, type FogMode } from "../game/fog";
import { MAP_PRESETS } from "../game/map";
import type { BotDifficulty } from "../game/types";
import { BattleController, type BattleConfig, type LocalBattleConfig } from "../battle/battleController";
import { OnlineClient, type ConnectionState } from "../multiplayer/onlineClient";
import type { MatchStartInfo } from "../multiplayer/protocol";
import { clear, el } from "./dom";
import { uiIcon, type UiIconKey } from "./uiIcons";
import { mapPreviewMarkup } from "./mapPreview";
import { AttractMode } from "./attractMode";
import { attractSession } from "./attractSession";
import { readRuntimeConfig } from "./runtimeConfig";
import { MenuMusic, UiAudio, type UiSound } from "./uiAudio";
import { loadAudioSettings, saveAudioSettings, type AudioSettings } from "../audio/audioSettings";
import { loadMouseScheme, mouseButtonLabels, saveMouseScheme } from "./controlSettings";
import { isFullscreen, toggleFullscreen } from "./fullscreen";
import { MANUAL_SCENARIOS, ManualDemo, type ManualScenario } from "./manualDemo";
import { ShowcaseBoard, type ShowcaseSpec } from "./modelShowcase";
import { UNIT_DEFINITIONS } from "../content/units";
import { BUILDABLE_BUILDINGS, BUILDING_DEFINITIONS } from "../content/buildings";

/**
 * Application shell: title screen, skirmish setup, multiplayer lobby, field
 * manual and the battle screen host. Screens are plain DOM owned here; battle
 * composition lives in `BattleController`.
 */

type ScreenName = "home" | "skirmish" | "lobby" | "manual" | "settings" | "battle";

const PLAYER_KEY = "alloymarch.callsign";
/** Longest username the lobby and match server accept. */
const USERNAME_LIMIT = 18;

/** Strip control characters and collapse whitespace; hard-cap the length. */
function sanitizeUsername(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trimStart()
    .slice(0, USERNAME_LIMIT);
}

/**
 * Field manual doctrine, one card per demonstration. Deliberately terse: a
 * handful of scannable lines, with the live panel above carrying the detail.
 */
const DOCTRINE: Record<ManualScenario, string[]> = {
  objective: [
    "Destroy every enemy structure to win.",
    "Lose all of yours and you are eliminated, even with vehicles alive.",
    "Banked vehicles cannot hold ground on their own."
  ],
  economy: [
    "Credits arrive continuously, not in batches.",
    "Extractors must sit on a resource pool and can be upgraded twice.",
    "Fabricators can go anywhere for a small trickle.",
    "Sites stay blue and intangible until an engineer starts work."
  ],
  construction: [
    "Select an engineer, pick a structure, then place it.",
    "Each extra engineer speeds the build; beams converge on the target.",
    "Shift-click to queue work; a plain order drops the queue.",
    "Unfinished sites can be assisted or cancelled for a refund."
  ],
  repair: [
    "Engineers repair friendly structures and units.",
    "Repair beams are green and thinner than build beams.",
    "Repair Bays heal nearby allies automatically."
  ],
  combat: [
    "Weapons trade differently against light, heavy, building and air armour.",
    "Tanks fire on the move; artillery must stop.",
    "Laser tanks ignore interception.",
    "Laser defence shoots down shells and missiles."
  ],
  air: [
    "Aircraft ignore terrain completely.",
    "Gunships strafe ground, interceptors hunt air, bombers break structures.",
    "AA batteries cannot hit ground; interceptors cannot hit tanks.",
    "Missile vehicles answer all three."
  ],
  fog: [
    "Line of sight clears only around your own units.",
    "Explored ground stays dim and remembered.",
    "Basic fog never re-fogs; no-fog is for spectating."
  ],
  online: [
    "Quick match pairs you; private rooms share a six-character code.",
    "The server validates every order before it lands.",
    "Snapshots are filtered per team, so the wire cannot leak the enemy.",
    "Your seat is held for 75 seconds after a disconnect."
  ]
};

const DOCTRINE_ICONS: Record<ManualScenario, UiIconKey> = {
  objective: "flag",
  economy: "coin",
  construction: "wrench",
  repair: "shield",
  combat: "crosshair",
  air: "plane",
  fog: "eye",
  online: "multiplayer"
};

const DIFFICULTIES: { id: BotDifficulty; name: string; blurb: string }[] = [
  { id: "easy", name: "RECRUIT", blurb: "Slow build-up, small waves, forgiving economy." },
  { id: "normal", name: "MARSHAL", blurb: "Balanced expansion, timed armoured pushes." },
  { id: "hard", name: "VETERAN", blurb: "Fast tech, heavier income, relentless attacks." }
];

const FOG_CHOICES: { id: FogMode; name: string; blurb: string }[] = [
  { id: "los", name: "LINE OF SIGHT", blurb: "Clear only around your units. Explored ground stays dim and remembered." },
  { id: "basic", name: "BASIC", blurb: "Explored ground never re-fogs. Enemy movement there stays visible." },
  { id: "none", name: "NO FOG", blurb: "The whole battlefield is visible, including every enemy. Good for spectating." }
];

export class App {
  private readonly root: HTMLElement;
  private screen: HTMLElement | null = null;
  private screenName: ScreenName = "home";
  private battle: BattleController | null = null;
  private manualDemo: ManualDemo | null = null;
  private readonly uiAudio: UiAudio;
  private readonly menuMusic: MenuMusic;
  private audioSettings: AudioSettings;
  private online: OnlineClient | null = null;
  private onlineUnsubscribe: (() => void) | null = null;
  private lobbyUnsubscribe: (() => void) | null = null;
  private lastLocal: LocalBattleConfig | null = null;
  private callsign: string;
  private readonly runtime = readRuntimeConfig();

  constructor(root: HTMLElement) {
    this.root = root;
    this.root.classList.add("app-root");
    this.callsign = window.localStorage.getItem(PLAYER_KEY) ?? "Commander";
    this.audioSettings = loadAudioSettings();
    this.uiAudio = new UiAudio(this.audioSettings.sfxMuted, this.audioSettings.sfxVolume);
    this.menuMusic = new MenuMusic(this.audioSettings.musicMuted, this.audioSettings.musicVolume);
    this.root.addEventListener("pointerdown", this.handleUiPress);
  }

  private syncAudioSettings(): void {
    this.audioSettings = loadAudioSettings();
    this.uiAudio.setMuted(this.audioSettings.sfxMuted);
    this.uiAudio.setVolume(this.audioSettings.sfxVolume);
    this.menuMusic.setMuted(this.audioSettings.musicMuted);
    this.menuMusic.setVolume(this.audioSettings.musicVolume);
  }

  private updateAudioSettings(update: Partial<AudioSettings>): void {
    this.audioSettings = { ...this.audioSettings, ...update };
    saveAudioSettings(this.audioSettings);
    this.syncAudioSettings();
  }

  private handleUiPress = (event: PointerEvent): void => {
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>("button, .toggle") : null;
    if (!target || target.matches(":disabled")) return;
    this.syncAudioSettings();
    const sound: UiSound = target.classList.contains("back-button")
      ? "back"
      : target.classList.contains("action-card") || target.classList.contains("primary-button")
        ? "confirm"
        : "click";
    this.uiAudio.play(sound);
  };

  /**
   * Park the menu backdrop rather than destroying it. Rebuilding it means a
   * fresh WebGL context, a fresh map and a 52-second simulation warm-up — the
   * freeze seen when moving between Settings, the manual and Command.
   */
  private teardownAttract(): void {
    attractSession.park();
  }

  /* ---------------- screen plumbing ---------------- */

  private mountScreen(name: ScreenName): HTMLElement {
    if (name === "battle") attractSession.release();
    else this.teardownAttract();
    // The menu score belongs to the whole out-of-battle shell, not just the
    // title screen. Keep it playing while the commander visits setup, the
    // lobby, settings or the manual; only an actual match stops it.
    if (name === "battle") this.menuMusic.stop();
    else this.menuMusic.start();
    this.manualDemo?.destroy();
    this.manualDemo = null;
    this.syncAudioSettings();
    if (this.battle) {
      this.battle.stop();
      this.battle = null;
    }
    this.lobbyUnsubscribe?.();
    this.lobbyUnsubscribe = null;
    this.screenName = name;
    clear(this.root);
    const screen = el("div", `screen screen-${name}`);
    this.root.appendChild(screen);
    this.screen = screen;
    return screen;
  }

  private teardownOnline(): void {
    this.onlineUnsubscribe?.();
    this.onlineUnsubscribe = null;
    this.online?.close();
    this.online = null;
  }

  /* ---------------- home ---------------- */

  showHome(): void {
    this.teardownOnline();
    const screen = this.mountScreen("home");

    const background = el("div", "home-background");
    const attractHost = el("div", "home-attract");
    attractHost.setAttribute("aria-hidden", "true");
    const feed = el("div", "home-feed");
    const feedDot = el("span", "feed-dot");
    const feedText = el("span", "feed-text", "LIVE SIMULATION");
    feed.append(feedDot, feedText);
    background.append(attractHost, el("div", "home-attract-shade"), el("div", "home-scan"), feed);
    screen.appendChild(background);
    attractSession.attach(
      () =>
        new AttractMode(attractHost, (name) => {
          feedText.textContent = `LIVE SIMULATION · ${name.toUpperCase()}`;
        })
    );
    attractSession.bindHost(attractHost);

    const main = el("main", "home-main");
    const hero = el("section", "home-hero");
    hero.append(el("h1", "hero-title", "ALLOYMARCH"));

    const actions = el("div", "home-actions");
    actions.appendChild(actionCard("secondary-button", "menu-skirmish", "SKIRMISH", () => this.showSkirmish()));
    if (this.runtime.onlineEnabled) {
      actions.appendChild(
        actionCard("secondary-button", "menu-multiplayer", "MULTIPLAYER", () => this.showLobby())
      );
    }
    actions.appendChild(actionCard("secondary-button", "menu-manual", "FIELD MANUAL", () => this.showManual()));
    actions.appendChild(actionCard("secondary-button", "menu-settings", "SETTINGS", () => this.showSettings()));
    hero.appendChild(actions);

    main.appendChild(hero);
    screen.appendChild(main);
  }

  private toggleRow(icon: UiIconKey, label: string, initial: boolean, onChange: (value: boolean) => void): HTMLElement {
    const row = el("div", "toggle-row");
    row.append(iconLabel("toggle-label with-icon", icon, label));
    const toggle = el("button", `toggle${initial ? " on" : ""}`);
    toggle.type = "button";
    toggle.setAttribute("aria-pressed", String(initial));
    toggle.addEventListener("click", () => {
      const next = !toggle.classList.contains("on");
      toggle.classList.toggle("on", next);
      toggle.setAttribute("aria-pressed", String(next));
      onChange(next);
    });
    row.appendChild(toggle);
    return row;
  }

  private volumeRow(
    icon: UiIconKey,
    label: string,
    muted: boolean,
    volume: number,
    onMuted: (value: boolean) => void,
    onVolume: (value: number) => void
  ): HTMLElement {
    const row = el("div", "volume-row");
    const head = el("div", "volume-head");
    const toggle = el("button", `toggle${muted ? "" : " on"}`);
    toggle.type = "button";
    toggle.setAttribute("aria-pressed", String(!muted));
    toggle.setAttribute("aria-label", `${label} on or off`);
    toggle.addEventListener("click", () => {
      const next = !toggle.classList.contains("on");
      toggle.classList.toggle("on", next);
      toggle.setAttribute("aria-pressed", String(next));
      onMuted(!next);
    });
    head.append(iconLabel("toggle-label with-icon", icon, label), toggle);

    const sliderLine = el("div", "volume-slider-line");
    const slider = el("input", "volume-slider");
    slider.type = "range";
    slider.min = "0";
    slider.max = "100";
    slider.step = "1";
    slider.value = String(Math.round(volume * 100));
    slider.setAttribute("aria-label", `${label} volume`);
    const output = el("output", "volume-output", `${slider.value}%`);
    const paint = (): void => {
      slider.style.setProperty("--fill", `${slider.value}%`);
      output.textContent = `${slider.value}%`;
    };
    paint();
    slider.addEventListener("input", () => {
      paint();
      onVolume(Number(slider.value) / 100);
    });
    sliderLine.append(slider, output);
    row.append(head, sliderLine);
    return row;
  }

  showSettings(): void {
    const screen = this.mountScreen("settings");
    screen.appendChild(this.pageHeader("SETTINGS", "Commander preferences", () => this.showHome()));

    const layout = el("div", "settings-page");
    const panel = el("section", "panel settings-page-panel");
    panel.append(
      iconLabel("panel-tag with-icon", "gear", "AUDIO & DISPLAY"),
      el("p", "settings-copy", "Sound effects and music run on independent channels. Turning a channel off preserves its slider position, so it comes back exactly where you left it.")
    );

    const rows = el("div", "settings-rows");
    rows.append(
      this.volumeRow(
        "audio",
        "SFX",
        this.audioSettings.sfxMuted,
        this.audioSettings.sfxVolume,
        (muted) => this.updateAudioSettings({ sfxMuted: muted }),
        (volume) => this.updateAudioSettings({ sfxVolume: volume })
      ),
      this.volumeRow(
        "music",
        "Music",
        this.audioSettings.musicMuted,
        this.audioSettings.musicVolume,
        (muted) => this.updateAudioSettings({ musicMuted: muted }),
        (volume) => this.updateAudioSettings({ musicVolume: volume })
      ),
      this.toggleRow(
        "edge-scroll",
        "Edge scroll",
        window.localStorage.getItem("alloymarch.edgeScroll") === "on",
        (value) => {
          window.localStorage.setItem("alloymarch.edgeScroll", value ? "on" : "off");
        }
      ),
      this.toggleRow(
        "crosshair",
        "Left-click orders (right selects)",
        loadMouseScheme() === "left-orders",
        (value) => saveMouseScheme(value ? "left-orders" : "right-orders")
      )
    );
    panel.appendChild(rows);
    panel.appendChild(
      el(
        "p",
        "settings-note",
        "Mouse scheme — off: left-click selects and right-click orders. On: left-click orders and right-click selects."
      )
    );

    const display = el("div", "settings-display");
    display.append(
      iconLabel("field-label with-icon", "expand", "DISPLAY"),
      el("p", "settings-note", "Fullscreen fills the screen with the battlefield. Alt+Enter does the same during a match.")
    );
    const fullscreen = iconButton("secondary-button wide", "expand", "TOGGLE FULLSCREEN", () => void this.refreshFullscreenButton(fullscreen));
    display.appendChild(fullscreen);
    panel.appendChild(display);

    panel.append(
      el("p", "settings-note", "Settings are stored on this device and apply immediately to the menu and to battle SFX.")
    );
    layout.appendChild(panel);

    // The control ledger lives in the Field Manual; settings stay about
    // preferences only, so the old "field controls" column is gone.
    const manual = iconButton("ghost-button wide", "manual", "OPEN FIELD MANUAL", () => this.showManual());
    panel.appendChild(manual);
    layout.appendChild(panel);
    screen.appendChild(layout);

    this.syncFullscreenLabel(fullscreen);
  }

  private async refreshFullscreenButton(button: HTMLButtonElement): Promise<void> {
    await toggleFullscreen(document.documentElement);
    this.syncFullscreenLabel(button);
  }

  private syncFullscreenLabel(button: HTMLButtonElement): void {
    const label = button.querySelector(".btn-label");
    if (label) label.textContent = isFullscreen() ? "EXIT FULLSCREEN" : "TOGGLE FULLSCREEN";
  }

  private fogField(
    initial: FogMode,
    onChange: (mode: FogMode) => void
  ): { field: HTMLElement; select: HTMLSelectElement; hint: HTMLElement } {
    const field = el("label", "field compact fog-field");
    field.append(iconLabel("field-label with-icon", "eye", "FOG MODE"));
    const select = el("select", "text-input fog-select");
    for (const choice of FOG_CHOICES) {
      const option = el("option", "", choice.name);
      option.value = choice.id;
      if (choice.id === initial) option.selected = true;
      select.appendChild(option);
    }
    const hint = el("span", "field-hint", FOG_CHOICES.find((choice) => choice.id === initial)?.blurb ?? "");
    select.addEventListener("change", () => {
      const mode = FOG_MODES.find((entry) => entry === select.value) ?? DEFAULT_FOG_MODE;
      hint.textContent = FOG_CHOICES.find((choice) => choice.id === mode)?.blurb ?? "";
      onChange(mode);
    });
    field.append(select, hint);
    return { field, select, hint };
  }

  /* ---------------- skirmish setup ---------------- */

  showSkirmish(): void {
    const screen = this.mountScreen("skirmish");
    const state = {
      mapId: MAP_PRESETS[0].id,
      difficulty: "normal" as BotDifficulty,
      credits: 3500,
      fogMode: DEFAULT_FOG_MODE as FogMode,
      callsign: this.callsign
    };

    screen.appendChild(this.pageHeader("SKIRMISH", "Deployment order", () => this.showHome()));

    const layout = el("div", "setup-layout");
    const form = el("section", "panel setup-panel");
    form.append(iconLabel("panel-tag with-icon", "map", "DEPLOYMENT ORDER"));

    const nameField = el("label", "field");
    nameField.append(iconLabel("field-label with-icon", "users", "CALLSIGN"));
    const nameInput = el("input", "text-input");
    nameInput.type = "text";
    nameInput.maxLength = 18;
    nameInput.value = state.callsign;
    nameInput.addEventListener("input", () => {
      state.callsign = nameInput.value;
    });
    nameField.appendChild(nameInput);
    form.appendChild(nameField);

    form.append(iconLabel("field-label with-icon", "map", "BATTLEFIELD"));
    const mapRow = el("div", "map-row");
    for (const preset of MAP_PRESETS) {
      const card = el("button", "map-card");
      card.type = "button";
      card.dataset.map = preset.id;
      const art = el("span", `map-art map-art-${preset.id}`);
      art.innerHTML = `<span class="map-preview">${mapPreviewMarkup(preset.id)}</span>`;
      const title = el("span", "card-title-row");
      title.append(el("span", "map-name", preset.name), uiIcon("check", "card-check"));
      card.append(art, title, el("span", "map-copy", preset.description));
      if (preset.id === state.mapId) card.classList.add("selected");
      card.addEventListener("click", () => {
        state.mapId = preset.id;
        mapRow.querySelectorAll(".map-card").forEach((entry) => entry.classList.remove("selected"));
        card.classList.add("selected");
      });
      mapRow.appendChild(card);
    }
    form.appendChild(mapRow);

    form.append(iconLabel("field-label with-icon", "chip", "OPPOSING COMMANDER"));
    const difficultyRow = el("div", "difficulty-row");
    for (const [index, difficulty] of DIFFICULTIES.entries()) {
      const card = el("button", "difficulty-card");
      card.type = "button";
      const title = el("span", "difficulty-head");
      title.append(
        uiIcon(`rank-${index + 1}` as UiIconKey, "rank-icon"),
        el("span", "difficulty-name", difficulty.name),
        uiIcon("check", "card-check")
      );
      card.append(title, el("span", "difficulty-copy", difficulty.blurb));
      if (difficulty.id === state.difficulty) card.classList.add("selected");
      card.addEventListener("click", () => {
        state.difficulty = difficulty.id;
        difficultyRow.querySelectorAll(".difficulty-card").forEach((entry) => entry.classList.remove("selected"));
        card.classList.add("selected");
      });
      difficultyRow.appendChild(card);
    }
    form.appendChild(difficultyRow);

    const bottomRow = el("div", "setup-bottom");
    const creditField = el("label", "field compact");
    creditField.append(iconLabel("field-label with-icon", "coin", "STARTING CREDITS"));
    const creditSelect = el("select", "text-input");
    for (const value of [2500, 3500, 5000]) {
      const option = el("option", "", `$${value.toLocaleString("en-US")}`);
      option.value = String(value);
      if (value === state.credits) option.selected = true;
      creditSelect.appendChild(option);
    }
    creditSelect.addEventListener("change", () => {
      state.credits = Number(creditSelect.value);
    });
    creditField.appendChild(creditSelect);

    const seedField = el("label", "field compact");
    seedField.append(iconLabel("field-label with-icon", "seed", "SEED (OPTIONAL)"));
    const seedInput = el("input", "text-input");
    seedInput.type = "number";
    // A fresh seed is generated every time the deployment screen opens, so
    // each skirmish gets different terrain and a different AI opening.
    seedInput.value = String(randomSeed());
    seedInput.placeholder = "random";
    seedField.appendChild(seedInput);

    const fog = this.fogField(state.fogMode, (mode) => {
      state.fogMode = mode;
    });

    bottomRow.append(creditField, seedField, fog.field);
    form.appendChild(bottomRow);

    const deploy = iconButton("primary-button wide deploy", "skirmish", "DEPLOY FORCES", () => {
      this.callsign = (state.callsign || "Commander").slice(0, 18);
      window.localStorage.setItem(PLAYER_KEY, this.callsign);
      const seed = seedInput.value.trim() === "" ? randomSeed() : Number(seedInput.value) >>> 0;
      const config: LocalBattleConfig = {
        mode: "local",
        seed,
        mapId: state.mapId,
        playerName: this.callsign,
        opponentName:
          state.difficulty === "easy" ? "Recruit AI" : state.difficulty === "hard" ? "Veteran AI" : "Marshal AI",
        difficulty: state.difficulty,
        startingCredits: state.credits,
        fogMode: state.fogMode
      };
      this.lastLocal = config;
      this.mountBattle(config);
    });
    form.appendChild(deploy);
    layout.appendChild(form);

    const briefing = el("aside", "panel briefing-panel");
    briefing.append(
      iconLabel("panel-tag with-icon", "flag", "BRIEFING"),
      el("h2", "briefing-title", "BREAK THE COMPACT"),
      el("p", "briefing-copy", "Destroy every enemy structure to claim the basin. Builders are unarmed: escort them while they raise extractors and factories."),
      el("div", "briefing-divider")
    );
    const steps = el("ol", "briefing-steps");
    for (const step of [
      "Queue builders at the Command Center.",
      "Secure nearby resource pools with extractors.",
      "Raise a Land Factory, then upgrade it for heavy armour.",
      "Screen your economy with turrets and missile batteries.",
      "Push with a combined-arms group: tanks, artillery and anti-air."
    ]) {
      steps.appendChild(el("li", "", step));
    }
    briefing.appendChild(steps);
    briefing.append(
      el("div", "briefing-divider"),
      el("p", "briefing-note", "Tip: with an engineer selected, click an unfinished structure to help construct it or a damaged one to repair it. Shift-place or Shift-click an engineering target to queue it after the current job. Double-click a unit to select all of its kind. Double right-click issues an attack-move.")
    );
    layout.appendChild(briefing);
    screen.appendChild(layout);
  }

  /* ---------------- multiplayer lobby ---------------- */

  showLobby(): void {
    if (!this.runtime.onlineEnabled) {
      this.showHome();
      return;
    }
    const screen = this.mountScreen("lobby");
    screen.appendChild(this.pageHeader("MULTIPLAYER", "Authoritative matches", () => this.showHome()));

    const layout = el("div", "lobby-layout");
    const panel = el("section", "panel lobby-panel");
    panel.append(iconLabel("panel-tag with-icon", "radar", "MATCHMAKING TERMINAL"), el("h2", "lobby-title", "FIND A WAR"));

    // Username bar: persisted, length-capped, and shown with its limit so the
    // commander knows exactly what the server will accept.
    const nameField = el("label", "field username-field");
    const nameHead = el("span", "field-head");
    nameHead.append(iconLabel("field-label with-icon", "users", "USERNAME"));
    const nameCount = el("span", "field-count", `${this.callsign.length}/${USERNAME_LIMIT}`);
    nameHead.append(nameCount);
    nameField.appendChild(nameHead);
    const nameInput = el("input", "text-input username-input");
    nameInput.type = "text";
    nameInput.maxLength = USERNAME_LIMIT;
    nameInput.value = this.callsign;
    nameInput.spellcheck = false;
    nameInput.placeholder = "Commander";
    nameInput.setAttribute("aria-label", "Multiplayer username");
    const commit = (trimEdges: boolean): void => {
      const clean = sanitizeUsername(nameInput.value);
      if (trimEdges) {
        const trimmed = clean.trim();
        if (trimmed !== nameInput.value) nameInput.value = trimmed;
      } else if (clean !== nameInput.value) {
        nameInput.value = clean;
      }
      nameCount.textContent = `${clean.trim().length}/${USERNAME_LIMIT}`;
      this.callsign = clean.trim() || "Commander";
      window.localStorage.setItem(PLAYER_KEY, this.callsign);
    };
    nameInput.addEventListener("input", () => commit(false));
    // Trailing spaces are only tidied once the commander leaves the field, so
    // typing "Commander Nova" never fights the cursor.
    nameInput.addEventListener("blur", () => commit(true));
    nameField.appendChild(nameInput);
    panel.appendChild(nameField);

    const status = el("div", "lobby-status");
    const statusBody = el("div", "lobby-status-body");
    const statusTitle = el("div", "lobby-status-title", "STANDBY");
    const statusCopy = el("div", "lobby-status-copy", "Connect to a match server to fight a human commander.");
    statusBody.append(statusTitle, statusCopy);
    status.append(uiIcon("radar", "status-icon"), statusBody);
    panel.appendChild(status);

    const fog = this.fogField(DEFAULT_FOG_MODE, () => undefined);
    panel.appendChild(fog.field);

    const quick = el("div", "lobby-actions");
    const findButton = iconButton("primary-button", "radar", "QUICK MATCH", async () => {
      const client = await this.ensureOnline(nameInput.value);
      if (!client) return;
      client.findMatch({ fogMode: normalizeFogMode(fog.select.value) });
      statusTitle.textContent = "SEARCHING";
      statusCopy.textContent = "Scanning the queue for an available commander…";
      findButton.disabled = true;
      cancelButton.disabled = false;
    });
    const cancelButton = iconButton("ghost-button", "close", "CANCEL", () => {
      this.online?.cancelQueue();
      statusTitle.textContent = "STANDBY";
      statusCopy.textContent = "Queue cancelled.";
      findButton.disabled = false;
      cancelButton.disabled = true;
    });
    cancelButton.disabled = true;
    quick.append(findButton, cancelButton);
    panel.appendChild(quick);

    const divider = el("div", "lobby-divider");
    divider.append(el("span", "", "OR"));
    panel.appendChild(divider);

    const practiceRow = el("div", "practice-row");
    const practiceSelect = el("select", "text-input");
    for (const difficulty of DIFFICULTIES) {
      const option = el("option", "", `VS ${difficulty.name} AI`);
      option.value = difficulty.id;
      practiceSelect.appendChild(option);
    }
    practiceSelect.value = "normal";
    const practiceButton = iconButton("secondary-button", "bot", "PRACTICE VS AI", async () => {
      const client = await this.ensureOnline(nameInput.value);
      if (!client) return;
      client.findMatch({
        practice: true,
        difficulty: practiceSelect.value as BotDifficulty,
        fogMode: normalizeFogMode(fog.select.value)
      });
      statusTitle.textContent = "SPINNING UP";
      statusCopy.textContent = "Deploying a bot commander on the authoritative server…";
    });
    practiceRow.append(practiceSelect, practiceButton);
    panel.appendChild(practiceRow);

    const roomRow = el("div", "room-row");
    const createButton = iconButton("ghost-button", "key", "CREATE PRIVATE ROOM", async () => {
      const client = await this.ensureOnline(nameInput.value);
      if (!client) return;
      client.createRoom({ fogMode: normalizeFogMode(fog.select.value) });
      statusTitle.textContent = "OPENING ROOM";
      statusCopy.textContent = "Requesting an invite code…";
    });
    roomRow.appendChild(createButton);
    panel.appendChild(roomRow);

    const joinRow = el("div", "join-row");
    const codeInput = el("input", "text-input code-input");
    codeInput.type = "text";
    codeInput.placeholder = "INVITE CODE";
    codeInput.maxLength = 6;
    codeInput.addEventListener("input", () => {
      codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
    });
    const joinButton = iconButton("secondary-button", "join", "JOIN", async () => {
      if (codeInput.value.length !== 6) {
        statusCopy.textContent = "Invite codes are six characters.";
        return;
      }
      const client = await this.ensureOnline(nameInput.value);
      if (!client) return;
      client.joinRoom(codeInput.value);
      statusTitle.textContent = "JOINING";
      statusCopy.textContent = "Locating that room…";
    });
    joinRow.append(codeInput, joinButton);
    panel.appendChild(joinRow);

    layout.appendChild(panel);

    const side = el("aside", "panel lobby-side");
    side.append(iconLabel("panel-tag with-icon", "signal", "NETWORK"));
    const connection = el("div", "connection-card");
    const connectionDot = el("span", "connection-dot");
    const connectionText = el("span", "connection-text", "NOT CONNECTED");
    connection.append(uiIcon("signal", "connection-icon"), connectionDot, connectionText);
    side.appendChild(connection);

    const pingLine = el("div", "network-line", "PING —");
    side.appendChild(pingLine);

    side.append(
      el("div", "briefing-divider"),
      el("p", "briefing-note", "All matches run on the server at a fixed 30 Hz. Orders are validated server-side, snapshots arrive at 15 Hz, and a dropped commander can reclaim their seat for 75 seconds.")
    );
    const leaveRoom = iconButton("ghost-button wide", "leave", "LEAVE ROOM", () => {
      this.online?.leaveRoom();
      statusTitle.textContent = "STANDBY";
      statusCopy.textContent = "You left the room.";
      findButton.disabled = false;
      cancelButton.disabled = true;
      roomRow.classList.remove("room-open");
      roomRow.querySelectorAll(".room-code").forEach((node) => node.remove());
      codeInput.value = "";
    });
    side.appendChild(leaveRoom);
    layout.appendChild(side);

    screen.appendChild(layout);

    this.lobbyUnsubscribe?.();
    // Handlers are attached the first time a client exists.
    this.lobbyContext = {
      statusTitle,
      statusCopy,
      connectionDot,
      connectionText,
      pingLine,
      findButton,
      cancelButton,
      codeInput,
      roomRow
    };
    this.refreshLobbyContext();
  }

  private lobbyContext: {
    statusTitle: HTMLElement;
    statusCopy: HTMLElement;
    connectionDot: HTMLElement;
    connectionText: HTMLElement;
    pingLine: HTMLElement;
    findButton: HTMLButtonElement;
    cancelButton: HTMLButtonElement;
    codeInput: HTMLInputElement;
    roomRow: HTMLElement;
  } | null = null;

  private refreshLobbyContext(): void {
    if (!this.lobbyContext) return;
    const state = this.online?.connectionState ?? "offline";
    this.lobbyContext.connectionText.textContent = labelForConnection(state);
    this.lobbyContext.connectionDot.className = `connection-dot ${state}`;
    if (this.online) {
      this.lobbyContext.pingLine.textContent = `PING ${Math.round(this.online.pingMs)} ms`;
    }
  }

  private async ensureOnline(name: string): Promise<OnlineClient | null> {
    const cleanName = sanitizeUsername(name || this.callsign || "Commander").trim() || "Commander";
    this.callsign = cleanName;
    window.localStorage.setItem(PLAYER_KEY, cleanName);
    const existing = this.online;
    if (existing) {
      const state: ConnectionState = existing.connectionState;
      if (state === "online") return existing;
      if (state === "connecting") {
        await new Promise((resolve) => window.setTimeout(resolve, 500));
        const settled: ConnectionState = existing.connectionState;
        return settled === "online" ? existing : null;
      }
      // A client stuck in reconnect/offline must not keep retrying behind the
      // lobby while we open a fresh connection.
      existing.close();
    }

    const client = new OnlineClient(this.runtime.websocketUrl);
    this.online = client;
    this.lobbyUnsubscribe = client.subscribe({
      welcome: () => this.refreshLobbyContext(),
      connection: (state: ConnectionState) => {
        this.refreshLobbyContext();
        if (this.lobbyContext) {
          this.lobbyContext.connectionText.textContent = labelForConnection(state);
          if (state === "reconnecting") this.lobbyContext.statusCopy.textContent = "Connection lost. Reconnecting…";
        }
      },
      ping: () => this.refreshLobbyContext(),
      queueStatus: ({ position, size }) => {
        if (!this.lobbyContext) return;
        this.lobbyContext.statusTitle.textContent = size > 0 ? `SEARCHING · ${position}/${size}` : "SEARCHING";
        this.lobbyContext.statusCopy.textContent =
          size > 1 ? "Another commander is in the queue. Match starting shortly." : "Waiting for an opponent to queue.";
      },
      room: ({ code, players }) => {
        if (!this.lobbyContext) return;
        this.lobbyContext.statusTitle.textContent = `ROOM ${code}`;
        this.lobbyContext.statusCopy.textContent =
          players.length < 2 ? "Share the invite code. Waiting for an opponent…" : "Opponent found. Deploying…";
        this.lobbyContext.findButton.disabled = true;
        this.lobbyContext.cancelButton.disabled = true;
        this.lobbyContext.roomRow.classList.add("room-open");
        this.lobbyContext.roomRow.dataset.code = code;
        this.lobbyContext.roomRow.querySelectorAll(".room-code").forEach((node) => node.remove());
        const codeLine = el("div", "room-code", code);
        this.lobbyContext.roomRow.appendChild(codeLine);
      },
      roomClosed: () => {
        /* match-start follows */
      },
      matchStart: (info) => this.startOnlineMatch(info),
      error: (message) => {
        this.uiAudio.play("error");
        if (this.lobbyContext) {
          this.lobbyContext.statusTitle.textContent = "UNAVAILABLE";
          this.lobbyContext.statusCopy.textContent = message;
          this.lobbyContext.findButton.disabled = false;
          this.lobbyContext.cancelButton.disabled = true;
        }
      }
    });

    try {
      await client.connect(cleanName);
      this.refreshLobbyContext();
      return client;
    } catch (error) {
      this.uiAudio.play("error");
      if (this.lobbyContext) {
        this.lobbyContext.statusTitle.textContent = "NO SERVER";
        this.lobbyContext.statusCopy.textContent =
          error instanceof Error ? error.message : "Could not reach the match server.";
        this.lobbyContext.connectionText.textContent = "OFFLINE";
        this.lobbyContext.connectionDot.className = "connection-dot offline";
      }
      return null;
    }
  }

  /* ---------------- battle ---------------- */

  private startOnlineMatch(info: MatchStartInfo): void {
    if (!this.online) return;
    this.lobbyUnsubscribe?.();
    this.lobbyUnsubscribe = null;
    this.lobbyContext = null;
    const config: BattleConfig = { mode: "online", client: this.online, start: info };
    this.mountBattle(config);
  }

  private mountBattle(config: BattleConfig): void {
    // A real match needs the GPU context; the backdrop gives it up here only.
    attractSession.release();
    this.menuMusic.stop();
    if (this.battle) {
      this.battle.stop();
      this.battle = null;
    }
    this.lobbyUnsubscribe?.();
    this.lobbyUnsubscribe = null;
    clear(this.root);
    this.screenName = "battle";
    const host = el("div", "battle-host");
    this.root.appendChild(host);
    this.screen = host;

    const controller = new BattleController(host, config, {
      onExit: () => {
        if (config.mode === "online") this.teardownOnline();
        this.showHome();
      },
      onRestart: () => {
        if (this.lastLocal) {
          const next = { ...this.lastLocal, seed: randomSeed() };
          this.lastLocal = next;
          this.mountBattle(next);
        } else {
          this.showHome();
        }
      }
    });
    this.battle = controller;
    controller.start();
  }

  /* ---------------- manual ---------------- */

  showManual(): void {
    const screen = this.mountScreen("manual");
    screen.appendChild(this.pageHeader("FIELD MANUAL", "Doctrine and live demonstrations", () => this.showHome()));

    // The manual is three pages rather than one long scroll: a demonstration,
    // a browsable roster, and a control ledger. Each tab is short enough to read
    // and a visitor can go straight to the one they care about.
    const tabsBar = el("div", "manual-tabs");
    type ManualTab = "doctrine" | "roster" | "controls";
    const pages = new Map<ManualTab, HTMLElement>();
    const tabButtons = new Map<ManualTab, HTMLButtonElement>();
    const layout = el("div", "manual-layout");
    screen.append(tabsBar, layout);

    const setTab = (tab: ManualTab): void => {
      for (const [id, page] of pages) page.hidden = id !== tab;
      for (const [id, button] of tabButtons) {
        button.classList.toggle("active", id === tab);
        button.setAttribute("aria-pressed", String(id === tab));
      }
      if (tab === "roster") roster.resize();
    };
    const addTab = (id: ManualTab, label: string, build: (page: HTMLElement) => void): HTMLElement => {
      const button = el("button", "manual-tab", label);
      button.type = "button";
      button.dataset.tab = id;
      button.addEventListener("click", () => setTab(id));
      tabsBar.appendChild(button);
      tabButtons.set(id, button);
      const page = el("div", "manual-page");
      page.dataset.page = id;
      layout.appendChild(page);
      pages.set(id, page);
      build(page);
      return page;
    };

    /* ---------------- doctrine ---------------- */
    let roster!: { resize: () => void };
    addTab("doctrine", "DOCTRINE", (page) => this.buildDoctrinePage(page));
    addTab("roster", "ROSTER", (page) => {
      roster = this.buildRosterPage(page);
    });
    addTab("controls", "CONTROLS", (page) => this.buildControlsPage(page));
    setTab("doctrine");
  }

  /** Live demonstrations plus the short doctrine bullets. */
  private buildDoctrinePage(page: HTMLElement): void {
    const live = el("section", "panel manual-live");
    const liveHead = el("div", "manual-live-head");
    const liveTag = iconLabel("panel-tag with-icon", "crosshair", "LIVE FIELD SIMULATION");
    const liveStatus = el("div", "manual-live-status", "REAL SIMULATION · 30 Hz");
    liveHead.append(liveTag, liveStatus);

    const stage = el("div", "manual-live-stage");
    const canvasHost = el("div", "manual-live-canvas");
    const stageCaption = el("div", "manual-live-caption");
    const stageTitle = el("strong", "manual-live-title", MANUAL_SCENARIOS[0].title);
    const stageCopy = el("span", "manual-live-copy", MANUAL_SCENARIOS[0].caption);
    stageCaption.append(stageTitle, stageCopy);

    const tabs = el("div", "manual-live-tabs");
    const tabButtons = new Map<ManualScenario, HTMLButtonElement>();
    for (const info of MANUAL_SCENARIOS) {
      const tab = el("button", `manual-live-tab${info.id === "objective" ? " active" : ""}`, info.title);
      tab.type = "button";
      tab.dataset.scenario = info.id;
      tab.setAttribute("aria-pressed", String(info.id === "objective"));
      tab.addEventListener("click", () => this.selectManualScenario(info, tabButtons, stageTitle, stageCopy));
      tabButtons.set(info.id, tab);
      tabs.appendChild(tab);
    }
    stage.append(canvasHost, stageCaption);
    live.append(liveHead, stage, tabs);
    page.appendChild(live);

    const grid = el("div", "manual-grid");
    for (const info of MANUAL_SCENARIOS) {
      const card = el("button", `panel manual-card manual-scenario${info.id === "objective" ? " active" : ""}`);
      card.type = "button";
      card.dataset.scenario = info.id;
      card.setAttribute("aria-pressed", String(info.id === "objective"));
      const bullets = el("ul", "manual-bullets");
      for (const line of DOCTRINE[info.id]) bullets.appendChild(el("li", "", line));
      card.append(iconLabel("panel-tag with-icon", DOCTRINE_ICONS[info.id], info.title), bullets);
      card.addEventListener("click", () => {
        this.selectManualScenario(info, tabButtons, stageTitle, stageCopy);
        live.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      grid.appendChild(card);
    }
    page.appendChild(grid);

    stageTitle.textContent = MANUAL_SCENARIOS[0].title;
    stageCopy.textContent = MANUAL_SCENARIOS[0].caption;
    this.manualDemo?.destroy();
    this.manualDemo = new ManualDemo(canvasHost, (info) => {
      stageTitle.textContent = info.title;
      stageCopy.textContent = info.caption;
      liveStatus.textContent = `LIVE · ${info.title} · REAL SIMULATION`;
    });
  }

  /** Every unit and structure, each on a live turntable. */
  private buildRosterPage(page: HTMLElement): { resize: () => void } {
    const boardHost = el("div", "showcase-board");
    const board = new ShowcaseBoard(boardHost);
    const groups: { title: string; icon: UiIconKey; specs: { spec: ShowcaseSpec; name: string; cost: number; blurb: string; meta: string }[] }[] = [
      {
        title: "UNITS",
        icon: "chip",
        specs: Object.values(UNIT_DEFINITIONS).map((unit) => ({
          spec: { type: "unit", kind: unit.kind } as ShowcaseSpec,
          name: unit.name,
          cost: unit.cost,
          blurb: unit.description,
          meta: `${unit.hp} HP · ${Math.round(unit.speed)} speed`
        }))
      },
      {
        title: "STRUCTURES",
        icon: "chip",
        specs: BUILDABLE_BUILDINGS.map((kind) => {
          const building = BUILDING_DEFINITIONS[kind];
          return {
            spec: { type: "building", kind } as ShowcaseSpec,
            name: building.name,
            cost: building.cost,
            blurb: building.description,
            meta: `${building.levels[0].hp} HP · ${building.footprint.w}×${building.footprint.h}`
          };
        })
      }
    ];

    for (const group of groups) {
      const section = el("section", "panel showcase-group");
      const head = el("div", "showcase-group-head");
      head.append(iconLabel("panel-tag with-icon", group.icon, group.title));
      section.appendChild(head);
      const grid = el("div", "showcase-grid");
      for (const entry of group.specs) {
        const card = el("article", "showcase-card");
        const stage = el("div", "showcase-stage");
        const info = el("div", "showcase-info");
        const top = el("div", "showcase-name-row");
        top.append(el("span", "showcase-name", entry.name), el("span", "showcase-cost", `$${entry.cost.toLocaleString("en-US")}`));
        info.append(top, el("p", "showcase-blurb", entry.blurb), el("span", "showcase-meta", entry.meta));
        card.append(stage, info);
        grid.appendChild(card);
        board.add(stage, entry.spec, 0);
      }
      section.appendChild(grid);
      page.appendChild(section);
    }

    page.appendChild(boardHost);
    // Poll once per frame while the page is on screen to keep in sync with
    // layout changes; the board only reads rects, so this is cheap.
    const interval = window.setInterval(() => {
      if (!page.isConnected) {
        window.clearInterval(interval);
        board.destroy();
        return;
      }
      board.resize();
    }, 400);
    return {
      resize: () => board.resize()
    };
  }

  private buildControlsPage(page: HTMLElement): void {
    const controls = el("section", "panel controls-panel");
    controls.append(iconLabel("panel-tag with-icon", "crosshair", "CONTROLS"));
    const mouse = mouseButtonLabels(loadMouseScheme());
    const groups: { title: string; rows: [string, string][] }[] = [
      {
        title: "SELECTION",
        rows: [
          [`${mouse.select} / drag`, "Select friendly assets · click an enemy to inspect · drag to box-select"],
          [`Double ${mouse.select.toLowerCase()}`, "Select every on-screen unit of that kind"],
          ["1-9", "Recall a control group (double-tap to centre)"],
          ["Ctrl/Alt + 1-9", "Assign a control group"]
        ]
      },
      {
        title: "ORDERS",
        rows: [
          [mouse.order, "Move · attack · assist construction · repair · set rally"],
          [`Double ${mouse.order.toLowerCase()} / A`, "Attack-move"],
          [`${mouse.order} (engineer)`, "Assist construction · repair a friendly structure or unit"],
          ["Shift + engineer job", "Queue build / assist / repair behind the current job"],
          [`${mouse.order} (factory)`, "Set the destination for newly produced units"],
          ["S / H", "Stop / hold position"]
        ]
      },
      {
        title: "CAMERA & FIELD",
        rows: [
          ["Arrow keys / middle drag", "Pan camera"],
          ["Mouse wheel", "Zoom"],
          ["Screen-edge scroll", "Optional: enable under Settings"],
          ["F / Space", "Focus Command Center / last alert"],
          ["Esc", "Open the field pause menu — cancels an armed placement or attack-move first"],
          ["P / M", "Pause menu / mute battle SFX"],
          ["Alt+Enter", "Toggle fullscreen"]
        ]
      }
    ];
    for (const group of groups) {
      const body = el("div", "controls-group");
      body.append(el("h3", "controls-group-title", group.title));
      const table = el("div", "controls-table");
      for (const [key, action] of group.rows) {
        const row = el("div", "controls-row");
        row.append(el("span", "controls-key", key), el("span", "controls-action", action));
        table.appendChild(row);
      }
      body.appendChild(table);
      controls.appendChild(body);
    }
    page.appendChild(controls);
  }

  private selectManualScenario(
    info: { id: ManualScenario; title: string; caption: string },
    tabs: Map<ManualScenario, HTMLButtonElement>,
    title: HTMLElement,
    copy: HTMLElement
  ): void {
    this.manualDemo?.show(info.id);
    for (const [id, button] of tabs) {
      const active = id === info.id;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    }
    for (const card of this.screen?.querySelectorAll<HTMLElement>(".manual-scenario") ?? []) {
      const active = card.dataset.scenario === info.id;
      card.classList.toggle("active", active);
      card.setAttribute("aria-pressed", String(active));
    }
    title.textContent = info.title;
    copy.textContent = info.caption;
  }

  /* ---------------- shared bits ---------------- */

  private pageHeader(title: string, subtitle: string, onBack: () => void): HTMLElement {
    const header = el("header", "page-header");
    const back = el("button", "back-button has-icon", "");
    back.type = "button";
    back.setAttribute("aria-label", "Back to command");
    back.append(uiIcon("back", "btn-icon"), el("span", "btn-label", "COMMAND"));
    back.addEventListener("click", onBack);
    const text = el("div", "page-title-block");
    text.append(el("h1", "page-title", title), el("div", "page-subtitle", subtitle));
    header.append(back, text);
    return header;
  }

  get currentScreen(): ScreenName {
    return this.screenName;
  }

  get screenElement(): HTMLElement | null {
    return this.screen;
  }
}

/**
 * Title-only menu card. Descriptions were dropped deliberately: the home menu
 * is a switchboard, not documentation, and unlabelled copy kept stealing the
 * click target. Each card is a full-width row.
 */
function actionCard(variant: string, icon: UiIconKey, title: string, onClick: () => void): HTMLButtonElement {
  const card = el("button", `${variant} action-card`);
  card.type = "button";
  const text = el("span", "action-text");
  text.append(el("strong", "action-title", title));
  card.append(uiIcon(icon, "action-icon"), text, el("span", "action-chevron", "›"));
  card.addEventListener("click", onClick);
  return card;
}

function iconButton(className: string, icon: UiIconKey, label: string, onClick: () => void): HTMLButtonElement {
  const node = el("button", `${className} has-icon`);
  node.type = "button";
  node.append(uiIcon(icon, "btn-icon"), el("span", "btn-label", label));
  node.addEventListener("click", onClick);
  return node;
}

function iconLabel(className: string, icon: UiIconKey, text: string): HTMLSpanElement {
  const node = el("span", `${className} has-icon`);
  node.append(uiIcon(icon, "label-icon"), el("span", "label-text", text));
  return node;
}

function labelForConnection(state: ConnectionState): string {
  switch (state) {
    case "online":
      return "CONNECTED";
    case "connecting":
      return "CONNECTING…";
    case "reconnecting":
      return "RECONNECTING…";
    default:
      return "NOT CONNECTED";
  }
}

function randomSeed(): number {
  return Math.floor(Math.random() * 0xffffffff) >>> 0;
}
