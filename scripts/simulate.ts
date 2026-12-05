/**
 * Headless skirmish runner.
 *
 *   npx tsx scripts/simulate.ts [seed] [seconds] [easy|normal|hard]
 *
 * Runs two bot commanders through the real simulation and prints a summary.
 * Handy for balance sweeps and for verifying that AI matches actually resolve.
 */
import { createMatch, stepMatch } from "../src/game/match";
import { createBot, thinkAndEnqueue } from "../src/game/ai";
import { SIM_DT } from "../src/game/constants";
import type { BotDifficulty } from "../src/game/types";

const seed = Number(process.argv[2] ?? 20261205);
const seconds = Number(process.argv[3] ?? 600);
const difficulty = (process.argv[4] as BotDifficulty) ?? "normal";

const match = createMatch({
  seed,
  mapId: "dust-basin",
  players: [
    { name: "Crimson AI", team: 0, isBot: true, difficulty },
    { name: "Azure AI", team: 1, isBot: true, difficulty }
  ]
});

const bots = [
  createBot(0, difficulty),
  createBot(1, difficulty)
];

let nextReport = 30;
while (match.state.time < seconds && match.state.phase === "playing") {
  for (const bot of bots) thinkAndEnqueue(match.state, bot);
  stepMatch(match, SIM_DT);
  if (match.state.time >= nextReport) {
    const s = match.state;
    const units = s.entities.filter((e) => e.category === "unit").length;
    const buildings = s.entities.filter((e) => e.category === "building").length;
    const lines = s.players.map((p) => {
      const owned = s.entities.filter((e) => e.ownerId === p.id);
      return `${p.name}: $${Math.round(p.credits)} (${Math.round(p.income)}/s) units=${owned.filter((e) => e.category === "unit").length} bld=${owned.filter((e) => e.category === "building").length} kills=${p.stats.kills} built=${p.stats.unitsBuilt}`;
    });
    console.log(`t=${Math.round(s.time)}s entities=${s.entities.length} units=${units} bld=${buildings}\n  ${lines.join("\n  ")}`);
    nextReport += 30;
  }
}

const state = match.state;
console.log("---- result ----");
console.log(`seed=${seed} time=${state.time.toFixed(1)} phase=${state.phase} winner=${state.winnerTeam}`);
for (const player of state.players) {
  const owned = state.entities.filter((e) => e.ownerId === player.id);
  console.log(
    `${player.name} team=${player.team} credits=${Math.round(player.credits)} kills=${player.stats.kills} built=${player.stats.unitsBuilt} lost=${player.stats.unitsLost} creditsEarned=${Math.round(player.stats.creditsEarned)} remaining=${owned.length}`
  );
}
