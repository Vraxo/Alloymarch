/**
 * Lobby seating rules, shared by the browser and the authoritative server so a
 * room can never drift into a layout the host could not have made.
 *
 * A seat is a (team, spawnSlot) pair. Spawn slots are the four deployment pads
 * baked into every generated map; a team may hold one or two of them. A match
 * needs at least one opponent, but nothing forces every slot to be filled — a
 * 2v1 on a four-pad map is a legal game.
 */

/** Deployment slots available on every map. Mirrors `SPAWN_SLOTS` in game/map. */
export const SPAWN_SLOTS = 4;

/** Teams are green (0) and rust (1). */
export const TEAM_IDS = [0, 1] as const;

/** Slots that belong to each team when the host has not chosen anything. */
const DEFAULT_SLOTS_BY_TEAM: readonly (readonly number[])[] = [
  [0, 2],
  [1, 3]
];

export interface SeatAssignment {
  team: 0 | 1;
  spawnSlot: number;
}

/** Normalise anything the wire hands us into a legal team index. */
export function normalizeTeam(team: unknown, fallback: 0 | 1 = 0): 0 | 1 {
  return team === 1 ? 1 : team === 0 ? 0 : fallback;
}

/** First deployment slot on `team` that is still free, or null when full. */
export function firstFreeSlot(team: 0 | 1, taken: Iterable<number>): number | null {
  const used = new Set(taken);
  for (const slot of DEFAULT_SLOTS_BY_TEAM[team]) {
    if (!used.has(slot)) return slot;
  }
  return null;
}

/**
 * Pick a seat for a joining player: the team with fewer seats, then that team's
 * first free slot. Returns null when every slot on the map is occupied.
 */
export function nextSeat(seats: readonly SeatAssignment[]): SeatAssignment | null {
  const taken = seats.map((seat) => seat.spawnSlot);
  const counts = [0, 0];
  for (const seat of seats) counts[seat.team] += 1;
  const order: (0 | 1)[] = counts[0] <= counts[1] ? [0, 1] : [1, 0];
  for (const team of order) {
    const slot = firstFreeSlot(team, taken);
    if (slot !== null) return { team, spawnSlot: slot };
  }
  return null;
}

/**
 * Whether the current seating can start a match. Every seat needs a unique
 * slot, and both teams must be represented so nobody plays a solo game.
 */
export function seatingProblem(seats: readonly SeatAssignment[]): string | null {
  if (seats.length < 2) return "A match needs at least two commanders.";
  const used = new Set<number>();
  for (const seat of seats) {
    if (seat.spawnSlot < 0 || seat.spawnSlot >= SPAWN_SLOTS) return "That deployment slot does not exist.";
    if (used.has(seat.spawnSlot)) return "Two commanders cannot share a deployment slot.";
    used.add(seat.spawnSlot);
  }
  if (seats.length > SPAWN_SLOTS) return "There are only four deployment pads.";
  if (!new Set(seats.map((seat) => seat.team)).has(0) && seats.length >= 2) return "Both teams need at least one commander.";
  const teams = new Set(seats.map((seat) => seat.team));
  if (!teams.has(0) || !teams.has(1)) return "Both teams need at least one commander.";
  return null;
}

/** How the seats read in the lobby: "2 vs 2", "1 vs 2", and so on. */
export function seatingLabel(seats: readonly SeatAssignment[]): string {
  const counts = [0, 0];
  for (const seat of seats) counts[seat.team] += 1;
  return `${counts[0]} vs ${counts[1]}`;
}
