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
import { readRuntimeConfig } from "./runtimeConfig";
import { MenuMusic, UiAudio, type UiSound } from "./uiAudio";

/**
 * Application shell: title screen, skirmish setup, multiplayer lobby, field
 * manual and the battle screen host. Screens are plain DOM owned here; battle
 * composition lives in `BattleController`.
 */

type ScreenName = "home" | "skirmish" | "lobby" | "manual" | "battle";

const PLAYER_KEY = "alloymarch.callsign";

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
  private attract: AttractMode | null = null;
  private readonly uiAudio: UiAudio;
  private readonly menuMusic: MenuMusic;
  private online: OnlineClient | null = null;
  private onlineUnsubscribe: (() => void) | null = null;
  private lobbyUnsubscribe: (() => void) | null = null;
  private lastLocal: LocalBattleConfig | null = null;
  private callsign: string;
  private readonly runtime = readRuntimeConfig();
  private serverStatus = "CHECKING…";

  constructor(root: HTMLElement) {
    this.root = root;
    this.serverStatus = this.runtime.onlineEnabled ? "CHECKING…" : "STATIC BUILD · SKIRMISH ONLY";
    this.root.classList.add("app-root");
    this.callsign = window.localStorage.getItem(PLAYER_KEY) ?? "Commander";
    const muted = window.localStorage.getItem("alloymarch.muted") === "1";
    this.uiAudio = new UiAudio(muted);
    this.menuMusic = new MenuMusic(muted);
    this.root.addEventListener("pointerdown", this.handleUiPress);
  }

  private syncAudioMute(): void {
    const muted = window.localStorage.getItem("alloymarch.muted") === "1";
    this.uiAudio.setMuted(muted);
    this.menuMusic.setMuted(muted);
  }

  private handleUiPress = (event: PointerEvent): void => {
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>("button, .toggle") : null;
    if (!target || target.matches(":disabled")) return;
    this.syncAudioMute();
    const sound: UiSound = target.classList.contains("back-button")
      ? "back"
      : target.classList.contains("action-card") || target.classList.contains("primary-button")
        ? "confirm"
        : "click";
    this.uiAudio.play(sound);
  };

  private teardownAttract(): void {
    this.attract?.destroy();
    this.attract = null;
  }

  /* ---------------- screen plumbing ---------------- */

  private mountScreen(name: ScreenName): HTMLElement {
    this.teardownAttract();
    this.menuMusic.stop();
    this.syncAudioMute();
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
    this.attract = new AttractMode(attractHost, (name) => {
      feedText.textContent = `LIVE SIMULATION · ${name.toUpperCase()}`;
    });
    this.menuMusic.start();

    const top = el("header", "home-top");
    const brand = el("div", "brand");
    brand.append(el("div", "brand-mark"), el("div", "brand-text", "ALLOYMARCH"));
    const meta = el("div", "home-meta");
    meta.append(el("span", "", "SLICE 01"), el("span", "dot"), el("span", "", "FIELD PROTOCOL"), el("span", "dot"));
    const status = el("span", "server-status", this.serverStatus);
    meta.append(status);
    top.append(brand, meta);
    screen.appendChild(top);

    const main = el("main", "home-main");
    const hero = el("section", "home-hero");
    hero.append(
      el("div", "eyebrow", "REAL-TIME STRATEGY"),
      el("h1", "hero-title", "ALLOYMARCH"),
      el("p", "hero-tagline", "Raise a base. Mass the armour. Break the enemy line.")
    );

    const actions = el("div", "home-actions");
    actions.appendChild(
      actionCard("secondary-button", "menu-skirmish", "SKIRMISH", "Deploy against the AI", () => this.showSkirmish())
    );
    if (this.runtime.onlineEnabled) {
      actions.appendChild(
        actionCard("secondary-button", "menu-multiplayer", "MULTIPLAYER", "Fight a human commander", () =>
          this.showLobby()
        )
      );
    }
    actions.appendChild(
      actionCard("secondary-button", "menu-manual", "FIELD MANUAL", "Doctrine and controls", () => this.showManual())
    );
    hero.appendChild(actions);

    const utility = el("div", "home-utility");
    utility.appendChild(iconButton("ghost-button settings-button", "gear", "SETTINGS", () => this.openSettings(screen)));
    hero.appendChild(utility);

    main.appendChild(hero);
    screen.appendChild(main);

    void this.refreshServerStatus(status);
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

  private openSettings(screen: HTMLElement): void {
    if (screen.querySelector(".settings-overlay")) return;
    const overlay = el("div", "settings-overlay");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "Settings");

    const panel = el("section", "settings-panel panel");
    const head = el("div", "settings-head");
    const close = el("button", "settings-close");
    close.type = "button";
    close.setAttribute("aria-label", "Close settings");
    close.append(uiIcon("close", "btn-icon"));
    head.append(iconLabel("panel-tag with-icon", "gear", "SETTINGS"), close);

    const rows = el("div", "settings-rows");
    rows.append(
      this.toggleRow("audio", "Audio", window.localStorage.getItem("alloymarch.muted") !== "1", (value) => {
        window.localStorage.setItem("alloymarch.muted", value ? "0" : "1");
        this.uiAudio.setMuted(!value);
        this.menuMusic.setMuted(!value);
      }),
      this.toggleRow(
        "edge-scroll",
        "Edge scroll",
        window.localStorage.getItem("alloymarch.edgeScroll") === "on",
        (value) => {
          window.localStorage.setItem("alloymarch.edgeScroll", value ? "on" : "off");
        }
      )
    );

    panel.append(
      head,
      el("p", "settings-copy", "Audio and camera preferences for this commander."),
      rows,
      el("p", "settings-note", "More display, audio and control options will move here when a full settings page lands.")
    );
    overlay.appendChild(panel);

    const closePanel = (): void => {
      window.removeEventListener("keydown", onKey);
      overlay.classList.add("closing");
      window.setTimeout(() => overlay.remove(), 160);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (!screen.isConnected) closePanel();
      else if (event.key === "Escape") closePanel();
    };
    close.addEventListener("click", closePanel);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closePanel();
    });
    window.addEventListener("keydown", onKey);
    screen.appendChild(overlay);
    close.focus();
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

  private async refreshServerStatus(node: HTMLElement): Promise<void> {
    if (!this.runtime.onlineEnabled) {
      this.serverStatus = "STATIC BUILD · SKIRMISH ONLY";
      node.textContent = this.serverStatus;
      return;
    }
    try {
      const response = await fetch(this.runtime.healthUrl, { cache: "no-store" });
      if (!response.ok) throw new Error("bad status");
      const body = (await response.json()) as { ok: boolean; rooms: number; clients: number };
      this.serverStatus = `SERVER ONLINE · ${body.rooms} MATCH${body.rooms === 1 ? "" : "ES"}`;
    } catch {
      this.serverStatus = "SERVER OFFLINE · SKIRMISH ONLY";
    }
    node.textContent = this.serverStatus;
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

    const nameField = el("label", "field");
    nameField.append(iconLabel("field-label with-icon", "users", "CALLSIGN"));
    const nameInput = el("input", "text-input");
    nameInput.type = "text";
    nameInput.maxLength = 18;
    nameInput.value = this.callsign;
    nameInput.addEventListener("input", () => {
      this.callsign = nameInput.value || "Commander";
      window.localStorage.setItem(PLAYER_KEY, this.callsign);
    });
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
    const cleanName = (name || this.callsign || "Commander").slice(0, 18);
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
    this.teardownAttract();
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
    screen.appendChild(this.pageHeader("FIELD MANUAL", "Doctrine and controls", () => this.showHome()));
    const layout = el("div", "manual-layout");

    const sections: { title: string; icon: UiIconKey; body: string; list?: string[] }[] = [
      {
        title: "OBJECTIVE",
        icon: "flag",
        body: "Destroy every enemy structure. Losing all of your own structures eliminates you from the match, even if vehicles survive."
      },
      {
        title: "ECONOMY",
        icon: "coin",
        body: "Credits arrive continuously. The Command Center generates a base income; Extractors must sit on amber resource pools and can be upgraded twice; Fabricators can be built anywhere for a small trickle."
      },
      {
        title: "CONSTRUCTION",
        icon: "wrench",
        body: "Select engineers (Builders or Combat Engineers), choose a structure from the command card, then place it. Multiple engineers speed construction, and Repair Bays project beams that heal nearby units and structures while accelerating unfinished sites. Right-click an unfinished site to assist; left-click a queued unit to refund it. Shift-place or Shift-click a site or damaged ally to queue the job after the current one; issuing a job without Shift abandons the current task and clears the queue."
      },
      {
        title: "COMBAT",
        icon: "crosshair",
        body: "Weapons trade differently against light, heavy, building and air armour. Artillery out-ranges defences but must stop to reload. Anti-air cannot hit ground. Laser tanks ignore interception; laser defence shoots down shells and missiles."
      },
      {
        title: "AIR",
        icon: "plane",
        body: "Aircraft ignore terrain. Gunships strafe ground, interceptors hunt aircraft, bombers flatten structures. Flak and missile batteries are the answer to all three."
      },
      {
        title: "FOG OF WAR",
        icon: "eye",
        body: "Each match carries its own fog mode. LINE OF SIGHT clears only around your units and remembers last-known structures. BASIC keeps explored ground clear forever, including enemy movement. NO FOG shows the whole battlefield and is intended for spectating."
      },
      {
        title: "ONLINE PLAY",
        icon: "multiplayer",
        body: "Quick match pairs you with another player. Private rooms share a six-character invite code. The server validates every order, broadcasts fog-filtered snapshots and holds your seat for 75 seconds after a disconnect."
      }
    ];

    const grid = el("div", "manual-grid");
    for (const section of sections) {
      const card = el("section", "panel manual-card");
      card.append(iconLabel("panel-tag with-icon", section.icon, section.title), el("p", "manual-copy", section.body));
      grid.appendChild(card);
    }
    layout.appendChild(grid);

    const controls = el("section", "panel controls-panel");
    controls.append(iconLabel("panel-tag with-icon", "crosshair", "CONTROLS"));
    const rows: [string, string][] = [
      ["Left click / drag", "Select friendly assets · click an enemy to inspect · drag to box-select"],
      ["Double left click", "Select every on-screen unit of that kind"],
      ["Left click (engineer)", "Assist construction · repair a friendly structure"],
      ["Shift + engineer job", "Queue build / assist / repair behind the current job"],
      ["Left click (factory)", "Set the destination for newly produced units"],
      ["Right click", "Move · attack · assist construction · repair · set rally"],
      ["Double right click / A", "Attack-move"],
      ["S / H", "Stop / hold position"],
      ["Ctrl/Alt + 1-9", "Assign control group"],
      ["1-9", "Recall group (double-tap to centre)"],
      ["Arrow keys / middle drag", "Pan camera"],
      ["Screen-edge scroll", "Optional: enable under Settings on the home screen"],
      ["Mouse wheel", "Zoom"],
      ["F / Space", "Focus Command Center / last alert"],
      ["Esc", "Cancel placement / attack-move, or clear the selection"],
      ["P / M", "Pause menu / mute"]
    ];
    const table = el("div", "controls-table");
    for (const [key, action] of rows) {
      const row = el("div", "controls-row");
      row.append(el("span", "controls-key", key), el("span", "controls-action", action));
      table.appendChild(row);
    }
    controls.appendChild(table);
    layout.appendChild(controls);
    screen.appendChild(layout);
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
    const build = el("div", "page-build", "ALLOYMARCH · SLICE 01");
    header.appendChild(build);
    return header;
  }

  get currentScreen(): ScreenName {
    return this.screenName;
  }

  get screenElement(): HTMLElement | null {
    return this.screen;
  }
}

function actionCard(
  variant: string,
  icon: UiIconKey,
  title: string,
  copy: string,
  onClick: () => void
): HTMLButtonElement {
  const card = el("button", `${variant} action-card`);
  card.type = "button";
  const text = el("span", "action-text");
  text.append(el("strong", "action-title", title), el("span", "action-copy", copy));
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
