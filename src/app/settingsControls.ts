import { el } from "./dom";
import { uiIcon, type UiIconKey } from "./uiIcons";
import { cssPercent } from "../engine/format";
import { clamp01 } from "../engine/math";

/**
 * Settings controls, shared by the menu and the in-battle pause screen.
 *
 * The same two rows are drawn in both places, and each had grown its own copy —
 * four separate hand-rolled mute switches, each deriving the next state from the
 * button's own class list. That is the kind of control that silently breaks: a
 * copy that forgets to mirror `aria-pressed` looks right and stops announcing
 * anything to a screen reader, and a copy that forgets to repaint the slider fill
 * shows a position the value no longer has.
 *
 * Class names stay per-surface (`volume-*` in the settings page, `pause-slider-*`
 * in the pause menu) so the existing stylesheets keep working unchanged; only the
 * behaviour is shared.
 */

/** A switch that reports on/off, mirroring its own state into `aria-pressed`. */
export function toggleSwitch(
  initial: boolean,
  onChange: (value: boolean) => void,
  ariaLabel?: string
): HTMLButtonElement {
  const toggle = el("button", `toggle${initial ? " on" : ""}`);
  toggle.type = "button";
  toggle.setAttribute("aria-pressed", String(initial));
  if (ariaLabel) toggle.setAttribute("aria-label", ariaLabel);
  toggle.addEventListener("click", () => {
    const next = !toggle.classList.contains("on");
    toggle.classList.toggle("on", next);
    toggle.setAttribute("aria-pressed", String(next));
    onChange(next);
  });
  return toggle;
}

/**
 * A range input over a 0..1 value, reporting whole percentages upward.
 *
 * The `--fill` custom property is what the styled track reads, so it is written
 * before the first paint and on every input; a slider that renders at 0% while its
 * value is 1 is indistinguishable from a broken control.
 */
export function rangeSlider(
  value: number,
  onChange: (value: number) => void,
  options: { className: string; outputClassName: string; lineClassName: string; ariaLabel: string }
): { input: HTMLInputElement; output: HTMLOutputElement; node: HTMLElement } {
  const percent = Math.round(clamp01(value) * 100);
  const input = el("input", options.className);
  input.type = "range";
  input.min = "0";
  input.max = "100";
  input.step = "1";
  input.value = String(percent);
  input.setAttribute("aria-label", options.ariaLabel);
  const output = el("output", options.outputClassName, `${percent}%`);

  const paint = (): void => {
    input.style.setProperty("--fill", cssPercent(Number(input.value) / 100));
    output.textContent = `${input.value}%`;
  };
  paint();
  input.addEventListener("input", () => {
    paint();
    onChange(Number(input.value) / 100);
  });

  const node = el("div", options.lineClassName);
  node.append(input, output);
  return { input, output, node };
}

/** Per-surface class names for one labelled control row. */
export interface SettingsRowClasses {
  row: string;
  head: string;
  label: string;
  line: string;
  slider: string;
  output: string;
}

/** The settings page in the menu, and the copy inside the field pause menu. */
export const SETTINGS_ROWS = {
  settings: {
    row: "volume-row",
    head: "volume-head",
    label: "toggle-label with-icon",
    line: "volume-slider-line",
    slider: "volume-slider",
    output: "volume-output"
  },
  pause: {
    row: "pause-slider-row",
    head: "pause-slider-head",
    label: "pause-slider-label",
    line: "pause-slider-line",
    slider: "pause-slider",
    output: "pause-slider-output"
  }
} as const satisfies Record<string, SettingsRowClasses>;

export type SettingsSurface = keyof typeof SETTINGS_ROWS;

/**
 * One audio channel: a switch that mutes it and a slider that sets its level.
 *
 * The switch is the *enabled* state while the callback receives *muted*, which is
 * how the settings are stored. Translating that here, once, is the point: getting
 * it backwards in a copy is invisible until someone mutes a channel and it gets
 * louder.
 */
export function volumeRow(
  surface: SettingsSurface,
  label: string,
  options: {
    icon?: UiIconKey;
    muted: boolean;
    volume: number;
    onMuted: (muted: boolean) => void;
    onVolume: (volume: number) => void;
  }
): HTMLElement {
  const classes = SETTINGS_ROWS[surface];
  const row = el("div", classes.row);
  const head = el("div", classes.head);
  const title = options.icon
    ? iconLabel(classes.label, options.icon, label)
    : el("span", classes.label, label);
  head.append(title, toggleSwitch(!options.muted, (enabled) => options.onMuted(!enabled), `${label} on or off`));

  const slider = rangeSlider(options.volume, options.onVolume, {
    className: classes.slider,
    outputClassName: classes.output,
    lineClassName: classes.line,
    ariaLabel: `${label} volume`
  });
  row.append(head, slider.node);
  return row;
}

/** A labelled row whose only control is a switch. */
export function toggleRow(
  surface: SettingsSurface,
  label: string,
  initial: boolean,
  onChange: (value: boolean) => void,
  icon?: UiIconKey
): HTMLElement {
  const classes = SETTINGS_ROWS[surface];
  const row = el("div", surface === "pause" ? "pause-toggle-row" : "toggle-row");
  row.append(
    icon ? iconLabel(classes.label, icon, label) : el("span", classes.label, label),
    toggleSwitch(initial, onChange)
  );
  return row;
}

/** Icon plus text, in the shape both settings surfaces expect. */
export function iconLabel(className: string, icon: UiIconKey, text: string): HTMLSpanElement {
  const node = el("span", `${className} has-icon`);
  node.append(uiIcon(icon, "label-icon"), el("span", "label-text", text));
  return node;
}
