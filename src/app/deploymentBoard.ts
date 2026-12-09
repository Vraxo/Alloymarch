import type { BotDifficulty, TeamId } from "../game/types";
import { DIFFICULTIES } from "./difficulties";
import { ALIGNMENT_ORDER, commanderColor, commanderNumber, opposingTeam, teamName } from "./commanderColors";
import { uiIcon, type UiIconKey } from "./uiIcons";

/**
 * Deployment table.
 *
 * A table of commanders rather than a grid of pads: one row per commander with
 * their spawn number (rendered in that pad's colour), their name, and their
 * alignment. Every row can be re-pointed at another pad or flipped to the other
 * alignment, and an AI commander can be added from the footer.
 *
 * The table is a view over whatever seat model the owner hands it, so skirmish
 * keeps a local Map of seats while the lobby mirrors server state — the same
 * widget, one implementation of the rules.
 */

export interface DeploymentSeat {
  slot: number;
  name: string;
  team: TeamId;
  kind: "player" | "bot" | "remote";
  /** Only meaningful in the lobby, where the server owns the ids. */
  playerId?: number;
}

export interface DeploymentAdapter {
  /** Current seats, in any order. */
  getSeats: () => DeploymentSeat[];
  /** True when this viewer may take a pad as their own start. */
  canTakeSlot: (slot: number) => boolean;
  takeSlot: (slot: number) => void;
  /** Slots still open for a new commander. */
  freeSlots: () => number[];
  canAddBot: () => boolean;
  addBot: (slot: number, team: TeamId, difficulty: BotDifficulty) => void;
  canRemoveSeat: (seat: DeploymentSeat) => boolean;
  removeSeat: (seat: DeploymentSeat) => void;
  /** Where a seat may be moved: team and pad edits. */
  canEditSeat: (seat: DeploymentSeat) => boolean;
  setSeat: (seat: DeploymentSeat, change: { team?: TeamId; slot?: number }) => void;
  /** Optional explanation shown under the table. */
  describe?: () => string;
  /**
   * Called after any edit the table itself initiated. Owners use it to refresh
   * anything else that depends on the seating (the skirmish briefing, for
   * example) without the table knowing what that is.
   */
  onChange?: () => void;
}

/** 1-based pad number, matching the colour palette. */
export function padNumber(slot: number): number {
  return commanderNumber(slot);
}

/** Table row order: alignment first (alphabetically), then pad number. */
function orderedSeats(seats: DeploymentSeat[]): DeploymentSeat[] {
  const rank = (team: TeamId): number => {
    const index = ALIGNMENT_ORDER.indexOf(team);
    return index === -1 ? ALIGNMENT_ORDER.length : index;
  };
  return [...seats].sort((a, b) => rank(a.team) - rank(b.team) || a.slot - b.slot);
}

/** How many pads the map offers. */
export const DEPLOYMENT_PADS = 4;

export function createDeploymentBoard(adapter: DeploymentAdapter): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "deploy-table-wrap";
  let difficulty: BotDifficulty = "normal";

  /** Apply an edit, tell the owner, then repaint. */
  const mutate = (apply: () => void): void => {
    apply();
    adapter.onChange?.();
    render();
  };

  const table = document.createElement("div");
  table.className = "deploy-table";
  table.setAttribute("role", "table");
  table.setAttribute("aria-label", "Commanders and deployment");

  const summary = document.createElement("p");
  summary.className = "deploy-summary";

  const footer = document.createElement("div");
  footer.className = "deploy-footer";

  const header = (): HTMLElement => {
    const row = document.createElement("div");
    row.className = "deploy-row deploy-head";
    row.setAttribute("role", "row");
    for (const [label, className] of [
      ["#", "deploy-cell-number"],
      ["COMMANDER", "deploy-cell-name"],
      ["ALLEGIANCE", "deploy-cell-team"],
      ["SPAWN", "deploy-cell-slot"],
      ["", "deploy-cell-actions"]
    ] as const) {
      const cell = document.createElement("span");
      cell.className = className;
      cell.setAttribute("role", "columnheader");
      cell.textContent = label;
      row.appendChild(cell);
    }
    return row;
  };

  const render = (): void => {
    const seats = orderedSeats(adapter.getSeats());
    const used = new Set(seats.map((seat) => seat.slot));
    table.replaceChildren(header());

    if (seats.length === 0) {
      const empty = document.createElement("p");
      empty.className = "deploy-empty";
      empty.textContent = "No commanders yet. Add an AI to open the deployment.";
      table.appendChild(empty);
    }

    for (const seat of seats) {
      const color = commanderColor(seat.slot);
      const row = document.createElement("div");
      row.className = `deploy-row kind-${seat.kind}`;
      row.setAttribute("role", "row");
      row.dataset.slot = String(seat.slot);
      row.dataset.team = String(seat.team);

      // The number is painted in that commander's colour, which is the same
      // colour their army wears on the battlefield.
      const number = document.createElement("span");
      number.className = "deploy-cell-number deploy-number";
      number.setAttribute("role", "cell");
      number.style.setProperty("--commander-color", color.css);
      number.style.setProperty("--commander-glow", color.cssGlow);
      number.textContent = String(padNumber(seat.slot));
      number.title = `${color.name} — spawn ${padNumber(seat.slot)}`;

      const name = document.createElement("span");
      name.className = "deploy-cell-name";
      name.setAttribute("role", "cell");
      name.append(document.createTextNode(seat.name));
      if (seat.kind === "player") name.append(badge("YOU", "deploy-badge is-you"));
      if (seat.kind === "remote") name.append(badge("HUMAN", "deploy-badge"));
      if (seat.kind === "bot") name.append(badge("AI", "deploy-badge is-ai"));

      const team = document.createElement("span");
      team.className = "deploy-cell-team";
      team.setAttribute("role", "cell");
      if (adapter.canEditSeat(seat)) {
        // A select rather than a button: it names both choices and stays a
        // single tap on touch.
        const select = document.createElement("select");
        select.className = "deploy-select deploy-team-select";
        select.setAttribute("aria-label", `Allegiance for ${seat.name}`);
        for (const value of ALIGNMENT_ORDER) {
          const option = document.createElement("option");
          option.value = String(value);
          option.textContent = teamName(value);
          if (value === seat.team) option.selected = true;
          select.appendChild(option);
        }
        select.dataset.team = String(seat.team);
        select.addEventListener("change", () => {
          mutate(() => adapter.setSeat(seat, { team: Number(select.value) as TeamId }));
        });
        team.appendChild(select);
      } else {
        team.append(teamName(seat.team));
      }

      const slot = document.createElement("span");
      slot.className = "deploy-cell-slot";
      slot.setAttribute("role", "cell");
      if (adapter.canEditSeat(seat)) {
        const select = document.createElement("select");
        select.className = "deploy-select deploy-slot-select";
        select.setAttribute("aria-label", `Spawn point for ${seat.name}`);
        for (let index = 0; index < DEPLOYMENT_PADS; index += 1) {
          const option = document.createElement("option");
          option.value = String(index);
          // Occupied pads are still listed but flagged, so the choice is explicit.
          const holder = seats.find((entry) => entry.slot === index && entry !== seat);
          option.textContent = `${padNumber(index)}${holder ? ` · ${holder.name}` : ""}`;
          if (index === seat.slot) option.selected = true;
          select.appendChild(option);
        }
        select.addEventListener("change", () => {
          mutate(() => adapter.setSeat(seat, { slot: Number(select.value) }));
        });
        slot.appendChild(select);
      } else {
        slot.textContent = String(padNumber(seat.slot));
      }

      const actions = document.createElement("span");
      actions.className = "deploy-cell-actions";
      actions.setAttribute("role", "cell");
      if (seat.kind !== "player" && adapter.canTakeSlot(seat.slot) === false && adapter.canAddBot()) {
        /* player row is shown read-only in the lobby */
      }
      if (seat.kind !== "player" && adapter.canTakeSlot(seat.slot)) {
        // Only shown when this viewer has no seat yet (the lobby spectator case
        // does not arise; skirmish always has one player row).
        actions.appendChild(iconOnly("flag", "Deploy here", () => mutate(() => adapter.takeSlot(seat.slot))));
      }
      if (adapter.canRemoveSeat(seat)) {
        actions.appendChild(
          iconOnly("trash", `Remove ${seat.name}`, () => mutate(() => adapter.removeSeat(seat)))
        );
      }
      row.append(number, name, team, slot, actions);
      table.appendChild(row);
    }

    // ---- footer: add an AI, and take an open pad as your own start ----------
    footer.replaceChildren();
    const free = adapter.freeSlots();
    if (adapter.canAddBot() && free.length > 0) {
      const difficultySelect = document.createElement("select");
      difficultySelect.className = "deploy-select deploy-difficulty";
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
      footer.append(difficultySelect, actionButton("secondary-button", "plus", "ADD AI", () => {
        const seatsNow = adapter.getSeats();
        const slot = adapter.freeSlots()[0];
        if (slot === undefined) return;
        // Default the new commander to whichever alignment has fewer seats, so
        // adding one AI to a lone player immediately makes a legal 1v1.
        const counts = ALIGNMENT_ORDER.map((team) => seatsNow.filter((seat) => seat.team === team).length);
        const team = counts[0] <= counts[1] ? ALIGNMENT_ORDER[0] : ALIGNMENT_ORDER[1];
        mutate(() => adapter.addBot(slot, team, difficulty));
      }));
    }

    const freeForViewer = free.filter((slot) => adapter.canTakeSlot(slot));
    if (freeForViewer.length > 0) {
      footer.appendChild(
        actionButton("primary-button", "flag", `DEPLOY ME AT ${padNumber(freeForViewer[0])}`, () =>
          mutate(() => adapter.takeSlot(freeForViewer[0]))
        )
      );
    }

    const line = adapter.describe?.();
    summary.textContent = line ?? "";
    summary.classList.toggle("is-empty", !line);
    void used;
  };

  wrap.append(table, footer, summary);
  render();
  // Owners repaint the table after external changes (a lobby message arrives,
  // for example) without rebuilding the widget.
  (wrap as unknown as { refresh: () => void }).refresh = render;
  return wrap;
}

/** Repaint a table previously returned by `createDeploymentBoard`. */
export function refreshDeploymentBoard(board: HTMLElement): void {
  (board as unknown as { refresh?: () => void }).refresh?.();
}

/** "2 vs 1" plus a reminder when the seating cannot start. */
export function describeSeats(seats: DeploymentSeat[]): string {
  const counts = ALIGNMENT_ORDER.map((team) => seats.filter((seat) => seat.team === team).length);
  const label = ALIGNMENT_ORDER.map((team, index) => `${teamName(team)} ${counts[index]}`).join(" · ");
  if (seats.length < 2) return `${label} — add at least one opponent.`;
  if (counts.some((count) => count === 0)) return `${label} — both allegiances need a commander.`;
  return `${label} · ${seats.length} of ${DEPLOYMENT_PADS} spawns in use`;
}

/**
 * Whether a match can be launched from this seating, or why not. Prose for the
 * skirmish form; the lobby gets the same answer from the server's `canStart`.
 */
export function deploymentProblem(seats: DeploymentSeat[]): string | null {
  const counts = ALIGNMENT_ORDER.map((team) => seats.filter((seat) => seat.team === team).length);
  if (counts.some((count) => count === 0)) {
    return `Both allegiances need a commander. ${teamName(ALIGNMENT_ORDER[0])} has ${counts[0]}, ${teamName(ALIGNMENT_ORDER[1])} has ${counts[1]}.`;
  }
  if (seats.length < 2) return "Add at least one opponent before deploying.";
  if (new Set(seats.map((seat) => seat.slot)).size !== seats.length) return "Two commanders cannot share a spawn point.";
  return null;
}

/** Which alignment should get the next commander: the one with fewer seats. */
export function nextTeam(seats: DeploymentSeat[]): TeamId {
  const counts = ALIGNMENT_ORDER.map((team) => seats.filter((seat) => seat.team === team).length);
  return counts[0] <= counts[1] ? ALIGNMENT_ORDER[0] : ALIGNMENT_ORDER[1];
}

/** The other alignment, re-exported for callers that only import from here. */
export { opposingTeam };

function badge(text: string, className: string): HTMLElement {
  const node = document.createElement("span");
  node.className = className;
  node.textContent = text;
  return node;
}

function iconOnly(icon: UiIconKey, label: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ghost-button deploy-icon-button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.append(uiIcon(icon, "btn-icon"));
  button.addEventListener("click", onClick);
  return button;
}

function actionButton(className: string, icon: UiIconKey, label: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `${className} deploy-action`;
  button.append(uiIcon(icon, "btn-icon"), Object.assign(document.createElement("span"), { className: "btn-label", textContent: label }));
  button.addEventListener("click", onClick);
  return button;
}
