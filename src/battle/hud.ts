import {
  availableUpgrades,
  BUILDING_DEFINITIONS,
  BUILDABLE_BUILDINGS,
  buildingDefinition,
  buildingLevel
} from "../content/buildings";
import { UNIT_DEFINITIONS, unitDefinition } from "../content/units";
import type {
  BuildingKind,
  BuildingState,
  EntityState,
  SimEvent,
  TeamId,
  UnitKind,
  UnitState
} from "../game/types";
import { TERRAIN_LAVA, TERRAIN_POOL, TERRAIN_ROCK, TERRAIN_WATER } from "../game/types";
import { paletteForCommander } from "./render3d/models";
import { AIR_VISUAL_HEIGHT, type BattleScene } from "./render3d/battleScene";
import { entityForSelection, renderableEntities, type MatchView } from "./viewState";
import { clear, el, formatNumber } from "../app/dom";
import { formatClock } from "../game/util";
import { iconMarkup, type IconKey } from "./icons";
import { buildingPreviewMarkup, unitPreviewMarkup } from "./render3d/buildingPreview";
import { toggleFullscreen } from "../app/fullscreen";
import type { AudioSettings } from "../audio/audioSettings";
import { loadMouseScheme, mouseButtonLabels, saveMouseScheme } from "../app/controlSettings";
import { isPlannedStructure } from "../game/construction";

/**
 * Battlefield HUD.
 *
 * A DOM command card plus a 2D overlay canvas for health bars, selection boxes
 * and rally lines. The HUD is presentation-only: every button dispatches a
 * command through the controller, which validates and forwards it.
 */

export interface HudCallbacks {
  onBuild: (kind: BuildingKind) => void;
  onProduce: (buildingId: number, kind: UnitKind) => void;
  onCancelProduction: (buildingId: number, index: number) => void;
  onUpgrade: (buildingId: number, targetLevel: number) => void;
  onCancelUpgrade: (buildingId: number) => void;
  onSurrender: () => void;
  onExit: () => void;
  onRestart: () => void;
  onTogglePause: () => void;
  /** Desktop fullscreen, also reachable from the pause menu. */
  onToggleFullscreen: () => void;
  /** The pause menu can flip the mouse scheme; the input layer re-reads it. */
  onControlSettingsChanged?: () => void;
  /** Live audio levels read from the shared preference store. */
  getAudioSettings: () => AudioSettings;
  setAudioSettings: (settings: AudioSettings) => void;
}

interface AlertEntry {
  id: number;
  text: string;
  tone: "info" | "warn" | "good";
  at: number;
}

/**
 * Last-resort line count for the selection body when it cannot be measured
 * (jsdom, a hidden panel, the first frame before layout).
 */
const FALLBACK_SELECTION_LINES = 4;

/**
 * A credit amount, as a commander should read it.
 *
 * Credits are whole: the simulation adds income continuously but a balance is
 * spent in whole units, so a fractional one is noise in the corner of the
 * screen. Rounded rather than floored so a balance that is one frame short of an
 * integer still reads as that integer rather than flickering a unit low.
 *
 * Income sits in parentheses beside the balance: `$1,200 (+14)`. It needs no
 * unit suffix — the `+` and the badge imply a rate, and `/s` was doing nothing
 * but taking up space. The parentheses keep it visibly secondary to the number
 * being spent.
 */
function creditsText(balance: number, income = 0): string {
  const rounded = Math.round(Number.isFinite(balance) ? balance : 0);
  const rate = Math.round(Number.isFinite(income) ? income : 0);
  // Drop the rate when it rounds to nothing: `+0` claims an income the commander
  // does not have, and a 0.4 drip is not worth the pixels.
  if (rate <= 0) return `$${formatNumber(rounded)}`;
  return `$${formatNumber(rounded)} (+${rate})`;
}

/**
 * Keep only the lines that fit, and say how many were left out.
 *
 * Lines are pushed priority-first, so the tail is what gets dropped; the last
 * kept row carries a `+N more` note instead of the text being cut through the
 * middle of a glyph by the panel edge.
 */
function fitLines(lines: string[], max: number): string[] {
  if (max <= 0) return [];
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  kept[max - 1] = `${lines[max - 1]} · +${lines.length - max} more`;
  return kept;
}

export class BattleHud {
  private readonly host: HTMLElement;
  private readonly scene: BattleScene;
  private readonly callbacks: HudCallbacks;
  private readonly root: HTMLElement;
  private readonly overlay: HTMLCanvasElement;
  private readonly overlayContext: CanvasRenderingContext2D;
  private readonly topbar: HTMLElement;
  private readonly creditsValue: HTMLElement;
  /** Mouse button roles; the in-battle settings panel can flip the scheme. */
  private scheme = loadMouseScheme();
  private mouse = mouseButtonLabels(this.scheme);
  private readonly alertList: HTMLElement;
  private readonly minimap: HTMLCanvasElement;
  private readonly minimapContext: CanvasRenderingContext2D;
  private readonly minimapTerrain: HTMLCanvasElement;
  /**
   * Scratch canvas for the minimap's fog layer.
   *
   * It used to be created inside `drawMinimap`, which runs every frame, so a
   * fresh `<canvas>` element plus its backing store was allocated ~60 times a
   * second and left for the collector. That periodic collection was the hitch
   * players felt as the sim briefly freezing.
   */
  private readonly minimapFog: HTMLCanvasElement;
  private readonly minimapFogContext: CanvasRenderingContext2D | null;
  /** Cached overlay size, refreshed on resize rather than read every frame. */
  private viewWidth = 0;
  private viewHeight = 0;
  private readonly selectionTeam: HTMLElement;
  private readonly selectionTeamName: HTMLElement;
  private readonly selectionTitle: HTMLElement;
  private readonly selectionHealth: HTMLElement;
  private readonly selectionHealthFill: HTMLElement;
  private readonly selectionHealthText: HTMLElement;
  private readonly selectionBody: HTMLElement;
  private readonly commandHead: HTMLElement;
  private readonly commandGrid: HTMLElement;
  private readonly commandFooter: HTMLElement;
  private readonly pauseOverlay: HTMLElement;
  /** True while the settings screen, rather than the pause list, is showing. */
  private pauseSettingsVisible = false;
  private readonly resultsOverlay: HTMLElement;
  private dragRect: { x0: number; y0: number; x1: number; y1: number } | null = null;
  private alerts: AlertEntry[] = [];
  private alertId = 1;
  private pauseOptions: { online: boolean } | null = null;
  private lastSignature = "";
  private lastDomUpdate = 0;
  private queueBars: { element: HTMLElement; buildingId: number; index: number }[] = [];
  /** Live upgrade bar in the command card, refreshed every frame. */
  private upgradeProgress: { element: HTMLElement; buildingId: number } | null = null;
  private placementKind: BuildingKind | null = null;
  private view: MatchView | null = null;
  private selection: Set<number> = new Set();
  private toastTimer: number | null = null;
  private readonly toast: HTMLElement;

  constructor(host: HTMLElement, scene: BattleScene, callbacks: HudCallbacks) {
    this.host = host;
    this.scene = scene;
    this.callbacks = callbacks;

    this.root = el("div", "battle-ui no-selection");
    host.appendChild(this.root);

    this.overlay = el("canvas", "hud-overlay");
    this.root.appendChild(this.overlay);
    const overlayContext = this.overlay.getContext("2d");
    if (!overlayContext) throw new Error("2D canvas unavailable");
    this.overlayContext = overlayContext;

    /* credits only */
    this.topbar = el("div", "battle-topbar");
    // Keyboard-free pause: the menu button sits to the left of the balance so
    // the battle is fully playable with a mouse alone.
    const menuButton = el("button", "battle-menu-button");
    menuButton.type = "button";
    menuButton.title = "Field pause menu";
    menuButton.setAttribute("aria-label", "Open the field pause menu");
    menuButton.innerHTML = `<span class="menu-glyph"><span></span><span></span><span></span></span>`;
    menuButton.addEventListener("click", () => this.callbacks.onTogglePause());
    const resources = el("div", "topbar-left");
    const credits = el("div", "resource-block credits-block");
    this.creditsValue = el("div", "resource-value", "$0");
    credits.append(this.creditsValue);
    resources.append(menuButton, credits);
    this.topbar.append(resources);

    this.alertList = el("div", "alert-list");
    const minimapWrap = el("div", "minimap-wrap");
    this.minimap = el("canvas", "minimap");
    this.minimap.width = 224;
    this.minimap.height = 176;
    const minimapContext = this.minimap.getContext("2d");
    if (!minimapContext) throw new Error("2D canvas unavailable");
    this.minimapContext = minimapContext;
    this.minimapTerrain = document.createElement("canvas");
    this.minimapFog = document.createElement("canvas");
    this.minimapFog.width = 56;
    this.minimapFog.height = 44;
    this.minimapFogContext = this.minimapFog.getContext("2d");
    // The minimap carries no caption: the battlefield name belongs to the
    // mission briefing and the pause menu, not on the tactical picture.
    minimapWrap.append(this.minimap);

    const commandPanel = el("div", "command-panel");
    const selectionPanel = el("div", "selection-panel");
    this.selectionTeam = el("div", "selection-team hidden");
    const teamDot = el("span", "selection-team-dot");
    this.selectionTeamName = el("span", "selection-team-name", "");
    this.selectionTeam.append(teamDot, this.selectionTeamName);
    this.selectionTitle = el("div", "selection-title", "NO SELECTION");
    this.selectionHealth = el("div", "selection-health hidden");
    this.selectionHealthFill = el("span", "selection-health-fill");
    this.selectionHealthText = el("span", "selection-health-text", "");
    this.selectionHealth.append(this.selectionHealthFill, this.selectionHealthText);
    this.selectionBody = el(
      "div",
      "selection-body",
      `Drag to select. ${this.mouse.order} to move, attack or set a rally point. ${this.mouse.select} empty ground to deselect. Click an enemy to inspect.`
    );
    selectionPanel.append(
      el("div", "panel-tag", "BATTALION"),
      this.selectionTeam,
      this.selectionTitle,
      this.selectionHealth,
      this.selectionBody
    );

    const commandCard = el("div", "command-card");
    this.commandHead = el("div", "panel-tag", "COMMAND");
    this.commandGrid = el("div", "command-grid");
    this.commandFooter = el("div", "command-footer", "");
    commandCard.append(this.commandHead, this.commandGrid, this.commandFooter);

    commandPanel.append(selectionPanel, commandCard);
    this.root.append(this.topbar, this.alertList, minimapWrap, commandPanel);

    this.toast = el("div", "toast");
    this.root.appendChild(this.toast);

    this.pauseOverlay = el("div", "overlay-screen hidden");
    this.resultsOverlay = el("div", "overlay-screen hidden");
    this.root.append(this.pauseOverlay, this.resultsOverlay);

    this.layout();
    window.addEventListener("resize", this.handleResize);
    window.addEventListener("keydown", this.onFullscreenKey);
    this.paintMinimapTerrain();
  }

  /**
   * Arrow property so the listener keeps this instance. Passing the prototype
   * method directly made the resize handler run with `this` bound to `window`,
   * crashing on `this.host.clientWidth`.
   */
  private readonly handleResize = (): void => {
    this.layout();
  };

  private layout(): void {
    const width = this.host.clientWidth;
    const height = this.host.clientHeight;
    this.viewWidth = width;
    this.viewHeight = height;
    const dpr = Math.min(window.devicePixelRatio, 2);
    this.overlay.width = Math.max(1, Math.floor(width * dpr));
    this.overlay.height = Math.max(1, Math.floor(height * dpr));
    this.overlay.style.width = `${width}px`;
    this.overlay.style.height = `${height}px`;
    this.overlayContext.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  destroy(): void {
    window.removeEventListener("resize", this.handleResize);
    window.removeEventListener("keydown", this.onFullscreenKey);
    this.root.remove();
  }

  private toggleFullscreen(): Promise<void> {
    return toggleFullscreen(this.host).then(() => undefined);
  }

  private onFullscreenKey = (event: KeyboardEvent): void => {
    if (event.key !== "Enter" || !event.altKey) return;
    event.preventDefault();
    void this.toggleFullscreen();
  };

  /* ---------------- updates ---------------- */

  update(view: MatchView, selection: Set<number>, options: { placementKind: BuildingKind | null; connection?: string; pingMs?: number }): void {
    this.view = view;
    this.selection = selection;
    this.placementKind = options.placementKind;
    this.updateQueueBars(view);
    const now = performance.now();
    if (now - this.lastDomUpdate < 100) {
      this.drawOverlay();
      this.drawMinimap();
      return;
    }
    this.lastDomUpdate = now;

    // The HUD accent follows the viewer's own commander colour, not the
    // alignment, so a player on the blue pad sees blue chrome.
    const viewerSlot = view.players.find((player) => player.id === view.viewerPlayerId)?.spawnSlot;
    const palette = paletteForCommander(viewerSlot, view.viewerTeam);
    this.root.style.setProperty("--team-color", `#${palette.primary.toString(16).padStart(6, "0")}`);
    this.root.style.setProperty("--team-glow", `#${palette.glow.toString(16).padStart(6, "0")}`);

    const me = view.players.find((player) => player.id === view.viewerPlayerId);
    // The balance alone leaves the commander guessing at the rate it climbs, so
    // the income is shown beside it.
    this.creditsValue.textContent = creditsText(me?.credits ?? 0, me?.income ?? 0);

    this.renderAlerts(now);
    this.renderSelection(view, selection);
    this.renderCommandCard(view, selection);
    this.drawOverlay();
    this.drawMinimap();
  }

  pushEvent(event: SimEvent, view: MatchView): void {
    const own = event.ownerId === view.viewerPlayerId;
    let text: string | null = null;
    let tone: AlertEntry["tone"] = "info";

    switch (event.type) {
      case "unit-ready":
        if (!own) return;
        text = `${UNIT_DEFINITIONS[event.kind as UnitKind]?.name ?? "Unit"} ready`;
        tone = "good";
        break;
      case "building-ready":
        if (!own) return;
        text = `${BUILDING_DEFINITIONS[event.kind as BuildingKind]?.name ?? "Structure"} online`;
        tone = "good";
        break;
      case "upgrade-ready":
        if (!own) return;
        text = "Upgrade complete";
        tone = "good";
        break;
      case "entity-destroyed": {
        const name = event.kind ? displayName(event.kind) : "Unit";
        const isOwn = event.ownerId === view.viewerPlayerId;
        text = isOwn ? `${name} lost` : `Enemy ${name} destroyed`;
        tone = isOwn ? "warn" : "good";
        break;
      }
      case "player-eliminated":
        text = event.message ?? "Commander eliminated";
        tone = "info";
        break;
      case "command-rejected":
        // Rejections for the opponent's orders (or a spectator's view of them)
        // are not the local commander's business — only surface our own.
        if (!own) return;
        text = event.message ?? "Order rejected";
        tone = "warn";
        break;
      case "match-ended":
        text = event.message ?? "Match ended";
        tone = "info";
        break;
      default:
        return;
    }
    if (!text) return;
    this.alerts.unshift({ id: this.alertId++, text, tone, at: performance.now() });
    this.alerts = this.alerts.slice(0, 5);
    this.renderAlerts(performance.now(), true);
  }

  private renderAlerts(now: number, force = false): void {
    const visible = this.alerts.filter((alert) => now - alert.at < 9000);
    if (visible.length !== this.alerts.length) this.alerts = visible;
    const signature = this.alerts.map((alert) => alert.id).join(",");
    if (!force && signature === this.alertList.dataset.signature) return;
    this.alertList.dataset.signature = signature;
    clear(this.alertList);
    for (const alert of this.alerts) {
      const item = el("div", `alert alert-${alert.tone}`, alert.text);
      this.alertList.appendChild(item);
    }
  }

  showToast(message: string): void {
    this.toast.textContent = message;
    this.toast.classList.add("visible");
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toast.classList.remove("visible"), 2200);
  }

  setDragRect(rect: { x0: number; y0: number; x1: number; y1: number } | null): void {
    this.dragRect = rect;
  }

  /* ---------------- selection and commands ---------------- */

  /**
   * How many complete lines the selection body has room for right now.
   *
   * The panel is content-sized inside a bar capped at `min(200px, 30vh)`, so on
   * a laptop window only a handful of detail lines fit — and a lone structure
   * can describe itself in ten. Measuring the space left under the health bar is
   * what keeps the text whole: the alternative, letting the panel clip, sliced
   * the last line in half.
   */
  private selectionLineBudget(): number {
    const panel = this.selectionBody.parentElement;
    if (!panel) return FALLBACK_SELECTION_LINES;
    const style = window.getComputedStyle(this.selectionBody);
    const fontSize = Number.parseFloat(style.fontSize);
    const lineHeight = Number.parseFloat(style.lineHeight);
    const rowHeight = Number.isFinite(lineHeight) ? lineHeight : Number.isFinite(fontSize) ? fontSize * 1.6 : 19;
    if (!(rowHeight > 0)) return FALLBACK_SELECTION_LINES;
    const body = this.selectionBody.getBoundingClientRect();
    const panelStyle = window.getComputedStyle(panel);
    const bottomPadding = Number.parseFloat(panelStyle.paddingBottom) || 0;
    // The panel is content-sized, but it lives in a bar that is capped at
    // `min(200px, 30vh)`. When its content outgrows the bar the panel hangs past
    // the cap, so clamp to the bar (and to the viewport) rather than trusting
    // the panel's own box.
    const bar = panel.parentElement;
    const visibleBottom = Math.min(
      panel.getBoundingClientRect().bottom,
      bar ? bar.getBoundingClientRect().bottom : Number.POSITIVE_INFINITY,
      window.innerHeight || Number.POSITIVE_INFINITY
    );
    const available = visibleBottom - bottomPadding - body.top;
    // Unmeasurable (or a panel too short to show one line): fall back rather
    // than blanking the panel.
    if (!(available >= rowHeight)) return Math.max(1, FALLBACK_SELECTION_LINES);
    return Math.max(1, Math.floor(available / rowHeight));
  }

  private renderSelection(view: MatchView, selection: Set<number>): void {
    const selected = [...selection]
      .map((id) => entityForSelection(view, id))
      .filter((entity): entity is EntityState => Boolean(entity));

    this.root.classList.toggle("no-selection", selected.length === 0 && !this.placementKind);

    if (selected.length === 0) {
      this.selectionTeam.classList.add("hidden");
      this.selectionHealth.classList.add("hidden");
      this.selectionTitle.style.color = "";
      this.selectionTitle.textContent = "NO SELECTION";
      this.selectionBody.textContent = `Drag to select units. ${this.mouse.order} to move, attack or set a rally point. ${this.mouse.select} empty ground to deselect.`;
      this.selectionBody.scrollTop = 0;
      return;
    }

    const totalHp = selected.reduce((sum, entity) => sum + entity.hp, 0);
    const totalMaxHp = selected.reduce((sum, entity) => sum + entity.maxHp, 0);
    const hpRatio = totalMaxHp > 0 ? Math.max(0, Math.min(1, totalHp / totalMaxHp)) : 0;
    this.selectionHealth.classList.remove("hidden");
    this.selectionHealth.style.setProperty("--health", `${(hpRatio * 100).toFixed(2)}%`);
    this.selectionHealth.style.setProperty(
      "--health-color",
      hpRatio > 0.6 ? "linear-gradient(90deg, #65cf7d, #9fe38c)" : hpRatio > 0.3 ? "linear-gradient(90deg, #d3a93d, #e8c35a)" : "linear-gradient(90deg, #b83c32, #e25548)"
    );
    this.selectionHealthText.textContent = `${Math.ceil(totalHp)} / ${Math.ceil(totalMaxHp)} HP`;

    const first = selected[0];
    const foreign = first.team !== view.viewerTeam;
    const faction = factionLabel(first.team);
    const ownerSlot = view.players.find((player) => player.id === first.ownerId)?.spawnSlot;
    const palette = paletteForCommander(ownerSlot ?? view.viewerTeam, first.team);
    this.selectionTeam.classList.remove("hidden");
    this.selectionTeam.style.setProperty("--selection-color", `#${palette.primary.toString(16).padStart(6, "0")}`);
    this.selectionTeamName.textContent = `${faction} · ${foreign ? "ENEMY" : "ALLIED"}`;
    this.selectionTitle.style.color = `#${palette.glow.toString(16).padStart(6, "0")}`;

    if (selected.length === 1) {
      const entity = first;
      const owner = view.players.find((player) => player.id === entity.ownerId);
      this.selectionTitle.textContent = `${foreign ? "ENEMY " : ""}${entityName(entity).toUpperCase()}`;
      const planned = isPlannedStructure(entity);
      if (planned) this.selectionTitle.style.color = "#7cc4e8";
      // Ordered by how much a commander needs it at a glance: state first, then
      // what the model can do, then bookkeeping. `fitLines` truncates the tail.
      const lines: string[] = [];
      if (!planned) lines.push(`${Math.ceil(entity.hp)} / ${Math.ceil(entity.maxHp)} HP`);
      lines.push(`Owner: ${owner?.name ?? "Unknown commander"}`);
      if (entity.category === "unit") {
        const def = unitDefinition(entity.kind);
        lines.push(`${entity.kills} kills · ${def.role === "builder" ? "Engineer" : def.role === "air" ? "Aircraft" : "Combat"}`);
        lines.push(`Armour: ${def.armor}`);
        if (entity.order.mode !== "idle") {
          const target = entity.order.targetId !== null ? view.entities.get(entity.order.targetId) : undefined;
          const targetText = target ? ` → ${entityName(target)}` : "";
          lines.push(`Order: ${entity.order.mode.replace("-", " ")}${targetText}`);
        }
        if (entity.jobQueue.length > 0) {
          const queued = entity.jobQueue
            .map((job) => {
              const target = entityForSelection(view, job.targetId);
              return target ? entityName(target) : "lost target";
            })
            .join(" → ");
          lines.push(`Jobs queued: ${queued}`);
        }
      } else {
        const level = buildingLevel(entity.kind, entity.level);
        lines.push(
          planned
            ? "Planned · awaiting an engineer"
            : entity.built
              ? `Operational · ${level.name ?? `Tier ${entity.level}`}`
              : `Constructing ${Math.round(entity.buildProgress * 100)}%`
        );
        lines.push(`Armour: ${buildingDefinition(entity.kind).armor}`);
        if (level.income) lines.push(`Income +${level.income}`);
        if (level.weapon) {
          lines.push(
            `Range ${level.weapon.range} · ${level.weapon.damage} dmg${level.weapon.splashRadius ? ` · splash ${level.weapon.splashRadius}` : ""}`
          );
        }
        if (level.interceptRadius) {
          lines.push(`Intercepts missiles & shells within ${level.interceptRadius}`);
          if (entity.kills > 0) lines.push(`Interceptions: ${entity.kills}`);
        }
        if (level.repairAura) lines.push(`Repairs allies within ${level.repairAura.radius}`);
        if (entity.upgrade) {
          lines.push(
            `Upgrading ${upgradeLabel(entity)} ${Math.round((1 - entity.upgrade.remaining / entity.upgrade.total) * 100)}%`
          );
        }
        if (entity.queue.length > 0) lines.push(`Production queue: ${entity.queue.length}`);
      }
      this.selectionBody.textContent = fitLines(lines, this.selectionLineBudget()).join("\n");
      this.selectionBody.scrollTop = 0;
      return;
    }

    const units = selected.filter((entity): entity is UnitState => entity.category === "unit");
    const hp = selected.reduce((sum, entity) => sum + entity.hp, 0);
    const maxHp = selected.reduce((sum, entity) => sum + entity.maxHp, 0);
    this.selectionTitle.textContent = `${selected.length} SELECTED`;
    const composition = new Map<string, number>();
    for (const entity of selected) {
      const name = entityName(entity);
      composition.set(name, (composition.get(name) ?? 0) + 1);
    }
    const summary = [...composition.entries()].slice(0, 4).map(([name, count]) => `${count}× ${name}`).join("  ·  ");
    this.selectionBody.textContent = `${summary}\n${Math.round(hp)} / ${Math.round(maxHp)} HP${units.length ? ` · ${units.length} mobile` : ""}`;
    this.selectionBody.scrollTop = 0;
  }

  private renderCommandCard(view: MatchView, selection: Set<number>): void {
    const selected = [...selection]
      .map((id) => view.entities.get(id))
      .filter((entity): entity is EntityState => Boolean(entity) && entity!.team === view.viewerTeam);
    const builders = selected.filter(
      (entity): entity is UnitState => entity.category === "unit" && Boolean(unitDefinition(entity.kind).builder)
    );
    const factory = selected.find(
      (entity): entity is BuildingState =>
        entity.category === "building" && Boolean(buildingLevel(entity.kind, entity.level).produces?.length)
    );
    // A lone structure owns the card (turrets and other defences get their
    // upgrade tree here); multi-selections fall back to the first factory so
    // production stays reachable exactly as before.
    const structure = selected.length === 1 && selected[0].category === "building" ? selected[0] : null;
    const building: BuildingState | null = structure ?? factory ?? null;
    const me = view.players.find((player) => player.id === view.viewerPlayerId);
    const credits = me?.credits ?? 0;

    const signature = [
      selection.size,
      [...selection].sort((a, b) => a - b).join("-"),
      this.placementKind
        ? `p:${this.placementKind}:${credits >= buildingDefinition(this.placementKind).cost}`
        : "-",
      building
        ? `${building.id}:${building.level}:${building.queue.map((item) => item.kind).join(",")}:${building.upgrade ? `u${building.upgrade.targetLevel}` : "-"}`
        : "-",
      Math.floor(credits / 100)
    ].join("|");

    if (signature === this.lastSignature) return;
    this.lastSignature = signature;

    clear(this.commandGrid);
    this.queueBars = [];
    this.upgradeProgress = null;
    this.commandHead.textContent = this.placementKind
      ? "PLACEMENT"
      : builders.length > 0
        ? "ENGINEERS"
        : building && buildingLevel(building.kind, building.level).produces?.length
          ? "PRODUCTION"
          : building
            ? "STRUCTURE"
            : "COMMAND";
    this.commandFooter.textContent = "";

    if (this.placementKind) {
      const def = buildingDefinition(this.placementKind);
      const affordable = credits >= def.cost;
      const hint = el("div", `placement-hint${affordable ? "" : " placement-blocked"}`);
      hint.append(
        el("div", "placement-title", `PLACING ${def.name.toUpperCase()}`),
        el(
          "div",
          "placement-copy",
          affordable
            ? `$${formatNumber(def.cost)} · Left-click to deploy · Right-click or Esc to cancel`
            : `Not enough credits — ${def.name} costs $${formatNumber(def.cost)}, you have $${formatNumber(credits)}. The ghost stays red until you can afford it.`
        )
      );
      this.commandGrid.appendChild(hint);
      return;
    }

    const inspected = [...selection]
      .map((id) => entityForSelection(view, id))
      .find((entity): entity is EntityState => Boolean(entity) && entity!.team !== view.viewerTeam);
    if (inspected && selected.length === 0) {
      const owner = view.players.find((player) => player.id === inspected.ownerId);
      this.commandHead.textContent = "INSPECTION";
      const card = el("div", "inspection-card");
      card.append(
        el("div", "inspection-title", entityName(inspected).toUpperCase()),
        el(
          "div",
          "inspection-copy",
          `${owner?.name ?? "Unknown commander"} · ${factionLabel(inspected.team)}`
        ),
        el("div", "inspection-copy", "Observation only — this asset cannot be commanded.")
      );
      this.commandGrid.appendChild(card);
      this.commandFooter.textContent = `Select your own units to issue orders. ${this.mouse.order} an enemy to attack it.`;
      return;
    }

    if (builders.length > 0) {
      for (const kind of BUILDABLE_BUILDINGS) {
        const def = buildingDefinition(kind);
        const affordable = credits >= def.cost;
        const node = el("button", `cmd-btn${affordable ? "" : " disabled"}`);
        node.type = "button";
        node.dataset.action = "build";
        node.dataset.kind = kind;
        node.append(
          buildingCommandIcon(kind, view.viewerTeam),
          el("span", "cmd-name", def.name),
          el("span", "cmd-cost", `$${formatNumber(def.cost)}`)
        );
        node.title = `${def.name} — ${def.description}`;
        node.addEventListener("click", () => {
          if (!affordable) {
            this.showToast("Not enough credits.");
            return;
          }
          this.callbacks.onBuild(kind);
        });
        this.commandGrid.appendChild(node);
      }
      this.commandFooter.textContent = "Shift-place or Shift-click a site/ally to queue work";
      return;
    }

    if (building) {
      const level = buildingLevel(building.kind, building.level);

      // Production: factories and the command centre.
      if (level.produces?.length) {
        for (const kind of level.produces) {
          const def = unitDefinition(kind);
          const affordable = credits >= def.cost && building.built && !building.upgrade;
          const node = el("button", `cmd-btn${affordable ? "" : " disabled"}`);
          node.type = "button";
          node.append(
            unitCommandIcon(kind, building.team),
            el("span", "cmd-name", def.name),
            el("span", "cmd-cost", `$${formatNumber(def.cost)}`)
          );
          node.title = `${def.name} — ${def.description}`;
          node.addEventListener("click", () => {
            if (!building.built) {
              this.showToast("Structure is still under construction.");
              return;
            }
            if (!affordable) {
              this.showToast("Not enough credits.");
              return;
            }
            this.callbacks.onProduce(building.id, kind);
          });
          this.commandGrid.appendChild(node);
        }

        if (building.queue.length > 0) {
          const queue = el("div", "queue-strip");
          building.queue.forEach((item, index) => {
            const fraction = item.total > 0 ? 1 - item.remaining / item.total : 0;
            const entry = el("button", "queue-item");
            entry.type = "button";
            entry.title = `Cancel ${unitDefinition(item.kind).name} (refund)`;
            entry.dataset.action = "cancel";
            entry.dataset.building = String(building.id);
            entry.dataset.index = String(index);
            entry.append(commandIcon(item.kind, "unit", "queue-icon"), el("span", "queue-bar"));
            const bar = entry.querySelector(".queue-bar") as HTMLElement;
            bar.style.setProperty("--progress", `${(fraction * 100).toFixed(2)}%`);
            if (index === 0) entry.classList.add("active");
            this.queueBars.push({ element: bar, buildingId: building.id, index });
            entry.addEventListener("click", () => this.callbacks.onCancelProduction(building.id, index));
            queue.appendChild(entry);
          });
          this.commandGrid.appendChild(queue);
        }
      }

      // Upgrades: every path open from the installed tier — the turret's
      // Gun 2 → Gun 3 line plus the Artillery and Fire branches.
      if (building.upgrade) {
        const fraction = 1 - building.upgrade.remaining / building.upgrade.total;
        const track = el("div", "upgrade-track");
        const fill = el("div", "upgrade-fill");
        fill.style.setProperty("--progress", `${(fraction * 100).toFixed(2)}%`);
        track.appendChild(fill);
        this.commandGrid.appendChild(track);
        this.upgradeProgress = { element: fill, buildingId: building.id };

        const cancel = el("button", "cmd-btn wide");
        cancel.type = "button";
        cancel.dataset.action = "cancel-upgrade";
        cancel.append(
          commandIcon("stop", "action"),
          el("span", "cmd-name", `Cancel ${upgradeLabel(building)}`),
          el("span", "cmd-cost", `+$${formatNumber(building.upgrade.cost)} refund`)
        );
        cancel.title = "Stop this upgrade and refund the full cost.";
        cancel.addEventListener("click", () => this.callbacks.onCancelUpgrade(building.id));
        this.commandGrid.appendChild(cancel);
        this.commandFooter.textContent = `Upgrading ${upgradeLabel(building)} — ${Math.round(fraction * 100)}% · cancel refunds $${formatNumber(building.upgrade.cost)}`;
      } else {
        const options = availableUpgrades(building.kind, building.level);
        for (const option of options) {
          const cost = option.entry.upgradeCost ?? 0;
          const affordable = credits >= cost;
          const node = el("button", `cmd-btn wide${affordable ? "" : " disabled"}`);
          node.type = "button";
          node.dataset.action = "upgrade";
          node.dataset.level = String(option.level);
          node.append(
            commandIcon("upgrade", "action"),
            el("span", "cmd-name", `Upgrade: ${option.entry.name ?? `Tier ${option.level}`}`),
            el("span", "cmd-cost", `$${formatNumber(cost)} · ${option.entry.upgradeTime}s`)
          );
          node.title = `${option.entry.name ?? `Tier ${option.level}`} upgrade — takes ${option.entry.upgradeTime}s.`;
          node.addEventListener("click", () => {
            if (!affordable) {
              this.showToast("Not enough credits.");
              return;
            }
            this.callbacks.onUpgrade(building.id, option.level);
          });
          this.commandGrid.appendChild(node);
        }
        if (!building.built) {
          this.commandFooter.textContent = "Structure is still under construction.";
        } else if (level.produces?.length) {
          this.commandFooter.textContent = `${this.mouse.order} the battlefield to set the destination for new units. Click a queued unit to refund it.`;
        } else if (options.length > 0) {
          this.commandFooter.textContent = "Upgrades take time — the progress bar is visible to enemies.";
        } else {
          this.commandFooter.textContent = "No upgrades available for this structure.";
        }
      }
      return;
    }

    const hint = el(
      "div",
      "placement-copy",
      `${this.mouse.order} to move, attack or set a rally · ${this.mouse.select} empty ground to deselect · Esc pauses · Double-click selects a type · A + click attack-moves`
    );
    this.commandGrid.appendChild(hint);
    if (selected.length === 0) {
      this.commandFooter.textContent = "Select units or a structure.";
    }
  }

  private updateQueueBars(view: MatchView): void {
    for (const entry of this.queueBars) {
      const building = view.entities.get(entry.buildingId);
      if (!building || building.category !== "building") continue;
      const item = building.queue[entry.index];
      if (!item) continue;
      const fraction = Math.max(0, Math.min(1, 1 - item.remaining / Math.max(0.001, item.total)));
      entry.element.style.setProperty("--progress", `${(fraction * 100).toFixed(2)}%`);
    }
    if (!this.upgradeProgress) return;
    const building = view.entities.get(this.upgradeProgress.buildingId);
    if (!building || building.category !== "building" || !building.upgrade) return;
    const fraction = Math.max(0, Math.min(1, 1 - building.upgrade.remaining / Math.max(0.001, building.upgrade.total)));
    this.upgradeProgress.element.style.setProperty("--progress", `${(fraction * 100).toFixed(2)}%`);
    this.commandFooter.textContent = `Upgrading ${upgradeLabel(building)} — ${Math.round(fraction * 100)}% · cancel refunds $${formatNumber(building.upgrade.cost)}`;
  }

  /* ---------------- overlay drawing ---------------- */

  private drawOverlay(): void {
    const view = this.view;
    if (!view) return;
    const context = this.overlayContext;
    // Read from the cached size, not `getBoundingClientRect()` plus two
    // `clientWidth/clientHeight` reads. Those force a synchronous layout flush,
    // and doing it every frame stalled the main thread whenever the DOM happened
    // to be dirty — the "freezes for a moment" players see. `layout()` refreshes
    // these on resize, which is the only time they change.
    const width = this.viewWidth || this.host.clientWidth;
    const height = this.viewHeight || this.host.clientHeight;
    context.clearRect(0, 0, width, height);

    if (this.dragRect) {
      const x = Math.min(this.dragRect.x0, this.dragRect.x1);
      const y = Math.min(this.dragRect.y0, this.dragRect.y1);
      const w = Math.abs(this.dragRect.x1 - this.dragRect.x0);
      const h = Math.abs(this.dragRect.y1 - this.dragRect.y0);
      context.fillStyle = "rgba(255, 138, 84, 0.12)";
      context.strokeStyle = "rgba(255, 168, 110, 0.9)";
      context.lineWidth = 1.5;
      context.fillRect(x, y, w, h);
      context.strokeRect(x, y, w, h);
    }

    const entities = renderableEntities(view);
    for (const entity of entities) {
      const tile = view.map.tileSize;
      if (
        entity.team !== view.viewerTeam &&
        !(view.visible[Math.floor(entity.y / tile) * view.map.width + Math.floor(entity.x / tile)] === 2)
      ) {
        continue;
      }
      // Blueprints have no health bar: they are not real targets yet.
      if (isPlannedStructure(entity)) continue;
      const selected = this.selection.has(entity.id);
      if (!selected && entity.hp >= entity.maxHp) continue;
      const air = entity.category === "unit" && unitDefinition(entity.kind).domain === "air";
      const screen = this.scene.worldToScreen(
        entity.x,
        entity.y,
        air ? AIR_VISUAL_HEIGHT + 34 : entity.category === "building" ? 88 : 40
      );
      const barWidth = entity.category === "building" ? 66 : 46;
      const barHeight = selected ? 7 : 5;
      const ratio = Math.max(0, Math.min(1, entity.hp / entity.maxHp));
      const x = screen.x - barWidth / 2;
      const y = screen.y;
      if (screen.x < -90 || screen.y < -50 || screen.x > width + 90 || screen.y > height + 50) continue;
      context.fillStyle = "rgba(5, 7, 8, 0.9)";
      context.fillRect(x - 2, y - 2, barWidth + 4, barHeight + 4);
      context.fillStyle = ratio > 0.6 ? "#7ee08a" : ratio > 0.3 ? "#e8c35a" : "#e25548";
      context.fillRect(x, y, barWidth * ratio, barHeight);
      context.strokeStyle = selected ? "rgba(255, 226, 176, 0.95)" : "rgba(255, 255, 255, 0.24)";
      context.lineWidth = selected ? 1.5 : 1;
      context.strokeRect(x - 2, y - 2, barWidth + 4, barHeight + 4);
      if (selected) {
        context.font = "600 10px 'Inter Variable', 'Segoe UI', sans-serif";
        context.textAlign = "center";
        context.fillStyle = "rgba(255, 245, 228, 0.94)";
        context.fillText(`${Math.ceil(entity.hp)}`, screen.x, y - 6);
      }
    }

    // Upgrade progress on live structures. Anyone with vision of an enemy
    // base sees this bar too: scouting an upgrade in progress is intel.
    const tile = view.map.tileSize;
    for (const entity of entities) {
      if (entity.category !== "building" || !entity.upgrade) continue;
      // Last-known ghosts are stale memories; only live structures report.
      if (!view.entities.has(entity.id)) continue;
      if (
        entity.team !== view.viewerTeam &&
        view.visible[Math.floor(entity.y / tile) * view.map.width + Math.floor(entity.x / tile)] !== 2
      ) {
        continue;
      }
      const selected = this.selection.has(entity.id);
      const screen = this.scene.worldToScreen(entity.x, entity.y, 88);
      if (screen.x < -90 || screen.y < -50 || screen.x > width + 90 || screen.y > height + 50) continue;
      const barWidth = 66;
      const barHeight = 4;
      const fraction = Math.max(
        0,
        Math.min(1, 1 - entity.upgrade.remaining / Math.max(0.001, entity.upgrade.total))
      );
      const y = screen.y - (selected ? 26 : 14);
      const x = screen.x - barWidth / 2;
      context.fillStyle = "rgba(5, 7, 8, 0.9)";
      context.fillRect(x - 2, y - 2, barWidth + 4, barHeight + 4);
      context.fillStyle = "#e8a33d";
      context.fillRect(x, y, barWidth * fraction, barHeight);
      context.strokeStyle = "rgba(255, 226, 176, 0.85)";
      context.lineWidth = 1;
      context.strokeRect(x - 2, y - 2, barWidth + 4, barHeight + 4);
      context.font = "600 9px 'Inter Variable', 'Segoe UI', sans-serif";
      context.textAlign = "center";
      context.fillStyle = "rgba(255, 236, 200, 0.95)";
      context.fillText(`${Math.round(fraction * 100)}%`, screen.x, y - 5);
    }

    // Rally lines for selected production structures.
    for (const id of this.selection) {
      const entity = view.entities.get(id);
      if (!entity || entity.category !== "building") continue;
      if (!buildingLevel(entity.kind, entity.level).produces?.length) continue;
      if (!entity.rally) continue;
      const from = this.scene.worldToScreen(entity.x, entity.y, 30);
      const to = this.scene.worldToScreen(entity.rally.x, entity.rally.y, 2);
      context.strokeStyle = "rgba(255, 196, 120, 0.55)";
      context.setLineDash([6, 6]);
      context.lineWidth = 1.4;
      context.beginPath();
      context.moveTo(from.x, from.y);
      context.lineTo(to.x, to.y);
      context.stroke();
      context.setLineDash([]);
      context.fillStyle = "rgba(255, 196, 120, 0.85)";
      context.beginPath();
      context.arc(to.x, to.y, 4, 0, Math.PI * 2);
      context.fill();
    }
  }

  private paintMinimapTerrain(): void {
    const view = this.view;
    void view;
    const terrain = this.minimapTerrain;
    const canvasWidth = 224;
    const canvasHeight = 176;
    terrain.width = canvasWidth;
    terrain.height = canvasHeight;
    const context = terrain.getContext("2d");
    if (!context || !this.scene) return;
    context.fillStyle = "#17140f";
    context.fillRect(0, 0, canvasWidth, canvasHeight);
  }

  paintTerrain(map: MatchView["map"]): void {
    const terrain = this.minimapTerrain;
    const context = terrain.getContext("2d");
    if (!context) return;
    const cellW = terrain.width / map.width;
    const cellH = terrain.height / map.height;
    context.fillStyle = "#131a10";
    context.fillRect(0, 0, terrain.width, terrain.height);
    for (let y = 0; y < map.height; y += 1) {
      for (let x = 0; x < map.width; x += 1) {
        const tile = map.terrain[y * map.width + x];
        context.fillStyle =
          tile === TERRAIN_ROCK
            ? "#3b4039"
            : tile === TERRAIN_POOL
              ? "#4a6a35"
              : tile === TERRAIN_WATER
                ? "#2b5f70"
                : tile === TERRAIN_LAVA
                  ? "#c9481f"
                  : "#4a6a35";
        context.fillRect(x * cellW, y * cellH, Math.ceil(cellW), Math.ceil(cellH));
        if (tile === TERRAIN_POOL) {
          const centerX = (x + 0.5) * cellW;
          const centerY = (y + 0.5) * cellH;
          const radius = Math.min(cellW, cellH) * 0.46;
          context.fillStyle = "#c99a3d";
          context.beginPath();
          for (let corner = 0; corner < 6; corner += 1) {
            const angle = (corner / 6) * Math.PI * 2;
            const px = centerX + Math.cos(angle) * radius;
            const py = centerY + Math.sin(angle) * radius;
            if (corner === 0) context.moveTo(px, py);
            else context.lineTo(px, py);
          }
          context.closePath();
          context.fill();
        }
      }
    }
  }

  private drawMinimap(): void {
    const view = this.view;
    if (!view) return;
    const context = this.minimapContext;
    const width = this.minimap.width;
    const height = this.minimap.height;
    context.imageSmoothingEnabled = false;
    context.clearRect(0, 0, width, height);
    context.drawImage(this.minimapTerrain, 0, 0, width, height);

    const cellW = width / view.map.width;
    const cellH = height / view.map.height;

    // Fog overlay from the client's explored/visible grids, drawn into the
    // scratch canvas allocated in the constructor. Only the pixel data changes.
    const fog = this.minimapFog;
    if (fog.width !== view.map.width || fog.height !== view.map.height) {
      fog.width = view.map.width;
      fog.height = view.map.height;
    }
    const fogContext = this.minimapFogContext;
    if (fogContext) {
      const image = fogContext.createImageData(view.map.width, view.map.height);
      for (let index = 0; index < view.visible.length; index += 1) {
        const offset = index * 4;
        const visible = view.visible[index] === 2;
        const explored = view.explored[index] === 1;
        image.data[offset] = 6;
        image.data[offset + 1] = 8;
        image.data[offset + 2] = 10;
        image.data[offset + 3] = visible ? 0 : explored ? 120 : 220;
      }
      fogContext.putImageData(image, 0, 0);
      context.drawImage(fog, 0, 0, width, height);
    }

    const renderables = renderableEntities(view);
    // Slot lookup is a scan of a four-entry list; doing it per entity meant two
    // array rebuilds per entity per frame for no reason.
    const slotById = new Map<number, number>();
    for (const player of view.players) slotById.set(player.id, player.spawnSlot);
    for (const entity of renderables) {
      const visible =
        entity.team === view.viewerTeam ||
        view.visible[Math.min(view.map.height - 1, Math.max(0, Math.floor(entity.y / 64))) * view.map.width +
          Math.min(view.map.width - 1, Math.max(0, Math.floor(entity.x / 64)))] === 2;
      if (!visible) continue;
      const x = (entity.x / (view.map.width * view.map.tileSize)) * width;
      const y = (entity.y / (view.map.height * view.map.tileSize)) * height;
      // Minimap dots use the commander's colour, so four-way matches stay
      // readable instead of collapsing into two hues.
      const entitySlot = slotById.get(entity.ownerId);
      const palette = paletteForCommander(entitySlot ?? entity.team, entity.team);
      context.fillStyle = `#${palette.glow.toString(16).padStart(6, "0")}`;
      if (entity.category === "building") {
        const size = Math.max(3, entity.radius / 22);
        context.fillRect(x - size, y - size, size * 2, size * 2);
      } else {
        context.fillRect(x - 1.5, y - 1.5, 3, 3);
      }
    }

    // Camera footprint
    const corners = [
      this.scene.screenToWorld(0, 0),
      this.scene.screenToWorld(window.innerWidth, 0),
      this.scene.screenToWorld(window.innerWidth, window.innerHeight),
      this.scene.screenToWorld(0, window.innerHeight)
    ];
    if (corners.every((corner) => corner !== null)) {
      context.strokeStyle = "rgba(255, 226, 176, 0.75)";
      context.lineWidth = 1;
      context.beginPath();
      corners.forEach((corner, index) => {
        const x = (corner!.x / (view.map.width * view.map.tileSize)) * width;
        const y = (corner!.y / (view.map.height * view.map.tileSize)) * height;
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      context.closePath();
      context.stroke();
    }

    void cellW;
    void cellH;
  }

  minimapWorldPoint(clientX: number, clientY: number, view: MatchView): { x: number; y: number } {
    const rect = this.minimap.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * view.map.width * view.map.tileSize;
    const y = ((clientY - rect.top) / rect.height) * view.map.height * view.map.tileSize;
    return { x, y };
  }

  get minimapElement(): HTMLCanvasElement {
    return this.minimap;
  }

  /* ---------------- overlays ---------------- */

  /**
   * Field pause menu. Escape during a match opens this; it is also where the
   * commander reaches settings without leaving the battle. The panel rebuilds
   * itself when settings change so toggles and sliders stay truthful.
   */
  goToPauseMenu(): void {
    const options = this.pauseOptions;
    if (!options) return;
    this.pauseSettingsVisible = false;
    this.pauseOverlay.classList.remove("hidden");
    clear(this.pauseOverlay);
    const panel = el("div", "modal-panel pause-panel");
    panel.append(
      el("div", "modal-tag", "FIELD PAUSE"),
      el("h2", "modal-title", options.online ? "MATCH PAUSED" : "BATTLE PAUSED"),
      // One line of state. The old panel stacked four paragraphs of explanation
      // above the buttons, which pushed the actions down the screen for no gain.
      el(
        "p",
        "modal-copy modal-copy-quiet",
        options.online ? "Online matches keep running." : "Esc or click outside to resume."
      )
    );

    // A plain vertical list: one full-width button per action, in the order a
    // commander actually reaches for them. Settings still live on their own
    // screen, because a pause menu is a list of things to do, not a slider wall.
    const actions = el("div", "pause-actions");
    const resume = el("button", "primary-button", options.online ? "RETURN TO BATTLE" : "RESUME");
    resume.type = "button";
    resume.addEventListener("click", () => {
      // The controller owns pause state and hides the overlay.
      this.callbacks.onTogglePause();
    });
    actions.appendChild(resume);

    const settingsButton = el("button", "ghost-button", "SETTINGS");
    settingsButton.type = "button";
    settingsButton.dataset.action = "pause-settings";
    settingsButton.addEventListener("click", () => this.showPauseSettings(options));
    actions.appendChild(settingsButton);

    if (!options.online) {
      const restart = el("button", "ghost-button", "RESTART SKIRMISH");
      restart.type = "button";
      restart.addEventListener("click", () => this.callbacks.onRestart());
      actions.appendChild(restart);
    }

    const exit = el("button", "ghost-button", "ABANDON MISSION");
    exit.type = "button";
    exit.addEventListener("click", () => this.callbacks.onExit());
    actions.appendChild(exit);

    // Surrender is last and separated: it ends the match, so it should not sit
    // a stray click away from the button used to get back into it.
    const surrender = el("button", "danger-button", "SURRENDER");
    surrender.type = "button";
    surrender.addEventListener("click", () => this.callbacks.onSurrender());
    actions.appendChild(surrender);

    panel.appendChild(actions);
    this.pauseOverlay.appendChild(panel);
    // Clicking the dimmed field outside the panel resumes, the way every other
    // game's pause screen does. Only a click that lands on the backdrop itself
    // counts, so dragging a slider never dismisses the menu.
    this.pauseOverlay.onclick = (event) => {
      if (event.target !== this.pauseOverlay) return;
      event.stopPropagation();
      this.callbacks.onTogglePause();
    };
  }

  /**
   * The settings screen, reached from the pause menu. It replaces the pause
   * panel in place so Escape still resumes the match from either one.
   */
  showPauseSettings(options: { online: boolean }): void {
    this.pauseOptions = options;
    this.pauseSettingsVisible = true;
    this.pauseOverlay.classList.remove("hidden");
    clear(this.pauseOverlay);
    const panel = el("div", "modal-panel pause-panel");
    panel.append(
      el("div", "modal-tag", "SETTINGS"),
      el("h2", "modal-title", "FIELD CONFIGURATION"),
      el("p", "modal-copy modal-copy-quiet", "Changes apply immediately and are stored on this device.")
    );
    panel.appendChild(this.pauseSettings());
    const actions = el("div", "modal-actions modal-actions-stacked");
    const back = el("button", "primary-button", "BACK");
    back.type = "button";
    back.dataset.action = "pause-back";
    back.addEventListener("click", () => this.goToPauseMenu());
    actions.appendChild(back);
    panel.appendChild(actions);
    this.pauseOverlay.appendChild(panel);
    this.pauseOverlay.onclick = (event) => {
      if (event.target !== this.pauseOverlay) return;
      event.stopPropagation();
      // From the settings screen the backdrop closes the whole menu; it does
      // not matter which, and resuming is the friendlier outcome.
      this.callbacks.onTogglePause();
    };
  }

  /** Kept for the controller's existing call sites. */
  showPause(options: { online: boolean }): void {
    this.pauseOptions = options;
    this.goToPauseMenu();
  }

  /** The same settings exist in the main menu; this is the in-battle copy. */
  private pauseSettings(): HTMLElement {
    const section = el("section", "pause-settings");
    const audio = this.callbacks.getAudioSettings();
    section.append(
      this.sliderRow("SFX", audio.sfxVolume, audio.sfxMuted, (muted) => this.callbacks.setAudioSettings({ ...this.callbacks.getAudioSettings(), sfxMuted: muted }), (volume) =>
        this.callbacks.setAudioSettings({ ...this.callbacks.getAudioSettings(), sfxVolume: volume })
      ),
      this.sliderRow("MUSIC", audio.musicVolume, audio.musicMuted, (muted) => this.callbacks.setAudioSettings({ ...this.callbacks.getAudioSettings(), musicMuted: muted }), (volume) =>
        this.callbacks.setAudioSettings({ ...this.callbacks.getAudioSettings(), musicVolume: volume })
      ),
      this.toggleRow("Edge scroll", edgeScrollEnabled(), (value) => {
        setEdgeScroll(value);
        this.callbacks.onControlSettingsChanged?.();
      }),
      this.toggleRow("Left-click orders", this.scheme === "left-orders", (value) => {
        this.scheme = value ? "left-orders" : "right-orders";
        saveMouseScheme(this.scheme);
        this.mouse = mouseButtonLabels(this.scheme);
        this.callbacks.onControlSettingsChanged?.();
        this.lastSignature = "";
        // Rebuild in place, on whichever pause screen is showing.
        if (this.pauseSettingsVisible && this.pauseOptions) this.showPauseSettings(this.pauseOptions);
        else this.goToPauseMenu();
      })
    );
    const fullscreen = el("button", "ghost-button wide", "TOGGLE FULLSCREEN");
    fullscreen.type = "button";
    fullscreen.addEventListener("click", () => this.callbacks.onToggleFullscreen());
    section.appendChild(fullscreen);
    return section;
  }

  private sliderRow(
    label: string,
    volume: number,
    muted: boolean,
    onMuted: (value: boolean) => void,
    onVolume: (value: number) => void
  ): HTMLElement {
    const row = el("div", "pause-slider-row");
    const head = el("div", "pause-slider-head");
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
    head.append(el("span", "pause-slider-label", label), toggle);

    const line = el("div", "pause-slider-line");
    const slider = el("input", "pause-slider");
    slider.type = "range";
    slider.min = "0";
    slider.max = "100";
    slider.step = "1";
    slider.value = String(Math.round(volume * 100));
    slider.setAttribute("aria-label", `${label} volume`);
    const output = el("output", "pause-slider-output", `${slider.value}%`);
    slider.addEventListener("input", () => {
      output.textContent = `${slider.value}%`;
      onVolume(Number(slider.value) / 100);
    });
    line.append(slider, output);
    row.append(head, line);
    return row;
  }

  private toggleRow(label: string, initial: boolean, onChange: (value: boolean) => void): HTMLElement {
    const row = el("div", "pause-toggle-row");
    row.appendChild(el("span", "pause-slider-label", label));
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

  hidePause(): void {
    this.pauseOverlay.classList.add("hidden");
    this.pauseOverlay.onclick = null;
    this.pauseSettingsVisible = false;
  }

  showResults(options: {
    victory: boolean | null;
    durationSeconds: number;
    players: { name: string; team: TeamId; isBot: boolean; stats: { kills: number; unitsBuilt: number; unitsLost: number; buildingsLost: number; creditsEarned: number } }[];
    viewerTeam: TeamId;
    online: boolean;
  }): void {
    this.resultsOverlay.classList.remove("hidden");
    clear(this.resultsOverlay);
    const panel = el("div", "modal-panel results-panel");
    const title = options.victory === null ? "STALEMATE" : options.victory ? "VICTORY" : "DEFEAT";
    panel.append(
      el("div", "modal-tag", `MISSION ${options.victory ? "ACCOMPLISHED" : options.victory === null ? "INCONCLUSIVE" : "FAILED"}`),
      el("h2", `modal-title ${options.victory ? "victory" : options.victory === null ? "" : "defeat"}`, title),
      el("p", "modal-copy", `Engagement duration ${formatClock(options.durationSeconds)}`)
    );

    const table = el("div", "results-table");
    for (const player of options.players) {
      const row = el("div", `results-row${player.team === options.viewerTeam ? " own" : ""}`);
      row.append(
        el("span", "results-name", `${player.name}${player.isBot ? " (AI)" : ""}`),
        el("span", "results-stat", `${player.stats.kills} kills`),
        el("span", "results-stat", `${player.stats.unitsBuilt} built`),
        el("span", "results-stat", `${player.stats.unitsLost} lost`),
        el("span", "results-stat", `${player.stats.buildingsLost} structures lost`)
      );
      table.appendChild(row);
    }
    panel.appendChild(table);

    const actions = el("div", "modal-actions modal-actions-stacked");
    if (!options.online) {
      const rematch = el("button", "primary-button", "RUN IT AGAIN");
      rematch.type = "button";
      rematch.addEventListener("click", () => this.callbacks.onRestart());
      actions.append(rematch);
    }
    const exit = el("button", options.online ? "primary-button" : "ghost-button", "RETURN TO COMMAND");
    exit.type = "button";
    exit.addEventListener("click", () => this.callbacks.onExit());
    actions.append(exit);
    panel.appendChild(actions);
    this.resultsOverlay.appendChild(panel);
  }

  hideResults(): void {
    this.resultsOverlay.classList.add("hidden");
  }
}

/** Faction names follow the palette: team 0 is the green side, team 1 the red. */
function factionLabel(team: TeamId): string {
  return team === 0 ? "VERDANT PACT" : "EMBER COMPACT";
}

function entityName(entity: EntityState): string {
  return entity.category === "unit" ? unitDefinition(entity.kind).name : buildingDefinition(entity.kind).name;
}

/** Friendly name for the tier an upgrade installs (or the installed tier). */
function upgradeLabel(building: BuildingState): string {
  const target = building.upgrade?.targetLevel ?? building.level;
  const level = buildingLevel(building.kind, target);
  return level.name ?? `tier ${target}`;
}

function displayName(kind: string): string {
  if (kind in UNIT_DEFINITIONS) return UNIT_DEFINITIONS[kind as UnitKind].name;
  if (kind in BUILDING_DEFINITIONS) return BUILDING_DEFINITIONS[kind as BuildingKind].name;
  return kind;
}

function commandIcon(key: IconKey, category: "unit" | "building" | "action", extraClass = ""): HTMLElement {
  const span = el("span", `cmd-icon cmd-icon-${category}${extraClass ? ` ${extraClass}` : ""}`);
  span.innerHTML = iconMarkup(key);
  return span;
}

/** Production buttons show the real vehicle model, falling back to icons. */
function unitCommandIcon(kind: UnitKind, team: TeamId): HTMLElement {
  const snapshot = unitPreviewMarkup(kind, team);
  if (!snapshot) return commandIcon(kind, "unit");
  const span = el("span", "cmd-icon cmd-icon-unit cmd-icon-snapshot");
  span.innerHTML = snapshot;
  span.setAttribute("aria-hidden", "true");
  return span;
}

/** Build buttons show the real structure model, falling back to icons in tests. */
function buildingCommandIcon(kind: BuildingKind, team: TeamId): HTMLElement {
  const snapshot = buildingPreviewMarkup(kind, team);
  if (!snapshot) return commandIcon(kind, "building");
  const span = el("span", "cmd-icon cmd-icon-building cmd-icon-snapshot");
  span.innerHTML = snapshot;
  span.setAttribute("aria-hidden", "true");
  return span;
}

/* ---------------- preference helpers ---------------- */

const EDGE_SCROLL_KEY = "alloymarch.edgeScroll";

function edgeScrollEnabled(): boolean {
  return window.localStorage.getItem(EDGE_SCROLL_KEY) === "on";
}

function setEdgeScroll(value: boolean): void {
  window.localStorage.setItem(EDGE_SCROLL_KEY, value ? "on" : "off");
}
