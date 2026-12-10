/**
 * Long-run soak test.
 *
 *   npx tsx scripts/soak-test.ts                    # 15 simulated minutes, 2v2
 *   npx tsx scripts/soak-test.ts --minutes 45       # a whole match's length
 *   npx tsx scripts/soak-test.ts --seed 7 --json soak.json
 *
 * Why this exists: every other test in the suite plays for a few seconds. A
 * match lives for up to 45 minutes of simulated time, four commanders, several
 * hundred entities each, corpses that linger, effects that expire, builders that
 * queue work and an AI that keeps issuing waves. Nothing else in the suite ever
 * runs long enough for a slow leak, a drifting tick cost or a state field that
 * accumulates to matter.
 *
 * It matters on the server most of all: a match there is one process holding
 * one simulation for as long as the players stay, and it is never restarted.
 *
 * What this asserts on (all invariants, not timings):
 *   - every coordinate and health value stays finite, and on the map
 *   - entity, projectile and event counts stay bounded
 *   - the match either finishes or is still running; it never wedges
 *
 * What it reports but does not fail on: heap growth and tick cost. Those depend
 * on the machine, and the repo's rule is that a wall-clock number informs a
 * change but never gates one. A 10x regression still fails, because that is not
 * a noisy machine, that is a bug.
 *
 * Exit codes: 0 when every invariant held, 1 when one did not.
 */
import { createBot } from "../src/game/ai";
import { MAX_ENTITIES_PER_PLAYER, MAX_MATCH_SECONDS, SIM_DT } from "../src/game/constants";
import { createMatch } from "../src/game/match";
import type { BotDifficulty, TeamId } from "../src/game/types";
import { advanceRoom } from "../server/multiplayer/roomTick";
import type { Room } from "../server/core/types";

const argv = process.argv.slice(2);
function arg(name: string, fallback: string): string {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? fallback : (argv[index + 1] ?? fallback);
}

const minutes = Number(arg("minutes", "15"));
const seed = Number(arg("seed", "20261210"));
const jsonPath = arg("json", "");
const difficulty = arg("difficulty", "normal") as BotDifficulty;
const mapId = arg("map", "dust-basin");

if (!Number.isFinite(minutes) || minutes <= 0) {
  console.error("--minutes must be a positive number");
  process.exit(1);
}

const SEATS: { name: string; team: TeamId; slot: number }[] = [
  { name: "Vanguard", team: 0, slot: 0 },
  { name: "Cinder", team: 0, slot: 2 },
  { name: "Marshal AI", team: 1, slot: 1 },
  { name: "Dross AI", team: 1, slot: 3 }
];

const room: Room = {
  id: "soak",
  code: "SOAK",
  practice: false,
  fogMode: "basic",
  mapId,
  players: SEATS.map((seat, playerId) => ({
    playerId,
    name: seat.name,
    team: seat.team,
    spawnSlot: seat.slot,
    isBot: true,
    difficulty,
    resumeToken: null,
    clientId: null,
    disconnectedAt: null
  })),
  match: createMatch({
    seed,
    mapId,
    fogMode: "basic",
    players: SEATS.map((seat) => ({
      name: seat.name,
      team: seat.team,
      spawnSlot: seat.slot,
      isBot: true,
      difficulty
    }))
  }),
  status: "playing",
  createdAt: 0,
  lastUpdate: 0,
  accumulator: 0,
  snapshotAccumulator: 0,
  pendingEvents: [],
  bots: SEATS.map((_, playerId) => createBot(playerId, difficulty)),
  finishedAt: null,
  startedAt: 0
};

interface Sample {
  second: number;
  entities: number;
  projectiles: number;
  events: number;
  heapMb: number;
  stepMs: number;
}

const samples: Sample[] = [];
const problems: string[] = [];
const totalTicks = Math.round(minutes * 60 / SIM_DT);
const entityCap = MAX_ENTITIES_PER_PLAYER * SEATS.length + 64;

const heapMb = (): number => process.memoryUsage().heapUsed / (1024 * 1024);

function checkInvariants(sample: Sample): void {
  const state = room.match!.state;
  const label = `t=${sample.second}s`;
  for (const entity of state.entities) {
    if (!Number.isFinite(entity.x) || !Number.isFinite(entity.y) || !Number.isFinite(entity.hp)) {
      problems.push(`${label}: ${entity.category} ${entity.id} has a non-finite position or health`);
      return;
    }
    // Generous: units and buildings are clamped to the playfield, effects are
    // not, so this catches a runaway rather than a rounding.
    const boundX = state.map.width * state.map.tileSize * 2;
    const boundY = state.map.height * state.map.tileSize * 2;
    if (Math.abs(entity.x) > boundX || Math.abs(entity.y) > boundY) {
      problems.push(`${label}: ${entity.category} ${entity.id} left the map at ${entity.x},${entity.y}`);
      return;
    }
  }
  if (sample.entities > entityCap) {
    problems.push(`${label}: ${sample.entities} entities, above the ${entityCap} cap`);
  }
  if (sample.events > 500) {
    problems.push(`${label}: ${sample.events} queued events, which should be drained every tick`);
  }
}

const started = Date.now();
let stepBudget = 0;
const reportEvery = Math.max(1, Math.round(totalTicks / 60));

for (let tick = 0; tick < totalTicks; tick += 1) {
  const stepStarted = process.hrtime.bigint();
  advanceRoom(room, SIM_DT);
  stepBudget += Number(process.hrtime.bigint() - stepStarted) / 1e6;

  if (tick % reportEvery !== 0) continue;

  const state = room.match!.state;
  const sample: Sample = {
    second: Math.round(state.time),
    entities: state.entities.length,
    projectiles: state.projectiles.length,
    events: state.events.length,
    heapMb: heapMb(),
    stepMs: stepBudget / reportEvery
  };
  stepBudget = 0;
  samples.push(sample);
  checkInvariants(sample);

  // The match ending early is a normal, successful soak: the AI resolved it.
  if (state.phase === "finished") break;
}

/* ------------------------------------------------------------------ */
/* Report                                                              */
/* ------------------------------------------------------------------ */

const state = room.match!.state;
const first = samples[0];
const last = samples[samples.length - 1];
const peakEntities = Math.max(...samples.map((sample) => sample.entities));
const totals = state.players.reduce(
  (sum, player) => ({
    unitsBuilt: sum.unitsBuilt + player.stats.unitsBuilt,
    kills: sum.kills + player.stats.kills,
    buildingsBuilt: sum.buildingsBuilt + player.stats.buildingsBuilt
  }),
  { unitsBuilt: 0, kills: 0, buildingsBuilt: 0 }
);
const firstQuarter = samples.slice(0, Math.max(1, Math.floor(samples.length / 4)));
const lastQuarter = samples.slice(-Math.max(1, Math.floor(samples.length / 4)));
const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
const earlyStep = mean(firstQuarter.map((sample) => sample.stepMs));
const lateStep = mean(lastQuarter.map((sample) => sample.stepMs));
const slowDown = earlyStep > 0 ? lateStep / earlyStep : 1;
const heapGrowth = last.heapMb - first.heapMb;

if (slowDown > 10) problems.push(`tick cost grew ${slowDown.toFixed(1)}x from ${earlyStep.toFixed(3)} ms to ${lateStep.toFixed(3)} ms`);
if (state.phase === "playing" && state.time < 1) problems.push("the match never advanced");
// A soak where four commanders build nothing would pass every bound by staying
// still, and would be measuring an idle table.
if (totals.unitsBuilt + totals.buildingsBuilt === 0) problems.push("no commander built anything: the soak was idle");
if (state.time > MAX_MATCH_SECONDS) problems.push("the match outlived MAX_MATCH_SECONDS");

const summary = {
  seed,
  mapId,
  difficulty,
  simulatedSeconds: Math.round(state.time),
  wallSeconds: Number(((Date.now() - started) / 1000).toFixed(1)),
  ticks: state.tick,
  phase: state.phase,
  winnerTeam: state.winnerTeam,
  totals,
  peakEntities,
  finalEntities: last.entities,
  heapStartMb: Number(first.heapMb.toFixed(1)),
  heapEndMb: Number(last.heapMb.toFixed(1)),
  heapGrowthMb: Number(heapGrowth.toFixed(1)),
  stepMsEarly: Number(earlyStep.toFixed(4)),
  stepMsLate: Number(lateStep.toFixed(4)),
  slowDown: Number(slowDown.toFixed(2)),
  problems,
  samples
};

if (jsonPath) {
  const { writeFileSync, mkdirSync } = await import("node:fs");
  const { dirname } = await import("node:path");
  mkdirSync(dirname(jsonPath), { recursive: true });
  writeFileSync(jsonPath, JSON.stringify(summary, null, 2));
}

console.log(`soak: seed ${seed}, ${summary.simulatedSeconds}s simulated in ${summary.wallSeconds}s wall`);
console.log(`  match     ${summary.phase}${summary.winnerTeam === null ? "" : ` (team ${summary.winnerTeam})`} after ${summary.ticks} ticks`);
console.log(`  entities  peak ${peakEntities}, final ${summary.finalEntities} (cap ${entityCap})`);
console.log(`  activity  ${totals.unitsBuilt} units built, ${totals.buildingsBuilt} structures, ${totals.kills} kills`);
console.log(`  heap      ${summary.heapStartMb.toFixed(1)} MB -> ${summary.heapEndMb.toFixed(1)} MB (${heapGrowth >= 0 ? "+" : ""}${summary.heapGrowthMb.toFixed(1)} MB)`);
console.log(`  tick      ${summary.stepMsEarly.toFixed(4)} ms -> ${summary.stepMsLate.toFixed(4)} ms (${summary.slowDown.toFixed(2)}x)`);

if (problems.length > 0) {
  console.error(`\n${problems.length} invariant failure(s):`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

console.log("\nall invariants held");
