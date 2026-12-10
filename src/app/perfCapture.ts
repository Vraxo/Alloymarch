/**
 * In-app frame capture.
 *
 * The Node benchmark suites in `bench/` measure CPU work with no GPU: they can
 * tell you what a tick or a fog repaint costs, but not what a frame costs. This
 * closes that gap by driving a real battle loop in a real browser and recording
 * every frame.
 *
 * It is URL-gated and absent from normal play: the module is imported
 * dynamically only when `?perfCapture` is present, so a shipped build carries it
 * as a separate chunk that is never fetched unless asked for.
 *
 *   ?perfCapture=scripted        four fixed phases, 6 s each
 *   ?perfCapture=scripted:10     the same, 10 s per phase (allowed 2-60)
 *   ?perfCapture=manual          record until F8
 *
 * See `bench/browser/README.md` for what the phases do and how to read a report.
 */
import { BattleController, type LocalBattleConfig } from "../battle/battleController";
import { setUnitGoal } from "../game/movement";
import { buildArmy } from "../game/army";
import { FrameCapture, type CaptureReport, type FrameTick } from "../perf/frameCapture";
import { parseCaptureFlag, type CaptureMode } from "./captureFlag";
import type { Match } from "../game/match";

/** A fixed, unremarkable skirmish so two captures are directly comparable. */
const CAPTURE_CONFIG: LocalBattleConfig = {
  mode: "local",
  seed: 20261205,
  mapId: "ashwater-delta",
  playerName: "Capture",
  opponentName: "Marshal AI",
  difficulty: "normal",
  startingCredits: 3500,
  fogMode: "los",
  roster: [
    { name: "Capture", team: 0, spawnSlot: 0, isBot: false },
    { name: "Marshal AI", team: 1, spawnSlot: 1, isBot: true, difficulty: "normal" }
  ]
};

/**
 * The four scripted phases, in the order they run.
 *
 * Each one is set up once and then left alone for the duration: the point is a
 * steady state, not a transition. Nothing here mutates the rules — it issues the
 * same orders a player would.
 */
interface Phase {
  name: string;
  /** One sentence for the report's notes. */
  description: string;
  setup: (battle: CaptureBattleAccess) => void;
}

/** Everything a phase is allowed to poke. Battle-private, so narrowed here. */
export interface CaptureBattleAccess {
  /** The controller's own match, when the battle is local. */
  match: Match | null;
  /** Point the camera at a point in world units, optionally setting the zoom. */
  lookAt: (point: { x: number; y: number }, zoom?: number) => void;
  /** Centre the camera on the first own structure. */
  lookAtBase: () => void;
}

const PHASES: Phase[] = [
  {
    name: "spawn-idle",
    description: "Standing at spawn with the whole field in view. Baseline cost of terrain, water, lava and fog.",
    setup: (battle) => battle.lookAtBase()
  },
  {
    name: "action",
    description: "Two hundred extra units spawned and ordered across the map, so the draw list is full.",
    setup: (battle) => {
      const match = battle.match;
      if (!match) return;
      const map = match.state.map;
      // Load the field the way a long match eventually does. `buildArmy` places
      // units on open ground using the same passability rules the simulation
      // uses, so the capture is not measuring an impossible scene.
      buildArmy(match, 200);
      const far = { x: (map.width - 6) * map.tileSize, y: (map.height - 6) * map.tileSize };
      for (const entity of match.state.entities) {
        if (entity.category === "unit") setUnitGoal(entity, far, "attack-move");
      }
      battle.lookAt({ x: (map.width * map.tileSize) / 2, y: (map.height * map.tileSize) / 2 }, 0.8);
    }
  },
  {
    name: "map-overview",
    description: "The whole map zoomed out: every tile, both lakes or lava fields, and the fog skirt in frame.",
    setup: (battle) => {
      const match = battle.match;
      if (!match) return;
      const map = match.state.map;
      battle.lookAt({ x: (map.width * map.tileSize) / 2, y: (map.height * map.tileSize) / 2 }, 0.42);
    }
  },
  {
    name: "close-up",
    description: "One tank filling the frame: the most expensive pixels per draw, where shading shows up.",
    setup: (battle) => {
      const match = battle.match;
      if (!match) return;
      const unit = match.state.entities.find((entity) => entity.category === "unit");
      if (unit) battle.lookAt({ x: unit.x, y: unit.y }, 2.2);
    }
  }
];

/** The private members a capture reads. One cast, one place. */
interface CaptureInternals {
  localMatch: Match | null;
  scene: {
    focus: (point: { x: number; y: number }) => void;
    zoomBy: (factor: number, max?: number) => void;
    zoom: number;
  };
}

/** Everything the capture needs from the app shell. */
export interface CaptureAppAccess {
  /** Start a local skirmish and hand back a controller hooked for capture. */
  startCaptureBattle: (config: LocalBattleConfig, onFrame: (tick: FrameTick) => void) => BattleController;
  returnHome: () => void;
}

function formatReport(report: CaptureReport): string {
  const lines: string[] = [];
  lines.push("── frame capture ─────────────────────────────────────────────");
  lines.push(
    `${report.durationSeconds.toFixed(1)} s captured · budget ${report.budgetMs} ms · refresh ${report.refreshMs} ms`
  );
  const rows = FrameCapture.table(report);
  const columns = Object.keys(rows[0] ?? { phase: "" });
  const widths = columns.map((column) =>
    Math.max(column.length, ...rows.map((row) => String(row[column]).length))
  );
  lines.push(columns.map((column, index) => column.padEnd(widths[index])).join("  "));
  for (const row of rows) {
    lines.push(columns.map((column, index) => String(row[column]).padEnd(widths[index])).join("  "));
  }
  const total = report.total;
  lines.push(
    `all frames: ${total.frames} · mean ${total.meanMs} ms · p99 ${total.p99Ms} ms · ` +
      `over budget ${total.overBudgetPct}% · dropped ${total.droppedPct}%`
  );
  for (const note of report.notes) lines.push(`note: ${note}`);
  lines.push("──────────────────────────────────────────────────────────────");
  return lines.join("\n");
}

/**
 * Drive the capture.
 *
 * Frames are timed around the controller's own draw work rather than around
 * `requestAnimationFrame` alone: the browser decides when a frame is free, so
 * what matters is how long our work took inside it.
 */
export class CaptureSession {
  private readonly capture = new FrameCapture("capture");
  private battle: BattleController | null = null;
  private phaseIndex = -1;
  private phaseDeadline = 0;
  private finished = false;
  readonly done: Promise<CaptureReport>;

  constructor(
    private readonly access: CaptureAppAccess,
    private readonly mode: CaptureMode,
    private readonly phaseSeconds: number,
    private readonly onFinish?: (report: CaptureReport) => void
  ) {
    this.done = new Promise((resolve) => {
      this.resolve = resolve;
    });
  }

  private resolve!: (report: CaptureReport) => void;

  start(): void {
    this.battle = this.access.startCaptureBattle(CAPTURE_CONFIG, (tick) => this.captureSample(tick));
    window.addEventListener("keydown", this.onKeyDown);
    for (const phase of PHASES) this.capture.note(`${phase.name}: ${phase.description}`);
    if (this.mode === "manual") {
      this.capture.setPhase("manual");
      this.capture.note("Manual capture: play normally and press F8 to finish.");
      // A manual run has no deadline of its own, so re-arm the timer lazily.
      this.phaseDeadline = Infinity;
    } else {
      this.nextPhase();
    }
    // Expose the report the same way Caveria's capture does, so a scripted run
    // can be awaited from the console without watching the log.
    (window as unknown as { __alloymarchPerf?: unknown }).__alloymarchPerf = {
      report: () => this.capture.report(),
      whenDone: this.done
    };
  }

  /**
   * Every captured frame goes through here: record it, then check whether the
   * phase has run its course. Recording is unconditional — a frame that
   * triggered a phase change still belongs to the phase it happened in.
   */
  private captureSample(tick: FrameTick): void {
    if (this.finished) return;
    this.capture.record(tick);
    if (this.mode === "scripted" && performance.now() > this.phaseDeadline) this.nextPhase();
  }

  private nextPhase(): void {
    this.phaseIndex += 1;
    const phase = PHASES[this.phaseIndex];
    if (!phase) {
      this.finish();
      return;
    }
    this.capture.setPhase(phase.name);
    const access = this.battleAccess();
    if (access) phase.setup(access);
    this.phaseDeadline = performance.now() + this.phaseSeconds * 1000;
  }

  /**
   * The battle's internals, narrowed to what a phase may do.
   *
   * `BattleController` keeps its match and scene private: they are an
   * implementation detail of the play loop, and opening them up for a capture
   * would put a testing seam in the middle of the runtime. The accessor reads
   * them through a single cast, in one place, and every phase goes through it.
   */
  private battleAccess(): CaptureBattleAccess | null {
    const battle = this.battle;
    if (!battle) return null;
    const internals = battle as unknown as CaptureInternals;
    const scene = internals.scene;
    return {
      match: internals.localMatch,
      lookAt: (point, zoom) => {
        scene.focus(point);
        if (zoom !== undefined && zoom !== scene.zoom) scene.zoomBy(zoom / scene.zoom, 3);
      },
      lookAtBase: () => {
        const base = internals.localMatch?.state.entities.find(
          (entity) => entity.category === "building" && entity.ownerId === 0
        );
        if (base) scene.focus({ x: base.x, y: base.y });
      }
    };
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "F8" && this.mode === "manual") this.finish();
  };

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    window.removeEventListener("keydown", this.onKeyDown);
    const report = this.capture.report();
    // The console is the delivery mechanism: a capture is read, not asserted on.
    console.log(formatReport(report));
    console.table(FrameCapture.table(report));
    this.battle?.stop();
    this.battle = null;
    this.onFinish?.(report);
    this.resolve(report);
  }
}

/**
 * Start a capture if the URL asks for one. Returns whether it did.
 *
 * Imported dynamically from `main.ts`, so this module — and the capture
 * scaffolding — is never part of a normal session's payload.
 */
export function maybeStartCapture(access: CaptureAppAccess): CaptureSession | null {
  const flag = parseCaptureFlag(window.location.search);
  if (!flag) return null;
  const session = new CaptureSession(access, flag.mode, flag.phaseSeconds, () => access.returnHome());
  session.start();
  return session;
}

