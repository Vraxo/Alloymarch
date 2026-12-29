import { clear, el } from "./dom";

/**
 * Modal overlays: the dimmed full-screen panel the pause menu, the results screen
 * and any confirmation dialog are built from.
 *
 * Three call sites hand-assembled the same thing — unhide the overlay, empty it,
 * make a `modal-panel`, write a tag/title/copy trio, append a row of buttons, and
 * optionally turn the dimmed backdrop into "dismiss". Duplicating that is how the
 * copies diverge: the results screen has no backdrop handler, the pause menu needs
 * one that must *not* fire when a click lands on a slider, and a fourth modal added
 * the same way would have to rediscover that detail on its own.
 */

const HIDDEN = "hidden";

export interface ModalAction {
  label: string;
  /** Button classes, e.g. `"primary-button"`. */
  className: string;
  onClick: () => void;
  /** Extra `data-*` hooks, used by tests and by the HUD's own hit-testing. */
  dataset?: Record<string, string>;
  /** Disable the button, e.g. an action that is unavailable online. */
  disabled?: boolean;
  title?: string;
}

export interface ModalSpec {
  /** Classes on the panel itself, e.g. `"pause-panel"`. */
  className?: string;
  /** Small uppercase line above the title. */
  tag: string;
  title: string;
  /** Modifiers on the title, e.g. `"victory"` / `"defeat"`. */
  titleClass?: string;
  /** One line of state under the title. */
  copy?: string;
  /** Anything between the copy and the buttons. */
  content?: HTMLElement[];
  actions?: ModalAction[];
  /**
   * `"list"` is a plain vertical stack of full-width buttons (`.pause-actions`);
   * `"stack"` is the shared footer row (`.modal-actions modal-actions-stacked`).
   */
  actionLayout?: "list" | "stack";
  /**
   * Dismiss by clicking the dimmed field outside the panel.
   *
   * Only a click that actually lands on the overlay counts, so dragging a volume
   * slider and releasing outside its track never closes the menu.
   */
  onBackdrop?: () => void;
}

/**
 * Replace the overlay's contents with a modal and reveal it.
 *
 * Always rebuilds: a pause menu shows state (which buttons exist, what a toggle is
 * set to), and re-rendering the whole panel is what keeps that state honest without
 * anyone having to remember which nodes to patch.
 */
export function showModal(overlay: HTMLElement, spec: ModalSpec): void {
  overlay.classList.remove(HIDDEN);
  clear(overlay);
  const panel = el("div", `modal-panel${spec.className ? ` ${spec.className}` : ""}`);
  panel.append(el("div", "modal-tag", spec.tag), el("h2", `modal-title${spec.titleClass ? ` ${spec.titleClass}` : ""}`, spec.title));
  if (spec.copy) panel.append(el("p", "modal-copy modal-copy-quiet", spec.copy));
  if (spec.content) panel.append(...spec.content);

  if (spec.actions?.length) {
    const list = el(
      "div",
      spec.actionLayout === "list" ? "pause-actions" : "modal-actions modal-actions-stacked"
    );
    for (const action of spec.actions) {
      const button = el("button", action.className, action.label);
      button.type = "button";
      if (action.disabled) button.disabled = true;
      if (action.title) button.title = action.title;
      if (action.dataset) for (const [key, value] of Object.entries(action.dataset)) button.dataset[key] = value;
      button.addEventListener("click", action.onClick);
      list.appendChild(button);
    }
    panel.appendChild(list);
  }

  overlay.appendChild(panel);
  overlay.onclick = spec.onBackdrop
    ? (event) => {
        if (event.target !== overlay) return;
        event.stopPropagation();
        spec.onBackdrop?.();
      }
    : null;
}

/** Hide an overlay and drop its backdrop handler, so a closed modal is inert. */
export function hideModal(overlay: HTMLElement): void {
  overlay.classList.add(HIDDEN);
  overlay.onclick = null;
}
