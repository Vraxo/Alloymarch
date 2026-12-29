import { el } from "./dom";

/** Inline SVG glyphs for the pre-battle shell. */

export type UiIconKey =
  | "skirmish"
  | "multiplayer"
  | "manual"
  | "menu-skirmish"
  | "menu-multiplayer"
  | "menu-manual"
  | "menu-settings"
  | "back"
  | "audio"
  | "music"
  | "expand"
  | "edge-scroll"
  | "map"
  | "rank-1"
  | "rank-2"
  | "rank-3"
  | "check"
  | "radar"
  | "bot"
  | "key"
  | "join"
  | "leave"
  | "signal"
  | "coin"
  | "tank"
  | "shield"
  | "flag"
  | "chip"
  | "wrench"
  | "plane"
  | "eye"
  | "crosshair"
  | "users"
  | "close"
  | "seed"
  | "swap"
  | "trash"
  | "plus"
  | "gear";

export const UI_ICONS: Record<UiIconKey, string> = {
  skirmish: `
    <path d="M7 26L24 9M23 6l3 3M22 10l4 4M5 24l3 3"/>
    <path d="M25 26L8 9M9 6L6 9M10 10l-4 4M27 24l-3 3"/>
  `,
  multiplayer: `
    <circle cx="16" cy="16" r="10"/>
    <path d="M6 16h20M16 6c3 3.2 4.5 6.6 4.5 10S19 22.8 16 26c-3-3.2-4.5-6.6-4.5-10S13 9.2 16 6z"/>
  `,
  manual: `
    <path d="M5 8h8a3 3 0 013 3v15a3 3 0 00-3-3H5zM27 8h-8a3 3 0 00-3 3v15a3 3 0 013-3h8z"/>
    <path d="M9 12h4M19 12h4M9 16h4M19 16h4"/>
  `,
  "menu-skirmish": `
    <circle cx="16" cy="16" r="11" stroke-dasharray="2.5 4"/>
    <path d="M7 21h18l-2.5-5H9.5zM12 16v-3h8v3M21 15h5"/>
    <circle cx="16" cy="21" r="1.2" fill="currentColor"/>
  `,
  "menu-multiplayer": `
    <circle cx="10" cy="10.5" r="4"/>
    <path d="M3 26v-3c0-3.6 3.2-5.6 7-5.6s7 2 7 5.6v3"/>
    <circle cx="23.5" cy="12.5" r="3"/>
    <path d="M21 19.5c3.8 0 6 1.9 6 4.7V26"/>
    <path d="M18 7l3-2 2 3" stroke-width="1.3"/>
  `,
  "menu-manual": `
    <path d="M5 9l7-3 8 3 7-3v17l-7 3-8-3-7 3z"/>
    <path d="M12 6v17M20 9v17"/>
    <path d="M15 13l2.6 1.7L15 17z" fill="currentColor" stroke="none"/>
    <path d="M23 13.5l2 1.2-2 1.2" stroke-width="1.3"/>
  `,
  back: `<path d="M25 16H7M14 9l-7 7 7 7"/>`,
  audio: `
    <path d="M5 13h5l6-5v16l-6-5H5z"/>
    <path d="M20 11a7 7 0 010 10M23 8a11 11 0 010 16"/>
  `,
  "edge-scroll": `<path d="M16 5v22M5 16h22M16 5l-4 4M16 5l4 4M16 27l-4-4M16 27l4-4M5 16l4-4M5 16l4 4M27 16l-4-4M27 16l-4 4"/>`,
  map: `<path d="M5 8l7-3 8 3 7-3v19l-7 3-8-3-7 3zM12 5v19M20 8v19"/>`,
  "rank-1": `<path d="M8 22l8-8 8 8"/>`,
  "rank-2": `<path d="M8 17l8-8 8 8M8 25l8-8 8 8"/>`,
  "rank-3": `<path d="M8 13l8-8 8 8M8 21l8-8 8 8M8 29l8-8 8 8"/>`,
  check: `<path d="M6 17l7 7L26 9"/>`,
  radar: `
    <circle cx="16" cy="16" r="10"/>
    <path d="M16 16L23 9M16 16l6 3M16 6v2M16 24v2M6 16h2M24 16h2"/>
    <circle cx="16" cy="16" r="1.5"/>
  `,
  bot: `
    <rect x="7" y="10" width="18" height="14" rx="2"/>
    <path d="M16 6v4M12 16h.1M20 16h.1M12 21h8M4 14v6M28 14v6"/>
  `,
  key: `
    <circle cx="11" cy="12" r="5"/>
    <path d="M15 15l11 11M21 21l3-3M24 24l3-3"/>
  `,
  join: `<path d="M19 5h7v22h-7M13 16H5M9 11l-5 5 5 5"/>`,
  leave: `<path d="M13 5H6v22h7M19 16h8M23 11l5 5-5 5"/>`,
  signal: `<path d="M7 23v-4M13 23v-8M19 23V9M25 23V5"/>`,
  coin: `
    <ellipse cx="16" cy="10" rx="9" ry="4"/>
    <path d="M7 10v6c0 2.2 4 4 9 4s9-1.8 9-4v-6M7 16v6c0 2.2 4 4 9 4s9-1.8 9-4v-6"/>
  `,
  tank: `
    <path d="M3.5 21.5h25l-2.5-5.5H6z" fill="currentColor" fill-opacity=".18"/>
    <path d="M10 16v-3.2h10V16"/>
    <circle cx="15" cy="11.5" r="3"/>
    <path d="M19.5 10.5h9"/>
    <circle cx="8" cy="23.5" r="1.9"/><circle cx="14" cy="23.5" r="1.9"/>
    <circle cx="20" cy="23.5" r="1.9"/><circle cx="26" cy="23.5" r="1.9"/>
  `,
  shield: `<path d="M16 4l10 3v8c0 6-4.5 10.5-10 13-5.5-2.5-10-7-10-13V7z"/><path d="M16 10v8M12 14h8"/>`,
  flag: `<path d="M8 28V4M8 5h14l-2.5 4L22 13H8"/>`,
  chip: `
    <rect x="8" y="8" width="16" height="16" rx="2"/>
    <rect x="13" y="13" width="6" height="6"/>
    <path d="M12 8V4M20 8V4M12 28v-4M20 28v-4M8 12H4M8 20H4M28 12h-4M28 20h-4"/>
  `,
  wrench: `<path d="M27 6a7 7 0 01-9 9L9 24l-4-4 9-9a7 7 0 019-5z"/><circle cx="22" cy="10" r="1.5"/>`,
  plane: `<path d="M16 3l3 10 9 4v3l-9-2-2 7 4 3v2l-5-1-5 1v-2l4-3-2-7-9 2v-3l9-4z"/>`,
  eye: `<path d="M3 16c4-6 8-9 13-9s9 3 13 9c-4 6-8 9-13 9S7 22 3 16z"/><circle cx="16" cy="16" r="4"/>`,
  crosshair: `<circle cx="16" cy="16" r="8"/><path d="M16 3v7M16 22v7M3 16h7M22 16h7"/><circle cx="16" cy="16" r="2"/>`,
  users: `
    <circle cx="12" cy="11" r="4"/>
    <path d="M4 26v-3c0-3 3.5-5 8-5s8 2 8 5v3"/>
    <circle cx="23" cy="12" r="3"/>
    <path d="M22 18c3.5 0 6 1.8 6 4.5V26"/>
  `,
  close: `<path d="M8 8l16 16M24 8L8 24"/>`,
  seed: `
    <rect x="6" y="6" width="20" height="20" rx="3"/>
    <circle cx="12" cy="12" r="1.5"/><circle cx="20" cy="12" r="1.5"/><circle cx="16" cy="16" r="1.5"/><circle cx="12" cy="20" r="1.5"/><circle cx="20" cy="20" r="1.5"/>
  `,
  gear: `
    <circle cx="16" cy="16" r="4"/>
    <path d="M16 3v3M16 26v3M3 16h3M26 16h3M6.8 6.8l2.1 2.1M23.1 23.1l2.1 2.1M25.2 6.8l-2.1 2.1M8.9 23.1l-2.1 2.1"/>
    <circle cx="16" cy="16" r="9" stroke-dasharray="3 5"/>
  `,
  "menu-settings": `
    <circle cx="16" cy="16" r="4"/>
    <path d="M16 3v3M16 26v3M3 16h3M26 16h3M6.8 6.8l2.1 2.1M23.1 23.1l2.1 2.1M25.2 6.8l-2.1 2.1M8.9 23.1l-2.1 2.1"/>
    <circle cx="16" cy="16" r="9" stroke-dasharray="3 5"/>
  `,
  music: `
    <path d="M12 24V8l13-3v16"/>
    <ellipse cx="8.5" cy="24" rx="3.5" ry="2.6"/>
    <ellipse cx="21.5" cy="21" rx="3.5" ry="2.6"/>
    <path d="M12 12l13-3"/>
  `,
  expand: `
    <path d="M12 5H5v7M20 5h7v7M27 20v7h-7M5 20v7h7"/>
    <path d="M5 5l7 7M27 5l-7 7M27 27l-7-7M5 27l7-7"/>
  `,
  swap: `
    <path d="M6 11h20l-5-5M26 21H6l5 5"/>
  `,
  trash: `
    <path d="M7 9h18M13 9V6h6v3M9 9l1.6 18h10.8L23 9"/>
    <path d="M14 14v8M18 14v8"/>
  `,
  plus: `
    <path d="M16 7v18M7 16h18"/>
  `
};

export function uiIconMarkup(key: UiIconKey): string {
  return `<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${UI_ICONS[key]}</svg>`;
}

export function uiIcon(key: UiIconKey, className = "ui-icon"): HTMLSpanElement {
  const span = el("span", className ? `ui-icon ${className}` : "ui-icon");
  span.innerHTML = uiIconMarkup(key);
  return span;
}

/**
 * A button carrying an inline glyph.
 *
 * Three screens had grown their own version of this — the menu, the deployment
 * table and the icon-only row controls — and they disagreed on whether the label
 * span or the `has-icon` modifier was present, which is why some buttons in the
 * shell sat their text on a different baseline than the glyph beside it.
 *
 * @param className button classes, e.g. `"primary-button"`.
 * @param modifier optional extra class the surface uses to size its variant.
 * @param labelled false for a glyph-only button, which must carry `aria-label`.
 */
export function iconButton(
  className: string,
  icon: UiIconKey,
  label: string,
  onClick: () => void,
  options: { modifier?: string; labelled?: boolean; title?: string } = {}
): HTMLButtonElement {
  const classes = [className, options.modifier, options.labelled === false ? "" : "has-icon"]
    .filter(Boolean)
    .join(" ");
  const button = el("button", classes);
  button.type = "button";
  if (options.labelled === false) {
    button.title = label;
    button.setAttribute("aria-label", label);
  }
  if (options.title) button.title = options.title;
  button.append(uiIcon(icon, "btn-icon"));
  // A glyph-only button puts its name in the accessibility layer instead.
  if (options.labelled !== false) button.append(el("span", "btn-label", label));
  button.addEventListener("click", onClick);
  return button;
}

/** A non-interactive label carrying an inline glyph. */
export function iconLabel(className: string, icon: UiIconKey, text: string): HTMLSpanElement {
  const node = el("span", `${className} has-icon`);
  node.append(uiIcon(icon, "label-icon"), el("span", "label-text", text));
  return node;
}
