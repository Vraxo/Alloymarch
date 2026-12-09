import type { BuildingKind, BuildingState, Command, EntityState, UnitState, Vec2 } from "../game/types";
import { FrameBudget, downgrade, isMobileHardware, type QualityTier } from "./quality";
import { buildingLevel } from "../content/buildings";
import { unitDefinition } from "../content/units";
import { canWeaponTarget } from "../game/combat";
import { validatePlacement } from "../game/placement";
import { AIR_VISUAL_HEIGHT, type BattleScene } from "./render3d/battleScene";
import type { BattleHud } from "./hud";
import { mouseButtonLabels, type MouseScheme } from "../app/controlSettings";
import { entityForSelection, renderableEntities, type MatchView } from "./viewState";

/**
 * RTS mouse and keyboard handling: box selection, context orders, control
 * groups, camera controls and structure placement.
 */

/**
 * The gameplay helpers only need pointer coordinates plus the modifier and
 * button flags, so touch handlers synthesise this shape instead of duplicating
 * the selection/order logic for a second input device.
 */
type PointerLike = Pick<PointerEvent, "clientX" | "clientY" | "shiftKey" | "button" | "preventDefault">;

/** How far (in CSS px) a finger may travel before a tap becomes a drag. */
const TAP_SLOP = 12;
/** Milliseconds of stillness that turns a press into a context order. */
const LONG_PRESS_MS = 420;
/** One-finger drag scrolls the camera at this fraction of the travel. */
const TOUCH_PAN_GAIN = 1;
export interface InputOptions {
  container: HTMLElement;
  scene: BattleScene;
  hud: BattleHud;
  getView: () => MatchView;
  getSelection: () => Set<number>;
  setSelection: (ids: Set<number>) => void;
  getPlacement: () => BuildingKind | null;
  setPlacement: (kind: BuildingKind | null) => void;
  issue: (command: Command) => void;
  isOnline: boolean;
  edgeScroll: boolean;
  mouseScheme: MouseScheme;
  onTogglePause: () => void;
  onMute: () => void;
  /** True while the pause menu owns the screen; battlefield hotkeys pause. */
  isSuspended?: () => boolean;
  onFocusAlert: () => void;
  onSelectionChanged?: (ids: Set<number>) => void;
}

export class BattleInput {
  private readonly options: InputOptions;
  private readonly canvas: HTMLCanvasElement;
  private keys = new Set<string>();
  private dragging: { x: number; y: number; additive: boolean; moved: boolean } | null = null;
  private panning: { x: number; y: number } | null = null;
  private minimapDragging = false;
  private pointer = { x: 0, y: 0 };
  private attackMoveArmed = false;
  private lastRightClick = { time: 0, x: 0, y: 0 };
  private lastUnitClick = { kind: "", time: 0 };
  private controlGroups = new Map<number, number[]>();
  private lastGroupTap = { group: -1, time: 0 };
  private escapeHandler: (() => void) | null = null;
  /** Live touch gesture state: one finger taps/pans, two pinch. */
  private touch: {
    id: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
    longPressTimer: number | null;
  } | null = null;
  private pinch: { distance: number; midX: number; midY: number } | null = null;
  private qualityWatch: FrameBudget | null = null;
  /** Watches frame times on every device, to give the fog's CPU cost back. */
  private fogWatch: FrameBudget | null = null;
  private lastFrameAt = 0;
  private disposed = false;
  private readonly listeners: { target: EventTarget; type: string; handler: EventListener }[] = [];

  constructor(options: InputOptions) {
    this.options = options;
    this.canvas = options.scene.renderer.domElement;

    this.listen("pointerdown", this.onPointerDown as EventListener);
    this.listen("pointermove", this.onPointerMove as EventListener);
    this.listen("pointerup", this.onPointerUp as EventListener);
    this.listen("pointerleave", this.onPointerLeave as EventListener);
    this.listen("contextmenu", ((event: Event) => event.preventDefault()) as EventListener);
    this.listen("wheel", this.onWheel as EventListener, { passive: false });
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
    this.bindMinimap();
    this.bindTouch();
  }

  private listen(type: string, handler: EventListener, options?: AddEventListenerOptions): void {
    this.canvas.addEventListener(type, handler, options);
    this.listeners.push({ target: this.canvas, type, handler });
  }

  private bindMinimap(): void {
    const minimap = this.options.hud.minimapElement;
    const down = (event: PointerEvent) => {
      this.minimapDragging = true;
      this.jumpFromMinimap(event);
    };
    const move = (event: PointerEvent) => {
      if (!this.minimapDragging) return;
      this.jumpFromMinimap(event);
    };
    const up = () => {
      this.minimapDragging = false;
    };
    minimap.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    this.listeners.push({ target: minimap, type: "pointerdown", handler: down as EventListener });
    this.listeners.push({ target: window, type: "pointermove", handler: move as EventListener });
    this.listeners.push({ target: window, type: "pointerup", handler: up as EventListener });
  }

  private jumpFromMinimap(event: PointerEvent): void {
    const view = this.options.getView();
    const point = this.options.hud.minimapWorldPoint(event.clientX, event.clientY, view);
    this.options.scene.focus(point);
  }

  dispose(): void {
    this.disposed = true;
    for (const entry of this.listeners) entry.target.removeEventListener(entry.type, entry.handler);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    if (this.touch?.longPressTimer != null) window.clearTimeout(this.touch.longPressTimer);
  }

  /* ---------------- touch ---------------- */

  /**
   * Touch layout, chosen because a right-click does not exist on a phone:
   *
   * - Tap an asset to select it, double-tap to select every one of that kind.
   * - Tap empty ground with units selected to move them there.
   * - Tap an enemy with units selected to attack it.
   * - Press and hold for 420 ms to fire the same context order the desktop
   *   right-button would (attack-move arming, rally points, cancelling a
   *   placement).
   * - Drag one finger to pan the camera; pinch with two to zoom.
   *
   * Every pointer event synthesised below reuses the mouse handlers, so the
   * two schemes can never drift apart in behaviour.
   */
  private bindTouch(): void {
    // Touch gestures must never scroll or zoom the page underneath the canvas.
    this.canvas.style.touchAction = "none";
    this.listen("touchstart", this.onTouchStart as EventListener, { passive: false });
    this.listen("touchmove", this.onTouchMove as EventListener, { passive: false });
    this.listen("touchend", this.onTouchEnd as EventListener, { passive: false });
    this.listen("touchcancel", this.onTouchCancel as EventListener, { passive: false });
  }

  private touchPoint(touch: Touch): { x: number; y: number } {
    return { x: touch.clientX, y: touch.clientY };
  }

  /** A pointer-event stand-in carrying the coordinates the helpers expect. */
  private synthetic(clientX: number, clientY: number, button: 0 | 2): PointerLike {
    return {
      clientX,
      clientY,
      button,
      shiftKey: false,
      preventDefault: () => undefined
    } as PointerLike;
  }

  private onTouchStart = (event: TouchEvent): void => {
    if (event.touches.length >= 2) {
      // A second finger always means zoom, cancelling any pending tap.
      if (this.touch?.longPressTimer != null) window.clearTimeout(this.touch.longPressTimer);
      this.touch = null;
      const [a, b] = [event.touches[0], event.touches[1]];
      this.pinch = {
        distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
        midX: (a.clientX + b.clientX) / 2,
        midY: (a.clientY + b.clientY) / 2
      };
      event.preventDefault();
      return;
    }
    const touch = event.touches[0];
    if (!touch || this.options.isSuspended?.()) return;
    const point = this.touchPoint(touch);
    this.touch = {
      id: touch.identifier,
      startX: point.x,
      startY: point.y,
      lastX: point.x,
      lastY: point.y,
      moved: false,
      longPressTimer: null
    };
    this.pointer = { x: point.x, y: point.y };

    // Holding still long enough stands in for the right mouse button.
    const context = this.synthetic(point.x, point.y, 2);
    this.touch.longPressTimer = window.setTimeout(() => {
      if (!this.touch || this.touch.moved) return;
      this.touch.longPressTimer = null;
      const world = this.options.scene.screenToWorld(context.clientX, context.clientY);
      if (this.options.getPlacement()) {
        this.options.setPlacement(null);
        this.options.scene.setPlacement(null);
        return;
      }
      if (world) this.options.scene.updatePointer(world);
      this.handleContextOrder(context, world);
      // The press consumed the gesture; the lift must not also fire a tap.
      this.touch = null;
    }, LONG_PRESS_MS);
    event.preventDefault();
  };

  private onTouchMove = (event: TouchEvent): void => {
    if (this.pinch && event.touches.length >= 2) {
      const [a, b] = [event.touches[0], event.touches[1]];
      const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      const midX = (a.clientX + b.clientX) / 2;
      const midY = (a.clientY + b.clientY) / 2;
      if (this.pinch.distance > 0) {
        this.options.scene.zoomBy(distance / this.pinch.distance);
      }
      // Two-finger drag pans as well, which is how most mobile RTS games feel.
      const world = this.options.scene.screenToWorld(midX, midY);
      const before = this.options.scene.screenToWorld(this.pinch.midX, this.pinch.midY);
      if (world && before) this.options.scene.panByWorld(before.x - world.x, before.y - world.y);
      this.pinch = { distance, midX, midY };
      event.preventDefault();
      return;
    }

    const touch = event.touches[0];
    if (!touch || !this.touch) return;
    const point = this.touchPoint(touch);
    const travelled = Math.hypot(point.x - this.touch.startX, point.y - this.touch.startY);
    if (!this.touch.moved && travelled > TAP_SLOP) {
      this.touch.moved = true;
      if (this.touch.longPressTimer != null) {
        window.clearTimeout(this.touch.longPressTimer);
        this.touch.longPressTimer = null;
      }
    }
    if (this.touch.moved) {
      // Drag the terrain with the finger: the world under it stays put.
      const world = this.options.scene.screenToWorld(point.x, point.y);
      const before = this.options.scene.screenToWorld(this.touch.lastX, this.touch.lastY);
      if (world && before) this.options.scene.panByWorld((before.x - world.x) * TOUCH_PAN_GAIN, (before.y - world.y) * TOUCH_PAN_GAIN);
    }
    this.touch.lastX = point.x;
    this.touch.lastY = point.y;
    event.preventDefault();
  };

  private onTouchEnd = (event: TouchEvent): void => {
    if (this.pinch) {
      if (event.touches.length < 2) this.pinch = null;
      event.preventDefault();
      return;
    }
    const state = this.touch;
    if (!state) return;
    if (state.longPressTimer != null) {
      window.clearTimeout(state.longPressTimer);
      state.longPressTimer = null;
    }
    this.touch = null;
    const point = this.touchPoint(event.changedTouches[0] ?? { clientX: state.lastX, clientY: state.lastY } as Touch);
    event.preventDefault();
    if (state.moved) return;

    const view = this.options.getView();
    const world = this.options.scene.screenToWorld(point.x, point.y);
    if (!world) return;
    this.options.scene.updatePointer(world);

    // Placement mode: a tap drops the structure, exactly like a left click.
    if (this.options.getPlacement()) {
      this.placeStructure(this.synthetic(point.x, point.y, 0));
      return;
    }

    const candidates = this.viewEntities();
    const pickedId = this.options.scene.pickEntity(point.x, point.y, candidates);
    const picked = pickedId !== null ? candidates.find((entity) => entity.id === pickedId) : undefined;
    const hasSelection = this.options.getSelection().size > 0;

    // With troops selected, a tap on ground or on an enemy is an order. Without
    // a selection it is just a selection/deselect.
    if (hasSelection) {
      const order = picked === undefined || picked.team !== view.viewerTeam;
      if (order) {
        this.handleContextOrder(this.synthetic(point.x, point.y, 2), world);
        return;
      }
    }

    // `clickSelect` owns double-click detection (two taps of the same kind
    // inside the window select every one of that kind), so it is not repeated
    // here — doing so matched on the first tap.
    this.clickSelect(this.synthetic(point.x, point.y, 0), false);
  };

  private onTouchCancel = (event: TouchEvent): void => {
    if (this.touch?.longPressTimer != null) window.clearTimeout(this.touch.longPressTimer);
    this.touch = null;
    this.pinch = null;
    event.preventDefault();
  };

  /**
   * Watch rendered frame times and drop a quality tier once if the device
   * cannot keep up. Called from the controller's render loop.
   */
  sampleFrame(): void {
    if (this.disposed) return;
    const now = performance.now();
    const last = this.lastFrameAt;
    this.lastFrameAt = now;
    if (last === 0) return;
    if (!this.qualityWatch && isMobileHardware()) this.qualityWatch = new FrameBudget(30, 120);
    if (!this.fogWatch) this.fogWatch = new FrameBudget(30, 120, Infinity);
    // Every device, not just phones. The fog is repainted on the CPU every
    // frame, so a desktop that starts slipping has to be able to give that back
    // — otherwise the render cost is taken straight out of the simulation.
    const slow = this.fogWatch.push(now - last);
    this.options.scene.setRenderPressure(slow);
    const watch = this.qualityWatch;
    if (!watch) return;
    if (!watch.push(now - last)) return;
    const next: QualityTier | undefined = downgrade(this.options.scene.quality.tier);
    if (next) this.options.scene.applyQuality(next);
  }

  /* ---------------- pointer ---------------- */

  private hostRect(): DOMRect {
    return this.options.container.getBoundingClientRect();
  }

  private onPointerDown = (event: PointerEvent): void => {
    const view = this.options.getView();
    const world = this.options.scene.screenToWorld(event.clientX, event.clientY);
    this.pointer = { x: event.clientX, y: event.clientY };

    if (event.button === 1) {
      this.panning = { x: event.clientX, y: event.clientY };
      this.options.scene.renderer.domElement.setPointerCapture(event.pointerId);
      event.preventDefault();
      return;
    }

    const leftOrders = this.options.mouseScheme === "left-orders";
    const selectionButton = leftOrders ? 2 : 0;
    const orderButton = leftOrders ? 0 : 2;

    if (this.options.getPlacement()) {
      if (event.button === 0) {
        this.placeStructure(event);
        this.dragging = null;
      } else if (event.button === 2) {
        this.options.setPlacement(null);
        this.options.scene.setPlacement(null);
      }
      return;
    }

    // Attack-move stays usable from either button once armed, so it does not
    // change meaning when the player swaps selection and orders.
    if (this.attackMoveArmed && (event.button === 0 || event.button === 2) && world) {
      this.attackMoveArmed = false;
      this.canvas.classList.remove("attack-cursor");
      this.issueAttackMove(world);
      return;
    }

    if (event.button === selectionButton) {
      const rect = this.hostRect();
      this.dragging = {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
        additive: event.shiftKey,
        moved: false
      };
      if (world) this.options.scene.updatePointer(world);
      return;
    }

    if (event.button === orderButton) {
      this.handleContextOrder(event, world);
      void view;
    }
  };

  private onPointerMove = (event: PointerEvent): void => {
    this.pointer = { x: event.clientX, y: event.clientY };
    const world = this.options.scene.screenToWorld(event.clientX, event.clientY);
    this.options.scene.updatePointer(world);
    this.updateGhostValidity(world);

    if (this.panning) {
      const before = this.options.scene.screenToWorld(this.panning.x, this.panning.y);
      if (before && world) {
        this.options.scene.panByWorld(before.x - world.x, before.y - world.y);
      }
      this.panning = { x: event.clientX, y: event.clientY };
      return;
    }

    if (this.dragging) {
      const rect = this.hostRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (Math.hypot(x - this.dragging.x, y - this.dragging.y) > 5) this.dragging.moved = true;
      this.options.hud.setDragRect({ x0: this.dragging.x, y0: this.dragging.y, x1: x, y1: y });
    }
  };

  private onPointerUp = (event: PointerEvent): void => {
    if (event.button === 1) {
      this.panning = null;
      return;
    }
    const selectionButton = this.options.mouseScheme === "left-orders" ? 2 : 0;
    if (event.button !== selectionButton || !this.dragging) return;
    const rect = this.hostRect();
    const endX = event.clientX - rect.left;
    const endY = event.clientY - rect.top;
    const start = this.dragging;
    this.dragging = null;
    this.options.hud.setDragRect(null);

    if (start.moved) {
      this.boxSelect(start.x, start.y, endX, endY, start.additive);
    } else {
      this.clickSelect(event, start.additive);
    }
  };

  private onPointerLeave = (): void => {
    this.dragging = null;
    this.panning = null;
    this.options.hud.setDragRect(null);
  };

  private onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const factor = Math.exp(-event.deltaY * 0.0011);
    this.options.scene.zoomBy(factor);
  };

  private issueAttackMove(world: Vec2): void {
    const view = this.options.getView();
    const units = [...this.options.getSelection()]
      .map((id) => view.entities.get(id))
      .filter((entity): entity is EntityState => Boolean(entity) && entity!.team === view.viewerTeam && entity!.category === "unit");
    if (units.length === 0) {
      this.options.hud.showToast("Select units first.");
      return;
    }
    this.options.issue({
      playerId: view.viewerPlayerId,
      type: "move",
      unitIds: units.map((unit) => unit.id),
      x: world.x,
      y: world.y,
      attackMove: true
    });
  }

  private viewEntities(): EntityState[] {
    const view = this.options.getView();
    return renderableEntities(view);
  }

  private clickSelect(event: PointerLike, additive: boolean): void {
    const view = this.options.getView();
    const candidates = this.viewEntities();
    const id = this.options.scene.pickEntity(event.clientX, event.clientY, candidates);
    const pickedAny = id !== null ? candidates.find((entity) => entity.id === id) : undefined;

    // Enemy assets are inspection-only: a single click replaces the selection
    // so the HUD can show owner, team colour, health and orders. If the player
    // already has troops selected, spell out the button that issues an attack
    // so a selection click does not feel like a dead click.
    if (pickedAny && pickedAny.team !== view.viewerTeam) {
      // Keep a live command group selected when the player clicks an enemy.
      // Turning that click into an inspection would silently disarm the very
      // order they are about to give; a hint names the correct button instead.
      if (this.selectedUnits().length > 0) {
        const labels = mouseButtonLabels(this.options.mouseScheme);
        this.options.hud.showToast(`Enemy under cursor — ${labels.order.toLowerCase()} to attack.`);
        return;
      }
      this.applySelection(new Set([pickedAny.id]));
      return;
    }

    const picked = pickedAny;
    const next = new Set(additive ? this.options.getSelection() : []);

    // An engineer clicking a friendly structure turns the click into a job:
    // assist an unfinished site, or repair a damaged completed one.
    if (picked?.category === "building" && (!additive || event.shiftKey)) {
      const builders = this.selectedUnits().filter((unit) => unitDefinition(unit.kind).builder);
      if (builders.length > 0) {
        const builderIds = builders.map((builder) => builder.id);
        if (!picked.built) {
          this.options.issue({
            playerId: view.viewerPlayerId,
            type: "assist-build",
            builderIds,
            buildingId: picked.id,
            ...(event.shiftKey ? { queue: true } : {})
          });
          return;
        }
        if (picked.hp < picked.maxHp) {
          this.options.issue({
            playerId: view.viewerPlayerId,
            type: "repair",
            builderIds,
            targetId: picked.id,
            ...(event.shiftKey ? { queue: true } : {})
          });
          return;
        }
      }
    }

    // Double-clicking one of your units selects every on-screen unit of the
    // same kind.
    if (!additive && picked?.category === "unit") {
      const now = performance.now();
      const doubleClick =
        this.lastUnitClick.kind === picked.kind && now - this.lastUnitClick.time < 360;
      this.lastUnitClick = { kind: picked.kind, time: doubleClick ? 0 : now };
      if (doubleClick) {
        this.selectSameKind(picked);
        return;
      }
    } else {
      this.lastUnitClick = { kind: "", time: 0 };
    }

    if (picked) {
      if (additive && next.has(picked.id)) next.delete(picked.id);
      else next.add(picked.id);
      this.applySelection(next);
      return;
    }

    // Left-clicking empty ground always clears the selection, including a
    // selected production structure. Only the right mouse button issues orders
    // or sets a rally point.
    if (!additive) {
      this.applySelection(new Set());
      return;
    }
    this.applySelection(next);
  }

  private selectSameKind(unit: UnitState): void {
    const view = this.options.getView();
    const rect = this.hostRect();
    const next = new Set<number>();
    for (const entity of this.viewEntities()) {
      if (entity.team !== view.viewerTeam || entity.category !== "unit" || entity.kind !== unit.kind) continue;
      const air = unitDefinition(entity.kind).domain === "air";
      const screen = this.options.scene.worldToScreen(entity.x, entity.y, air ? AIR_VISUAL_HEIGHT : 10);
      if (screen.x < rect.left - 4 || screen.x > rect.right + 4) continue;
      if (screen.y < rect.top - 4 || screen.y > rect.bottom + 4) continue;
      next.add(entity.id);
    }
    this.applySelection(next);
  }

  private selectedUnits(): UnitState[] {
    const view = this.options.getView();
    return [...this.options.getSelection()]
      .map((id) => view.entities.get(id))
      .filter(
        (entity): entity is UnitState =>
          Boolean(entity) && entity!.team === view.viewerTeam && entity!.category === "unit"
      );
  }

  private selectedProductionBuildings(): BuildingState[] {
    const view = this.options.getView();
    return [...this.options.getSelection()]
      .map((id) => view.entities.get(id))
      .filter(
        (entity): entity is BuildingState =>
          Boolean(entity) &&
          entity!.team === view.viewerTeam &&
          entity!.category === "building" &&
          Boolean(buildingLevel(entity!.kind, entity!.level).produces?.length)
      );
  }

  private boxSelect(x0: number, y0: number, x1: number, y1: number, additive: boolean): void {
    const view = this.options.getView();
    const rect = this.hostRect();
    const minX = Math.min(x0, x1);
    const maxX = Math.max(x0, x1);
    const minY = Math.min(y0, y1);
    const maxY = Math.max(y0, y1);
    const next = new Set(additive ? this.options.getSelection() : []);
    for (const entity of this.viewEntities()) {
      if (entity.team !== view.viewerTeam) continue;
      const air = entity.category === "unit" && unitDefinition(entity.kind).domain === "air";
      const screen = this.options.scene.worldToScreen(entity.x, entity.y, air ? AIR_VISUAL_HEIGHT : 10);
      const x = screen.x - rect.left;
      const y = screen.y - rect.top;
      if (x >= minX && x <= maxX && y >= minY && y <= maxY) next.add(entity.id);
    }
    this.applySelection(next);
  }

  private applySelection(next: Set<number>): void {
    // An enemy can be inspected on its own, but never mixed into a command
    // group. Any multi-selection is restricted to friendly assets.
    if (next.size > 1) {
      const view = this.options.getView();
      for (const id of [...next]) {
        const entity = entityForSelection(view, id);
        if (entity && entity.team !== view.viewerTeam) next.delete(id);
      }
    }
    this.options.setSelection(next);
    this.options.onSelectionChanged?.(next);
  }

  private handleContextOrder(event: PointerLike, world: Vec2 | null): void {
    const view = this.options.getView();
    const selection = this.options.getSelection();
    const selected = [...selection]
      .map((id) => view.entities.get(id))
      .filter((entity): entity is EntityState => Boolean(entity) && entity!.team === view.viewerTeam);
    const units = selected.filter((entity) => entity.category === "unit");
    const builders = units.filter((unit) => unit.category === "unit" && unitDefinition(unit.kind).builder);
    if (units.length === 0) {
      const factories = this.selectedProductionBuildings();
      if (factories.length > 0 && world) {
        for (const factory of factories) {
          this.options.issue({
            playerId: view.viewerPlayerId,
            type: "set-rally",
            buildingId: factory.id,
            x: world.x,
            y: world.y
          });
        }
      }
      return;
    }

    const candidates = this.viewEntities();
    // Order clicks get a wider halo than selection clicks: at close zoom the
    // top of a tank's turret can sit well above its ground anchor, and a click
    // that visibly lands on the hull must still count as that unit.
    const targetId = this.options.scene.pickEntity(event.clientX, event.clientY, candidates, 1.85);
    const target = targetId !== null ? view.entities.get(targetId) ?? candidates.find((entity) => entity.id === targetId) : undefined;

    if (target) {
      if (target.team === view.viewerTeam) {
        if (target.category === "building" && !target.built && builders.length > 0) {
          this.options.issue({
            playerId: view.viewerPlayerId,
            type: "assist-build",
            builderIds: builders.map((unit) => unit.id),
            buildingId: target.id,
            ...(event.shiftKey ? { queue: true } : {})
          });
          return;
        }
        if (target.category === "building" && builders.length > 0 && target.hp < target.maxHp) {
          this.options.issue({
            playerId: view.viewerPlayerId,
            type: "repair",
            builderIds: builders.map((unit) => unit.id),
            targetId: target.id,
            ...(event.shiftKey ? { queue: true } : {})
          });
          return;
        }
        if (target.category === "building") {
          // Only production structures accept a rally point; right-clicking a
          // turret or aura building must not fire a rejected command.
          if (buildingLevel(target.kind, target.level).produces?.length) {
            this.options.issue({
              playerId: view.viewerPlayerId,
              type: "set-rally",
              buildingId: target.id,
              x: world?.x ?? target.x,
              y: world?.y ?? target.y
            });
          }
          return;
        }
        // Engineers can repair friendly vehicles and infantry too, not just
        // structures. Without this, a damaged tank could only be healed by a
        // Repair Bay.
        if (target.category === "unit" && builders.length > 0 && target.hp < target.maxHp) {
          this.options.issue({
            playerId: view.viewerPlayerId,
            type: "repair",
            builderIds: builders.map((builder) => builder.id),
            targetId: target.id,
            ...(event.shiftKey ? { queue: true } : {})
          });
          return;
        }
        return;
      }

      const combat = units.filter((unit) => {
        const weapon = unitDefinition(unit.kind).weapon;
        return weapon ? canWeaponTarget(weapon, target) : false;
      });
      if (combat.length > 0) {
        this.options.issue({
          playerId: view.viewerPlayerId,
          type: "attack",
          unitIds: combat.map((unit) => unit.id),
          targetId: target.id
        });
      }
      // An engineer or a ground-only tank cannot shoot this target, but the
      // click should still send it there instead of silently doing nothing.
      const nonCombat = units.filter((unit) => !combat.includes(unit));
      if (nonCombat.length > 0) {
        this.options.issue({
          playerId: view.viewerPlayerId,
          type: "move",
          unitIds: nonCombat.map((unit) => unit.id),
          x: target.x,
          y: target.y
        });
      }
      return;
    }

    if (!world) return;
    const now = performance.now();
    const isDouble =
      now - this.lastRightClick.time < 360 &&
      Math.hypot(event.clientX - this.lastRightClick.x, event.clientY - this.lastRightClick.y) < 18;
    this.lastRightClick = { time: now, x: event.clientX, y: event.clientY };

    const attackMove = isDouble || this.attackMoveArmed;
    if (this.attackMoveArmed) {
      this.attackMoveArmed = false;
      this.canvas.classList.remove("attack-cursor");
    }

    this.options.issue({
      playerId: view.viewerPlayerId,
      type: "move",
      unitIds: units.map((unit) => unit.id),
      x: world.x,
      y: world.y,
      attackMove
    });
  }

  /* ---------------- placement ---------------- */

  private placeStructure(event: PointerLike): void {
    const view = this.options.getView();
    const kind = this.options.getPlacement();
    if (!kind) return;
    const anchor = this.options.scene.ghostAnchor;
    if (!anchor) return;
    const selected = [...this.options.getSelection()]
      .map((id) => view.entities.get(id))
      .filter((entity): entity is EntityState => Boolean(entity) && entity!.category === "unit" && Boolean(unitDefinition(entity!.kind).builder));
    if (selected.length === 0) {
      this.options.hud.showToast("Select an engineer first.");
      return;
    }
    const error = validatePlacement({
      map: view.map,
      entities: [...view.entities.values()],
      kind,
      tileX: anchor.tileX,
      tileY: anchor.tileY,
      credits: view.players.find((player) => player.id === view.viewerPlayerId)?.credits ?? 0,
      ownerId: view.viewerPlayerId
    });
    if (error) {
      this.options.hud.showToast(error);
      return;
    }
    this.options.issue({
      playerId: view.viewerPlayerId,
      type: "build",
      builderIds: selected.map((entity) => entity.id),
      buildingKind: kind,
      tileX: anchor.tileX,
      tileY: anchor.tileY,
      ...(event.shiftKey ? { queue: true } : {})
    });
    if (!event.shiftKey) {
      this.options.setPlacement(null);
      this.options.scene.setPlacement(null);
    }
  }

  private updateGhostValidity(world: Vec2 | null): void {
    const kind = this.options.getPlacement();
    if (!kind || !world) return;
    const view = this.options.getView();
    const anchor = this.options.scene.ghostAnchor;
    if (!anchor) return;
    const error = validatePlacement({
      map: view.map,
      entities: [...view.entities.values()],
      kind,
      tileX: anchor.tileX,
      tileY: anchor.tileY,
      credits: view.players.find((player) => player.id === view.viewerPlayerId)?.credits ?? 0,
      ownerId: view.viewerPlayerId
    });
    this.options.scene.setGhostValidity(error === null);
  }

  cancelModes(): void {
    this.attackMoveArmed = false;
    this.canvas.classList.remove("attack-cursor");
    this.options.setPlacement(null);
    this.options.scene.setPlacement(null);
    this.options.hud.setDragRect(null);
  }

  get isAttacking(): boolean {
    return this.attackMoveArmed;
  }

  /** Let the controller take over Escape (pause menu) without a remount. */
  setEscapeHandler(handler: (() => void) | null): void {
    this.escapeHandler = handler;
  }

  /** The pause menu can change these mid-match without a remount. */
  setEdgeScroll(enabled: boolean): void {
    this.options.edgeScroll = enabled;
  }

  setMouseScheme(scheme: MouseScheme): void {
    this.options.mouseScheme = scheme;
  }

  /* ---------------- keyboard ---------------- */

  private shouldIgnoreKeyboard(event: KeyboardEvent): boolean {
    const target = event.target as HTMLElement | null;
    if (!target) return false;
    return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable;
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (this.shouldIgnoreKeyboard(event)) return;
    // Escape still runs while suspended so the menu can close itself; every
    // other battlefield hotkey is inert behind an open pause menu.
    if (this.options.isSuspended?.() && event.key.toLowerCase() !== "escape") return;
    const key = event.key.toLowerCase();
    // Use physical digit keys so modified layouts and Alt/Option glyphs still work.
    const digitGroup = Number(/^Digit([1-9])$/.exec(event.code)?.[1] ?? 0);

    if ((event.ctrlKey || event.metaKey || event.altKey) && digitGroup > 0) {
      event.preventDefault();
      const selection = new Set(this.options.getSelection());
      const existing = event.shiftKey ? this.controlGroups.get(digitGroup) ?? [] : [];
      for (const id of existing) selection.add(id);
      this.controlGroups.set(digitGroup, [...selection]);
      this.options.hud.showToast(`Group ${digitGroup} assigned (${selection.size} units)`);
      return;
    }

    switch (key) {
      case "arrowup":
        this.keys.add("up");
        break;
      case "arrowdown":
        this.keys.add("down");
        break;
      case "arrowleft":
        this.keys.add("left");
        break;
      case "arrowright":
        this.keys.add("right");
        break;
      case "a":
        this.armAttackMove();
        break;
      case "s":
        this.stopSelected();
        break;
      case "h":
        this.holdSelected();
        break;
      case "f":
        this.focusBase();
        break;
      case "p":
        this.options.onTogglePause();
        break;
      case "m":
        this.options.onMute();
        break;
      case "escape":
        // The controller owns the full escape ladder (pause menu, placement
        // cancel, selection clear); fall back to the old behaviour when it is
        // not wired, as in the input unit tests.
        const escape = this.escapeHandler;
        if (escape) escape();
        else if (this.options.getPlacement() || this.attackMoveArmed) this.cancelModes();
        else this.applySelection(new Set());
        break;
      case " ":
        event.preventDefault();
        this.options.onFocusAlert();
        break;
      case "delete":
        break;
      default:
        if (digitGroup > 0) {
          const ids = this.controlGroups.get(digitGroup) ?? [];
          if (ids.length === 0) return;
          this.applySelection(new Set(ids));
          const now = performance.now();
          if (this.lastGroupTap.group === digitGroup && now - this.lastGroupTap.time < 380) {
            const first = [...ids].map((id) => this.options.getView().entities.get(id)).find(Boolean);
            if (first) this.options.scene.focus({ x: first.x, y: first.y });
          }
          this.lastGroupTap = { group: digitGroup, time: now };
        }
    }
  };

  private onKeyUp = (event: KeyboardEvent): void => {
    const key = event.key.toLowerCase();
    if (key === "arrowup") this.keys.delete("up");
    if (key === "arrowdown") this.keys.delete("down");
    if (key === "arrowleft") this.keys.delete("left");
    if (key === "arrowright") this.keys.delete("right");
  };

  private onBlur = (): void => {
    this.keys.clear();
    this.dragging = null;
    this.panning = null;
  };

  private armAttackMove(): void {
    this.attackMoveArmed = true;
    this.canvas.classList.add("attack-cursor");
    this.options.hud.showToast("Attack-move: click a target area (or double-click the order button).");
  }

  private stopSelected(): void {
    const view = this.options.getView();
    const units = [...this.options.getSelection()]
      .map((id) => view.entities.get(id))
      .filter((entity): entity is EntityState => Boolean(entity) && entity!.team === view.viewerTeam && entity!.category === "unit");
    if (units.length === 0) return;
    this.options.issue({ playerId: view.viewerPlayerId, type: "stop", unitIds: units.map((unit) => unit.id) });
  }

  private holdSelected(): void {
    const view = this.options.getView();
    const units = [...this.options.getSelection()]
      .map((id) => view.entities.get(id))
      .filter((entity): entity is EntityState => Boolean(entity) && entity!.team === view.viewerTeam && entity!.category === "unit");
    if (units.length === 0) return;
    this.options.issue({ playerId: view.viewerPlayerId, type: "hold", unitIds: units.map((unit) => unit.id), hold: true });
  }

  private focusBase(): void {
    const view = this.options.getView();
    const center = [...view.entities.values()].find(
      (entity) => entity.team === view.viewerTeam && entity.kind === "command-center"
    );
    if (center) this.options.scene.focus({ x: center.x, y: center.y });
  }

  update(dt: number): void {
    if (this.disposed) return;
    const speed = 900 * dt / this.options.scene.zoom;
    let dx = 0;
    let dy = 0;
    if (this.keys.has("left")) dx -= speed;
    if (this.keys.has("right")) dx += speed;
    if (this.keys.has("up")) dy -= speed;
    if (this.keys.has("down")) dy += speed;

    // Only edge-scroll when the canvas itself is under the cursor. HUD panels
    // sit above the canvas, and a pointer parked in the command card must not
    // keep the camera drifting.
    if (this.options.edgeScroll && !this.dragging) {
      const rect = this.hostRect();
      const overCanvas = document.elementFromPoint(this.pointer.x, this.pointer.y) === this.canvas;
      if (overCanvas) {
        const margin = 22;
        if (this.pointer.x - rect.left < margin) dx -= speed;
        if (rect.right - this.pointer.x < margin) dx += speed;
        if (this.pointer.y - rect.top < margin) dy -= speed;
        if (rect.bottom - this.pointer.y < margin) dy += speed;
      }
    }

    if (dx !== 0 || dy !== 0) this.options.scene.panByWorld(dx, dy);

    if (this.attackMoveArmed && this.options.getPlacement()) this.cancelModes();
  }
}

