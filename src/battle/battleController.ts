import { createBot, thinkAndEnqueue, type BotController } from "../game/ai";
import { loadMouseScheme } from "../app/controlSettings";
import type { FrameTick } from "../perf/frameCapture";
import { validateCommand } from "../game/commands";
import { validatePlacement } from "../game/placement";
import { SIM_DT } from "../game/constants";
import { StepClock } from "../engine/stepClock";
import { seatIncomeMultiplier } from "../game/difficulty";
import type { FogMode } from "../game/fog";
import { createMatch, stepMatch, type Match } from "../game/match";
import { createSnapshot } from "../game/snapshot";
import type { BuildingKind, BotDifficulty, Command, MatchMap, MatchResult, MatchSnapshot, SimEvent, TeamId } from "../game/types";
import type { MatchStartInfo } from "../multiplayer/protocol";
import type { OnlineClient } from "../multiplayer/onlineClient";
import { GameAudio } from "../audio/gameAudio";
import { AudioPreferences, type AudioSettings } from "../audio/audioSettings";
import { isEdgeScrollEnabled } from "../app/preferences";
import { BattleHud } from "./hud";
import { toggleFullscreen } from "../app/fullscreen";
import { BattleInput } from "./input";
import { BattleScene } from "./render3d/battleScene";
import { applySnapshot, createView, entityForSelection, type MatchView } from "./viewState";

/**
 * Battle controller: the browser host for a local skirmish or an online match.
 * It owns the render loop, selection, command forwarding and result screens.
 */

/** One seat at the table, as configured on the skirmish setup screen. */
export interface LocalRosterEntry {
  name: string;
  team: TeamId;
  /** Deployment slot on the map, 0-3. */
  spawnSlot: number;
  isBot: boolean;
  difficulty?: BotDifficulty;
}

export interface LocalBattleConfig {
  mode: "local";
  seed: number;
  mapId: string;
  playerName: string;
  opponentName: string;
  difficulty: BotDifficulty;
  startingCredits?: number;
  /** Per-match fog setting chosen in the skirmish setup. */
  fogMode?: FogMode;
  /**
   * Full seat list including the human player. When present this replaces the
   * default 1v1 pairing, which is what makes 2v2 and free-for-all skirmishes
   * possible.
   */
  roster?: LocalRosterEntry[];
}

export interface OnlineBattleConfig {
  mode: "online";
  client: OnlineClient;
  start: MatchStartInfo;
}

export type BattleConfig = LocalBattleConfig | OnlineBattleConfig;

export interface BattleCallbacks {
  onExit: () => void;
  onRestart: () => void;
}

export class BattleController {
  private readonly host: HTMLElement;
  private readonly config: BattleConfig;
  private readonly callbacks: BattleCallbacks;
  private readonly view: MatchView;
  private readonly scene: BattleScene;
  private readonly hud: BattleHud;
  private readonly input: BattleInput;
  private readonly audio = new GameAudio();
  /** Stored audio state; the battle only drives the sfx channel. */
  private readonly audioPreferences = new AudioPreferences();
  private readonly selection = new Set<number>();
  private readonly localBots: BotController[] = [];
  private readonly localMatch: Match | null;
  private unsubscribeOnline: (() => void) | null = null;
  private placementKind: BuildingKind | null = null;
  private paused = false;
  private menuOpen = false;
  private resultsShown = false;
  private frameHandle = 0;
  /**
   * Step banking for the local match. Two steps of debt is the most a frame may
   * carry: beyond that the device is simply too slow, and replaying the backlog
   * would only make the next frame worse.
   */
  private readonly clock = new StepClock({
    stepSeconds: SIM_DT,
    backlogAfterDrain: 2,
    maxFrameSeconds: 0.08
  });
  private stopped = false;
  private pendingEvents: SimEvent[] = [];
  private maxEffectIdSeen = 0;
  private lastAlertPoint: { x: number; y: number } | null = null;
  private onlineOpponentAway = false;
  /** Set only by the frame capture; null in normal play. */
  private frameObserver: ((tick: FrameTick) => void) | null = null;

  constructor(host: HTMLElement, config: BattleConfig, callbacks: BattleCallbacks) {
    this.host = host;
    this.config = config;
    this.callbacks = callbacks;
    // Register the sound channel with the preference store before anything can
    // change it, so a mute toggled from the pause menu reaches the mixer even if
    // it happens before the first frame.
    this.audioPreferences.track({ sfx: this.audio });

    const session = resolveSession(config);
    this.localMatch = session.match;
    this.view = createView(session.map, session.viewerTeam, session.viewerPlayerId);

    this.scene = new BattleScene(host, session.map, session.viewerTeam);
    this.hud = new BattleHud(host, this.scene, {
      onBuild: (kind) => this.startPlacement(kind),
      onProduce: (buildingId, kind) =>
        this.issue({ playerId: this.view.viewerPlayerId, type: "produce", buildingId, unitKind: kind }),
      onCancelProduction: (buildingId, index) =>
        this.issue({ playerId: this.view.viewerPlayerId, type: "cancel-production", buildingId, index }),
      onUpgrade: (buildingId, targetLevel) =>
        this.issue({ playerId: this.view.viewerPlayerId, type: "upgrade", buildingId, targetLevel }),
      onCancelUpgrade: (buildingId) =>
        this.issue({ playerId: this.view.viewerPlayerId, type: "cancel-upgrade", buildingId }),
      onSurrender: () => this.surrender(),
      onExit: () => this.exit(),
      onRestart: () => this.restart(),
      onTogglePause: () => this.togglePause(),
      onToggleFullscreen: () => this.toggleFullscreen(),
      onControlSettingsChanged: () => this.syncControlSettings(),
      getAudioSettings: () => this.audioPreferences.current,
      setAudioSettings: (settings) => this.updateAudioSettings(settings)
    });

    this.input = new BattleInput({
      container: host,
      scene: this.scene,
      hud: this.hud,
      getView: () => this.view,
      getSelection: () => this.selection,
      setSelection: (ids) => this.setSelection(ids),
      getPlacement: () => this.placementKind,
      setPlacement: (kind) => this.setPlacement(kind),
      issue: (command) => this.issue(command),
      isOnline: config.mode === "online",
      edgeScroll: isEdgeScrollEnabled(),
      mouseScheme: loadMouseScheme(),
      onTogglePause: () => this.togglePause(),
      onMute: () => this.toggleMute(),
      onFocusAlert: () => this.focusAlert(),
      isSuspended: () => this.paused || this.menuOpen,
      onSelectionChanged: (ids) => {
        if (ids.size > 0) this.audio.play("ui");
      }
    });

    // Escape belongs to the pause menu; the input layer delegates it here.
    this.input.setEscapeHandler(() => this.onEscape());

    this.hud.paintTerrain(session.map);
    this.scene.focus({ x: session.homeSpawn.x, y: session.homeSpawn.y });

    if (config.mode === "local" && this.localMatch) {
      // One controller per AI seat, so a 2v2 fields two opponents that think
      // independently instead of one bot driving both armies.
      for (const player of this.localMatch.state.players) {
        if (!player.isBot) continue;
        this.localBots.push(createBot(player.id, player.difficulty ?? config.difficulty));
      }
      applySnapshot(this.view, createSnapshot(this.localMatch.state, 0, []));
      this.snapshotApplied();
    } else if (config.mode === "online") {
      this.setupOnline(config);
    }
  }

  private setupOnline(config: OnlineBattleConfig): void {
    applySnapshot(this.view, config.start.snapshot, []);
    this.snapshotApplied();
    this.unsubscribeOnline = config.client.subscribe({
      snapshot: (snapshot) => this.applyOnlineSnapshot(snapshot),
      matchStart: (info) => this.applyOnlineStart(info),
      matchEnd: (result) => this.handleOnlineResult(result),
      opponentLeft: ({ playerName, reconnectSeconds }) => {
        this.onlineOpponentAway = true;
        this.hud.showToast(`${playerName} disconnected — waiting up to ${reconnectSeconds}s`);
      },
      opponentBack: ({ playerName }) => {
        this.onlineOpponentAway = false;
        this.hud.showToast(`${playerName} reconnected`);
      },
      error: (message) => this.hud.showToast(message),
      connection: (state) => {
        if (state === "reconnecting") this.hud.showToast("Connection lost — reconnecting…");
        else if (state === "offline") this.hud.showToast("Disconnected from the match server.");
      }
    });
  }

  /* ---------------- lifecycle ---------------- */

  /**
   * Observe every frame's work.
   *
   * Used by the URL-gated frame capture (`?perfCapture=`) to timestamp the
   * draw sequence. The hook is stored rather than called through a wrapper so an
   * ordinary session pays one property read per frame at most, and none when no
   * observer is set.
   */
  setFrameObserver(observer: ((tick: FrameTick) => void) | null): void {
    this.frameObserver = observer;
  }

  start(): void {
    this.clock.anchor(performance.now());
    this.resumeAudio();
    const loop = (now: number): void => {
      if (this.stopped) return;
      this.frameHandle = requestAnimationFrame(loop);
      // A long delta means a backgrounded tab, not a slow frame: cap it so the
      // first frame back does not try to replay the time the page was hidden.
      const dt = this.clock.tick(now);
      // Feed the frame-time watcher first: it can drop a quality tier before
      // this frame is drawn, which is cheaper than a frame of stutter.
      this.input.sampleFrame();
      this.update(dt);
    };
    this.frameHandle = requestAnimationFrame(loop);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    cancelAnimationFrame(this.frameHandle);
    this.unsubscribeOnline?.();
    this.input.dispose();
    this.hud.destroy();
    this.scene.dispose();
    this.audio.dispose();
  }

  private exit(): void {
    if (this.config.mode === "online") this.config.client.leaveRoom();
    this.stop();
    this.callbacks.onExit();
  }

  private restart(): void {
    this.stop();
    this.callbacks.onRestart();
  }

  /**
   * Escape opens the field pause menu (resume, settings, surrender, exit) and
   * closes it again. An armed placement or attack-move is cancelled first, so
   * Escape never drops you into the menu while you were mid-order.
   */
  private onEscape(): void {
    if (this.menuOpen || this.paused) {
      this.togglePause();
      return;
    }
    if (this.placementKind || this.input.isAttacking) {
      this.input.cancelModes();
      return;
    }
    if (this.view.phase === "finished") return;
    this.togglePause();
  }

  private toggleFullscreen(): void {
    void toggleFullscreen(this.host);
  }

  /** Push preference changes made inside a battle to the live input layer. */
  private syncControlSettings(): void {
    this.input.setEdgeScroll(isEdgeScrollEnabled());
    this.input.setMouseScheme(loadMouseScheme());
  }

  private updateAudioSettings(settings: AudioSettings): void {
    this.audioPreferences.update(settings);
  }

  private togglePause(): void {
    if (this.config.mode === "online") {
      // The server never pauses, but the menu itself still toggles.
      this.menuOpen = !this.menuOpen;
      if (this.menuOpen) this.hud.showPause({ online: true });
      else this.hud.hidePause();
      return;
    }
    if (this.view.phase === "finished") return;
    this.paused = !this.paused;
    if (this.paused) this.hud.showPause({ online: false });
    else this.hud.hidePause();
  }

  private toggleMute(): void {
    const muted = !this.audio.isMuted;
    this.audioPreferences.update({ sfxMuted: muted });
    this.hud.showToast(muted ? "Battle audio muted" : "Battle audio enabled");
  }

  private resumeAudio(): void {
    this.audioPreferences.reload();
    const onGesture = (): void => {
      void this.audio.resume();
      window.removeEventListener("pointerdown", onGesture);
      window.removeEventListener("keydown", onGesture);
    };
    window.addEventListener("pointerdown", onGesture);
    window.addEventListener("keydown", onGesture);
  }

  /* ---------------- loop ---------------- */

  private update(dt: number): void {
    const observationStart = this.frameObserver ? performance.now() : 0;
    if (this.localMatch && !this.paused && this.view.phase === "playing") {
      this.clock.add(dt);
      // The catch-up cap comes from the quality tier: a phone that falls behind
      // drops simulation steps rather than compounding the debt each frame.
      const steps = this.clock.drain(this.scene.quality.maxSimSteps);
      for (let index = 0; index < steps; index += 1) {
        for (const bot of this.localBots) thinkAndEnqueue(this.localMatch.state, bot);
        const events = stepMatch(this.localMatch, SIM_DT);
        this.pendingEvents.push(...events);
      }
      if (steps > 0) {
        const snapshot = createSnapshot(this.localMatch.state, this.view.viewerTeam, this.pendingEvents);
        applySnapshot(this.view, snapshot, this.pendingEvents);
        this.pendingEvents = [];
        this.snapshotApplied();
      }
    }

    this.pruneSelection();
    // Affordability changes with income and spending, not just mouse movement,
    // so re-evaluate the placement ghost every frame: it stays red while the
    // structure cannot be paid for and turns green the moment it can.
    this.refreshGhostValidity();
    this.scene.sync(this.view, dt);
    this.input.update(dt);
    this.hud.update(this.view, this.selection, {
      placementKind: this.placementKind,
      connection: this.connectionLabel(),
      pingMs: this.config.mode === "online" ? this.config.client.pingMs : undefined
    });
    this.processEffects();
    this.scene.render();

    if (this.view.phase === "finished" && !this.resultsShown) {
      this.showResults(this.view.winnerTeam);
    }

    // Hand over how long this frame's work took; the capture derives pacing and
    // phases from it, so the controller keeps no capture state of its own.
    if (this.frameObserver) {
      this.frameObserver({ start: observationStart, ms: performance.now() - observationStart });
    }
  }

  private snapshotApplied(): void {
    for (const event of this.view.events) {
      this.hud.pushEvent(event, this.view);
      this.audio.handleEvent(event, this.view.viewerPlayerId);
      if (event.x !== undefined && event.y !== undefined) this.lastAlertPoint = { x: event.x, y: event.y };
    }
    if (this.selection.size > 0) this.scene.setSelection(this.selection);
  }

  private processEffects(): void {
    const effects = this.view.effects;
    if (effects.length === 0) return;
    const fresh = [];
    let newest = this.maxEffectIdSeen;
    for (const effect of effects) {
      if (effect.id > this.maxEffectIdSeen) {
        fresh.push(effect);
        newest = Math.max(newest, effect.id);
      }
    }
    if (fresh.length === 0) return;
    this.maxEffectIdSeen = newest;
    this.audio.handleEffects(fresh, this.scene.centerOnView(), 1500);
  }

  /* ---------------- online ---------------- */

  private applyOnlineSnapshot(snapshot: MatchSnapshot): void {
    applySnapshot(this.view, snapshot, snapshot.events);
    this.snapshotApplied();
    if (snapshot.phase === "finished" && !this.resultsShown) this.showResults(snapshot.winnerTeam);
  }

  private applyOnlineStart(info: MatchStartInfo): void {
    applySnapshot(this.view, info.snapshot, info.snapshot.events);
    this.snapshotApplied();
  }

  private handleOnlineResult(result: MatchResult): void {
    if (!this.resultsShown) this.showResults(result.winnerTeam, result);
    this.onlineOpponentAway = false;
  }

  private connectionLabel(): string {
    if (this.config.mode === "local") return "LOCAL SIM";
    const state = this.config.client.connectionState;
    if (state === "online") return this.onlineOpponentAway ? "OPPONENT AWAY" : "ONLINE";
    if (state === "reconnecting") return "RECONNECTING";
    if (state === "offline") return "DISCONNECTED";
    return "CONNECTING";
  }

  /* ---------------- commands ---------------- */

  private issue(command: Command): void {
    if (this.view.phase !== "playing") return;
    if (this.config.mode === "online") {
      this.config.client.sendCommand(command);
      this.playOrderSound(command);
      return;
    }
    if (!this.localMatch) return;
    const error = validateCommand(this.localMatch.state, command);
    if (error) {
      this.hud.showToast(error);
      this.audio.play("alarm");
      return;
    }
    this.localMatch.state.commandQueue.push({ ...command, tick: this.localMatch.state.tick + 1 });
    this.playOrderSound(command);
  }

  /** A short field-comm chirp plus a ground ripple at the committed point. */
  private playOrderSound(command: Command): void {
    if (command.type === "move") {
      this.audio.play("order");
      this.scene.pulseAt(command.x, command.y);
    } else if (command.type === "set-rally") {
      this.audio.play("order");
      this.scene.pulseAt(command.x, command.y);
    } else if (command.type === "attack") {
      this.audio.play("order");
      const target = this.view.entities.get(command.targetId);
      if (target) this.scene.pulseAt(target.x, target.y, 0xff9a6a);
    }
  }

  private startPlacement(kind: BuildingKind): void {
    this.placementKind = kind;
    this.scene.setPlacement(kind);
    this.refreshGhostValidity();
    this.hud.showToast(`Place ${kind.replace("-", " ")} — left-click to deploy`);
  }

  /** Recompute placement legality (terrain, overlap and credits) for the ghost. */
  private refreshGhostValidity(): void {
    const kind = this.placementKind;
    if (!kind) return;
    const anchor = this.scene.ghostAnchor;
    if (!anchor) return;
    const credits = this.view.players.find((player) => player.id === this.view.viewerPlayerId)?.credits ?? 0;
    const error = validatePlacement({
      map: this.view.map,
      entities: [...this.view.entities.values()],
      kind,
      tileX: anchor.tileX,
      tileY: anchor.tileY,
      credits,
      ownerId: this.view.viewerPlayerId
    });
    this.scene.setGhostValidity(error === null);
  }

  private setPlacement(kind: BuildingKind | null): void {
    this.placementKind = kind;
    this.scene.setPlacement(kind);
  }

  private setSelection(ids: Set<number>): void {
    this.selection.clear();
    for (const id of ids) this.selection.add(id);
    this.scene.setSelection(this.selection);
  }

  private pruneSelection(): void {
    let changed = false;
    for (const id of [...this.selection]) {
      const entity = entityForSelection(this.view, id);
      if (!entity) {
        this.selection.delete(id);
        changed = true;
      } else if (entity.team !== this.view.viewerTeam && this.selection.size > 1) {
        this.selection.delete(id);
        changed = true;
      }
    }
    if (changed) this.scene.setSelection(this.selection);
  }

  /* ---------------- results ---------------- */

  private surrender(): void {
    if (this.config.mode === "online") {
      this.config.client.surrender();
      this.hud.hidePause();
      return;
    }
    if (!this.localMatch) return;
    const state = this.localMatch.state;
    if (state.phase === "playing") {
      state.phase = "finished";
      state.winnerTeam = 1;
      state.endedAt = state.time;
      state.events.push({ type: "match-ended", team: 1, message: "You surrendered." });
      const snapshot = createSnapshot(state, this.view.viewerTeam, state.events);
      applySnapshot(this.view, snapshot, state.events);
      this.snapshotApplied();
    }
    this.hud.hidePause();
  }

  private showResults(winnerTeam: TeamId | null, result?: MatchResult): void {
    this.resultsShown = true;
    this.hud.hidePause();
    const victory = winnerTeam === null ? null : winnerTeam === this.view.viewerTeam;
    const players = (result ? result.players : this.view.players).map((player) => ({
      name: player.name,
      team: player.team,
      isBot: player.isBot,
      stats: player.stats
    }));
    this.hud.showResults({
      victory,
      durationSeconds: result?.durationSeconds ?? this.view.time,
      players,
      viewerTeam: this.view.viewerTeam,
      online: this.config.mode === "online"
    });
  }

  private focusAlert(): void {
    if (this.lastAlertPoint) this.scene.focus(this.lastAlertPoint);
  }
}

function resolveSession(config: BattleConfig): {
  map: MatchMap;
  viewerTeam: TeamId;
  viewerPlayerId: number;
  /** Where the camera opens: the viewer's own deployment slot. */
  homeSpawn: { x: number; y: number };
  match: Match | null;
} {
  if (config.mode === "online") {
    const player = config.start.players.find((entry) => entry.id === config.start.viewerPlayerId);
    const map = config.start.map;
    const slot = config.start.spawnSlot ?? player?.team ?? 0;
    return {
      map,
      viewerTeam: player?.team ?? 0,
      viewerPlayerId: config.start.viewerPlayerId,
      homeSpawn: map.spawns[slot] ?? map.spawns[0],
      match: null
    };
  }

  // A configured roster (2v2, free-for-all, hand-picked slots) wins; the plain
  // 1v1 pairing is only the fallback for callers that pass no seats.
  const roster: LocalRosterEntry[] =
    config.roster && config.roster.length >= 2
      ? config.roster
      : [
          { name: config.playerName, team: 0, spawnSlot: 0, isBot: false },
          {
            name: config.opponentName,
            team: 1,
            spawnSlot: 1,
            isBot: true,
            difficulty: config.difficulty
          }
        ];

  const match = createMatch({
    seed: config.seed,
    mapId: config.mapId,
    startingCredits: config.startingCredits,
    fogMode: config.fogMode,
    players: roster.map((seat) => {
      // A seat without its own rank inherits the match's, so the same profile
      // lookup covers single-opponent skirmishes and four-player lobbies alike.
      const difficulty = seat.difficulty ?? config.difficulty;
      return {
        name: seat.name,
        team: seat.team,
        spawnSlot: seat.spawnSlot,
        isBot: seat.isBot,
        difficulty: seat.isBot ? difficulty : undefined,
        incomeMultiplier: seatIncomeMultiplier({ isBot: seat.isBot, difficulty })
      };
    })
  });
  // Seat 0 is always the human in a local match.
  const human = match.state.players[0];
  const humanSpawn = match.state.map.spawns[human.spawnSlot ?? human.team] ?? match.state.map.spawns[0];
  return {
    map: match.state.map,
    viewerTeam: human.team,
    viewerPlayerId: 0,
    homeSpawn: humanSpawn,
    match
  };
}
