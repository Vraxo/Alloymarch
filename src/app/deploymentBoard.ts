import { DIFFICULTIES } from "./difficulties";
import { uiIcon, type UiIconKey } from "./uiIcons";
import type { BotDifficulty } from "../game/types";

/**
 * Deployment board: the four-pad seating widget shared by skirmish and the
 * multiplayer lobby.
 *
 * The pads are laid out the way the map is: two columns of two. The left column
 * is green (team 0) and the right column is rust (team 1) by default, which is
 * exactly how the generated terrain pairs the corners up. A host can override
 * a pad's alignment, and nobody is forced to fill every pad — a 2v1 on four
 * pads is a legal deployment.
 */

export interface DeploymentSeat {
  slot: number;
  name: string;
  team: 0 | 1;
  kind: "player" | "bot" | "remote";
  /** Only used by the lobby, where the server owns the ids. */
  playerId?: number;
}

/** Pad layout as it appears on the map: slot -> grid cell. */
export const PAD_ORDER = [2, 1, 0, 3] as const;

const PAD_LABELS: Record<number, string> = {
  2: "NORTH-WEST",
  1: "NORTH-EAST",
  0: "SOUTH-WEST",
  3: "SOUTH-EAST"
};

export interface DeploymentAdapter {
  /** Current seats, in any order. */
  getSeats: () => DeploymentSeat[];
  /** Slots this viewer may take as their own start. */
  canTakeSlot: (slot: number) => boolean;
  takeSlot: (slot: number) => void;
  /** Slots where an AI may still be placed (host only). */
  canAddBot: () => boolean;
  addBot: (slot: number, team: 0 | 1, difficulty: BotDifficulty) => void;
  canRemoveSeat: (seat: DeploymentSeat) => boolean;
  removeSeat: (seat: DeploymentSeat) => void;
  canSetTeam: (seat: DeploymentSeat) => boolean;
  setTeam: (seat: DeploymentSeat, team: 0 | 1) => void;
  /** Optional line under the board, e.g. "2 vs 1". */
  describe?: () => string;
}

function padName(seat: DeploymentSeat | undefined): string {
  if (!seat) return "OPEN";
  return seat.name.toUpperCase();
}

export function createDeploymentBoard(adapter: DeploymentAdapter): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "deploy-board-wrap";
  let selected: number | null = null;
  let difficulty: BotDifficulty = "normal";

  const board = document.createElement("div");
  board.className = "deploy-board";
  board.setAttribute("role", "group");
  board.setAttribute("aria-label", "Deployment pads");

  const toolbar = document.createElement("div");
  toolbar.className = "deploy-toolbar";

  const summary = document.createElement("div");
  summary.className = "deploy-summary";

  const render = (): void => {
    const seats = adapter.getSeats();
    const bySlot = new Map<number, DeploymentSeat>();
    for (const seat of seats) bySlot.set(seat.slot, seat);

    board.replaceChildren();
    for (const slot of PAD_ORDER) {
      const seat = bySlot.get(slot);
      const pad = document.createElement("button");
      pad.type = "button";
      pad.className = "deploy-pad";
      pad.dataset.slot = String(slot);
      if (seat) pad.classList.add(seat.kind === "player" ? "is-player" : "is-occupied", `team-${seat.team}`);
      else pad.classList.add("is-empty", "team-default");
      if (selected === slot) pad.classList.add("is-selected");

      const head = document.createElement("span");
      head.className = "deploy-pad-head";
      head.replaceChildren(
        Object.assign(document.createElement("span"), { className: "deploy-pad-slot", textContent: PAD_LABELS[slot] }),
        Object.assign(document.createElement("span"), {
          className: `deploy-pad-owner ${seat ? `kind-${seat.kind}` : "kind-open"}`,
          textContent: seat ? (seat.kind === "player" ? "YOU" : seat.kind === "bot" ? "AI" : "HUMAN") : "EMPTY"
        })
      );

      const name = Object.assign(document.createElement("span"), {
        className: "deploy-pad-name",
        textContent: padName(seat)
      });
      const team = Object.assign(document.createElement("span"), {
        className: "deploy-pad-team",
        textContent: seat ? (seat.team === 0 ? "GREEN" : "RUST") : "—"
      });

      pad.append(head, name, team);
      pad.addEventListener("click", () => {
        // A tap on an occupied pad selects its seat so the toolbar can offer
        // team and removal actions; tapping empty ground just picks the pad.
        selected = selected === slot ? null : slot;
        render();
      });
      board.appendChild(pad);
    }

    toolbar.replaceChildren();

    // A selected pad resolves to whatever seat is on it. Empty pads are `null`,
    // not `undefined`, so "is there a seat here" must be checked by slot.
    const seatAtSelection = selected === null ? null : bySlot.get(selected) ?? null;

    if (selected === null) {
      toolbar.append(
        Object.assign(document.createElement("span"), {
          className: "deploy-hint",
          textContent: "Select a pad to place a commander."
        })
      );
    } else if (!seatAtSelection && adapter.canTakeSlot(selected)) {
      toolbar.append(
        actionButton("primary-button", "flag", "DEPLOY ME HERE", () => {
          adapter.takeSlot(selected!);
          selected = null;
          render();
        })
      );
    }

    if (adapter.canAddBot()) {
      const difficultySelect = document.createElement("select");
      difficultySelect.className = "text-input deploy-difficulty";
      difficultySelect.setAttribute("aria-label", "AI difficulty");
      for (const entry of DIFFICULTIES) {
        const option = document.createElement("option");
        option.value = entry.id;
        option.textContent = entry.name;
        if (entry.id === difficulty) option.selected = true;
        difficultySelect.appendChild(option);
      }
      difficultySelect.addEventListener("change", () => {
        difficulty = difficultySelect.value as BotDifficulty;
      });

      const targetSlot = selected !== null && !seatAtSelection ? selected : null;
      const place = actionButton(
        "secondary-button",
        "bot",
        targetSlot === null ? "ADD AI" : "ADD AI HERE",
        () => {
          const seatsNow = adapter.getSeats();
          const slot = targetSlot ?? [0, 1, 2, 3].find((entry) => !seatsNow.some((seat) => seat.slot === entry));
          if (slot === undefined) return;
          // Default an AI to the colour of the column it lands in, so adding a
          // bot immediately makes a legal 1v1 without extra clicks.
          const team: 0 | 1 = slot === 0 || slot === 2 ? 0 : 1;
          adapter.addBot(slot, team, difficulty);
          selected = null;
          render();
        }
      );
      toolbar.append(difficultySelect, place);
    }

    if (seatAtSelection && adapter.canSetTeam(seatAtSelection)) {
      const other: 0 | 1 = seatAtSelection.team === 0 ? 1 : 0;
      toolbar.append(actionButton("ghost-button", "swap", `SWITCH TO ${other === 0 ? "GREEN" : "RUST"}`, () => {
        adapter.setTeam(seatAtSelection, other);
        render();
      }));
    }

    if (seatAtSelection && adapter.canRemoveSeat(seatAtSelection)) {
      toolbar.append(
        actionButton("ghost-button", "trash", "REMOVE", () => {
          adapter.removeSeat(seatAtSelection);
          selected = null;
          render();
        })
      );
    }

    const line = adapter.describe?.();
    summary.textContent = line ?? "";
    summary.classList.toggle("is-empty", !line);
  };

  wrap.append(board, toolbar, summary);
  render();
  // Expose a repaint hook so the owning screen can refresh after external
  // changes (a lobby message, for example) without rebuilding the widget.
  (wrap as unknown as { refresh: () => void }).refresh = render;
  return wrap;
}

function actionButton(className: string, icon: UiIconKey, label: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `${className} deploy-action`;
  button.append(uiIcon(icon, "btn-icon"), Object.assign(document.createElement("span"), { className: "btn-label", textContent: label }));
  button.addEventListener("click", onClick);
  return button;
}

/** Refresh a board previously returned by `createDeploymentBoard`. */
export function refreshDeploymentBoard(board: HTMLElement): void {
  (board as unknown as { refresh?: () => void }).refresh?.();
}

/** "2 vs 1" plus a reminder when the seating cannot start. */
export function describeSeats(seats: DeploymentSeat[]): string {
  const green = seats.filter((seat) => seat.team === 0).length;
  const rust = seats.filter((seat) => seat.team === 1).length;
  if (seats.length < 2) return `${green} vs ${rust} — add at least one opponent.`;
  if (green === 0 || rust === 0) return `${green} vs ${rust} — both teams need a commander.`;
  return `${green} vs ${rust} · ${seats.length} of 4 pads in use`;
}

/**
 * Whether a local skirmish can be launched, or why not. Separate from
 * `describeSeats` because that one is prose for the board summary.
 */
export function deploymentProblem(seats: DeploymentSeat[]): string | null {
  const green = seats.filter((seat) => seat.team === 0).length;
  const rust = seats.filter((seat) => seat.team === 1).length;
  // Report the missing side first: with one seat left the useful message is
  // "you need an opponent", not "both teams need a commander".
  if (green === 0 || rust === 0) return "Both teams need at least one commander.";
  if (seats.length < 2) return "Add at least one opponent before deploying.";
  if (seats.filter((seat) => seat.kind === "player").length === 0) return "Pick a pad for yourself.";
  return null;
}
