import { describe, expect, it } from "vitest";
import { createBot, thinkAndEnqueue } from "../../src/game/ai";
import { validateCommand } from "../../src/game/commands";
import { createMatch, stepMatch } from "../../src/game/match";
import { SIM_HZ } from "../../src/game/constants";

function skirmish(difficulty: "easy" | "normal" | "hard" = "normal") {
  const match = createMatch({
    seed: 1313,
    mapId: "dust-basin",
    players: [
      { name: "Commander" },
      { name: "Marshal AI", isBot: true, difficulty }
    ]
  });
  const bot = createBot(1, difficulty);
  return { match, bot };
}

describe("skirmish AI", () => {
  it("only emits orders that the shared validator accepts", () => {
    const { match, bot } = skirmish();
    let emitted = 0;
    for (let tick = 0; tick < SIM_HZ * 20; tick += 1) {
      const before = match.state.commandQueue.length;
      thinkAndEnqueue(match.state, bot);
      emitted += match.state.commandQueue.length - before;
      const queued = match.state.commandQueue.splice(0);
      for (const command of queued) {
        expect(command.playerId).toBe(1);
        // The think pass reserves credits across a batch, so every emitted
        // order must still validate against the state it will drain into —
        // otherwise each batch double-spend surfaces as a rejection alert.
        expect(validateCommand(match.state, command)).toBeNull();
        match.state.commandQueue.push(command);
      }
      stepMatch(match);
    }
    expect(emitted).toBeGreaterThan(0);
  });

  it("expands, produces an army and attacks on normal difficulty", () => {
    const { match, bot } = skirmish("normal");
    for (let tick = 0; tick < SIM_HZ * 120; tick += 1) {
      thinkAndEnqueue(match.state, bot);
      stepMatch(match);
    }

    const botPlayer = match.state.players[1];
    expect(botPlayer.alive).toBe(true);
    expect(botPlayer.stats.unitsBuilt).toBeGreaterThan(3);
    expect(botPlayer.stats.buildingsBuilt).toBeGreaterThan(1);
    expect(botPlayer.credits).toBeGreaterThanOrEqual(0);
    expect(match.state.tick).toBe(SIM_HZ * 120);

    const extractors = match.state.entities.filter(
      (entity) => entity.ownerId === 1 && entity.category === "building" && entity.kind === "extractor"
    );
    expect(extractors.length).toBeGreaterThan(0);

    const combatUnits = match.state.entities.filter(
      (entity) => entity.ownerId === 1 && entity.category === "unit" && entity.kind !== "builder" && entity.kind !== "scout"
    );
    expect(combatUnits.length).toBeGreaterThan(1);
    expect(bot.attacking || bot.lastAttackAt > 0 || combatUnits.length > 3).toBe(true);
  });

  it("scales aggression with difficulty", () => {
    const easy = skirmish("easy");
    const hard = skirmish("hard");
    for (const game of [easy, hard]) {
      for (let tick = 0; tick < SIM_HZ * 60; tick += 1) {
        thinkAndEnqueue(game.match.state, game.bot);
        stepMatch(game.match);
      }
    }
    expect(hard.match.state.players[1].stats.unitsBuilt).toBeGreaterThanOrEqual(
      easy.match.state.players[1].stats.unitsBuilt
    );
    expect(easy.match.state.players[1].stats.unitsBuilt).toBeGreaterThan(0);
    expect(hard.match.state.players[1].stats.buildingsBuilt).toBeGreaterThanOrEqual(
      easy.match.state.players[1].stats.buildingsBuilt
    );
  });
});
