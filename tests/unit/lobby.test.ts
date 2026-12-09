import { describe, expect, it } from "vitest";
import {
  firstFreeSlot,
  nextSeat,
  normalizeTeam,
  seatingLabel,
  seatingProblem,
  SPAWN_SLOTS
} from "../../src/multiplayer/lobby";

describe("lobby seating", () => {
  it("fills green before rust, then alternates onto free pads", () => {
    const seats: { team: 0 | 1; spawnSlot: number }[] = [];
    const picks = [];
    for (let index = 0; index < SPAWN_SLOTS; index += 1) {
      const seat = nextSeat(seats);
      expect(seat).not.toBeNull();
      seats.push(seat!);
      picks.push(seat!);
    }
    // Two per team, and no pad is used twice.
    expect(picks.filter((seat) => seat.team === 0)).toHaveLength(2);
    expect(picks.filter((seat) => seat.team === 1)).toHaveLength(2);
    expect(new Set(picks.map((seat) => seat.spawnSlot)).size).toBe(SPAWN_SLOTS);
    // A fifth commander has nowhere to sit.
    expect(nextSeat(seats)).toBeNull();
  });

  it("hands a second green commander the other green pad, not a rust one", () => {
    const first = nextSeat([]);
    const second = nextSeat([first!]);
    expect(first).toEqual({ team: 0, spawnSlot: 0 });
    expect(second).toEqual({ team: 1, spawnSlot: 1 });
    // With one seat on each team, green is below rust again.
    const third = nextSeat([{ team: 0, spawnSlot: 0 }, { team: 1, spawnSlot: 1 }]);
    expect(third).toEqual({ team: 0, spawnSlot: 2 });
  });

  it("refuses seats that would leave a team empty", () => {
    expect(seatingProblem([{ team: 0, spawnSlot: 0 }])).toMatch(/two commanders/i);
    expect(seatingProblem([
      { team: 0, spawnSlot: 0 },
      { team: 0, spawnSlot: 2 }
    ])).toMatch(/both teams/i);
  });

  it("refuses two commanders on one pad", () => {
    expect(seatingProblem([
      { team: 0, spawnSlot: 1 },
      { team: 1, spawnSlot: 1 }
    ])).toMatch(/share a deployment slot/i);
  });

  it("accepts asymmetric and fewer-than-full deployments", () => {
    expect(seatingProblem([
      { team: 0, spawnSlot: 0 },
      { team: 1, spawnSlot: 1 }
    ])).toBeNull();
    // 1 versus 2 is legal on a four-pad map.
    expect(seatingProblem([
      { team: 0, spawnSlot: 0 },
      { team: 1, spawnSlot: 1 },
      { team: 1, spawnSlot: 3 }
    ])).toBeNull();
    // So is a full 2v2.
    expect(seatingProblem([
      { team: 0, spawnSlot: 0 },
      { team: 0, spawnSlot: 2 },
      { team: 1, spawnSlot: 1 },
      { team: 1, spawnSlot: 3 }
    ])).toBeNull();
  });

  it("labels the seating for the lobby summary", () => {
    expect(seatingLabel([
      { team: 0, spawnSlot: 0 },
      { team: 1, spawnSlot: 1 },
      { team: 1, spawnSlot: 3 }
    ])).toBe("1 vs 2");
  });

  it("only knows two teams and reports free pads per team", () => {
    expect(normalizeTeam(1)).toBe(1);
    expect(normalizeTeam("rust")).toBe(0);
    expect(normalizeTeam(undefined, 1)).toBe(1);
    expect(firstFreeSlot(0, [])).toBe(0);
    expect(firstFreeSlot(0, [0])).toBe(2);
    expect(firstFreeSlot(1, [1, 3])).toBeNull();
  });
});
