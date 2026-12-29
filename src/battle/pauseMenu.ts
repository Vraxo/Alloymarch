import { hideModal, showModal, type ModalAction } from "../app/modalPanel";
import { toggleRow, volumeRow } from "../app/settingsControls";
import { isEdgeScrollEnabled, setEdgeScrollEnabled } from "../app/preferences";
import { saveMouseScheme, type MouseScheme } from "../app/controlSettings";
import type { AudioSettings } from "../audio/audioSettings";
import { el } from "../app/dom";

/**
 * The in-battle pause menu, including the settings screen reached from it.
 *
 * It used to be four methods and three fields inside `Hud`, which is a per-frame
 * class: its job is to diff a match snapshot into the DOM. The pause menu has the
 * opposite lifetime — it appears when the simulation is stopped and rebuilds itself
 * from user preferences, never from the view — and keeping it in the HUD meant the
 * HUD owned state (which screen is showing, the mouse scheme, the stored online flag)
 * that no other part of it reads.
 */
export interface PauseMenuCallbacks {
  /** Resume, and let the controller hide this overlay. */
  onTogglePause(): void;
  onRestart(): void;
  onExit(): void;
  onSurrender(): void;
  onToggleFullscreen(): void;
  getAudioSettings(): AudioSettings;
  setAudioSettings(settings: AudioSettings): void;
  /**
   * Control preferences changed, so any copy of them on screen is stale. The HUD
   * relabels its own hint lines through this.
   */
  onControlSettingsChanged?: () => void;
  /** The mouse scheme lives with the HUD's input layer; the menu edits it. */
  mouseScheme(): MouseScheme;
  setMouseScheme(scheme: MouseScheme): void;
}

export class PauseMenu {
  readonly element: HTMLElement;
  /** True while the settings screen, rather than the pause list, is showing. */
  private settingsVisible = false;
  private options: { online: boolean } | null = null;

  constructor(private readonly callbacks: PauseMenuCallbacks) {
    this.element = el("div", "overlay-screen hidden");
  }

  /** Escape during a match opens this; it is also how the commander reaches settings. */
  show(options: { online: boolean }): void {
    this.options = options;
    this.renderList();
  }

  /**
   * Re-render the pause list from the options last shown.
   *
   * Used by the settings screen's BACK button and by the HUD's own resume paths, so
   * that returning to the menu always shows the online state of the live match rather
   * than whatever was passed when it first opened.
   */
  reopen(): void {
    if (!this.options) return;
    this.show(this.options);
  }

  hide(): void {
    hideModal(this.element);
    this.settingsVisible = false;
  }

  /**
   * The settings screen replaces the pause panel in place, so Escape still resumes
   * the match from either one.
   */
  showSettings(): void {
    if (!this.options) return;
    this.settingsVisible = true;
    showModal(this.element, {
      className: "pause-panel",
      tag: "SETTINGS",
      title: "FIELD CONFIGURATION",
      copy: "Changes apply immediately and are stored on this device.",
      content: [this.settingsSection()],
      actions: [
        {
          label: "BACK",
          className: "primary-button",
          dataset: { action: "pause-back" },
          onClick: () => this.reopen()
        }
      ],
      // From the settings screen the backdrop closes the whole menu; which one the
      // commander was on hardly matters, and resuming is the friendlier outcome.
      onBackdrop: () => this.callbacks.onTogglePause()
    });
  }

  private renderList(): void {
    const options = this.options;
    if (!options) return;
    this.settingsVisible = false;
    // A plain vertical list: one full-width button per action, in the order a
    // commander actually reaches for them. Settings still live on their own screen,
    // because a pause menu is a list of things to do, not a slider wall.
    const actions: ModalAction[] = [
      {
        // The controller owns pause state and hides the overlay.
        label: options.online ? "RETURN TO BATTLE" : "RESUME",
        className: "primary-button",
        onClick: () => this.callbacks.onTogglePause()
      },
      {
        label: "SETTINGS",
        className: "ghost-button",
        dataset: { action: "pause-settings" },
        onClick: () => this.showSettings()
      }
    ];
    if (!options.online) {
      actions.push({ label: "RESTART SKIRMISH", className: "ghost-button", onClick: () => this.callbacks.onRestart() });
    }
    actions.push({ label: "ABANDON MISSION", className: "ghost-button", onClick: () => this.callbacks.onExit() });
    // Surrender is last and separated: it ends the match, so it should not sit a
    // stray click away from the button used to get back into it.
    actions.push({ label: "SURRENDER", className: "danger-button", onClick: () => this.callbacks.onSurrender() });

    showModal(this.element, {
      className: "pause-panel",
      tag: "FIELD PAUSE",
      title: options.online ? "MATCH PAUSED" : "BATTLE PAUSED",
      // One line of state. The old panel stacked four paragraphs of explanation above
      // the buttons, which pushed the actions down the screen for no gain.
      copy: options.online ? "Online matches keep running." : "Esc or click outside to resume.",
      actions,
      actionLayout: "list",
      // Clicking the dimmed field outside the panel resumes, the way every other
      // game's pause screen does. Only a click that lands on the backdrop counts, so
      // dragging a slider never dismisses the menu.
      onBackdrop: () => this.callbacks.onTogglePause()
    });
  }

  /** Rebuilt whole on every change, which is what keeps the toggles truthful. */
  private settingsSection(): HTMLElement {
    const section = el("section", "pause-settings");
    const audio = this.callbacks.getAudioSettings();
    // Rewriting one key means reading the others back: the audio module keeps the
    // effective value, and this menu is not its owner.
    const patch = (change: Partial<AudioSettings>) =>
      this.callbacks.setAudioSettings({ ...this.callbacks.getAudioSettings(), ...change });
    section.append(
      volumeRow("pause", "SFX", {
        muted: audio.sfxMuted,
        volume: audio.sfxVolume,
        onMuted: (muted) => patch({ sfxMuted: muted }),
        onVolume: (volume) => patch({ sfxVolume: volume })
      }),
      volumeRow("pause", "MUSIC", {
        muted: audio.musicMuted,
        volume: audio.musicVolume,
        onMuted: (muted) => patch({ musicMuted: muted }),
        onVolume: (volume) => patch({ musicVolume: volume })
      }),
      toggleRow("pause", "Edge scroll", isEdgeScrollEnabled(), (value) => {
        setEdgeScrollEnabled(value);
        this.callbacks.onControlSettingsChanged?.();
      }),
      toggleRow("pause", "Left-click orders", this.callbacks.mouseScheme() === "left-orders", (value) => {
        const scheme: MouseScheme = value ? "left-orders" : "right-orders";
        this.callbacks.setMouseScheme(scheme);
        saveMouseScheme(scheme);
        this.callbacks.onControlSettingsChanged?.();
        // Rebuild in place, on whichever pause screen is showing.
        if (this.settingsVisible) this.showSettings();
        else this.reopen();
      })
    );
    const fullscreen = el("button", "ghost-button wide", "TOGGLE FULLSCREEN");
    fullscreen.type = "button";
    fullscreen.addEventListener("click", () => this.callbacks.onToggleFullscreen());
    section.appendChild(fullscreen);
    return section;
  }
}
