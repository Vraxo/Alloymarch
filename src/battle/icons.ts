import type { BuildingKind, UnitKind } from "../game/types";

/**
 * Hand-drawn command-card icon set.
 *
 * Icons are inline SVG so they inherit the HUD palette, stay crisp at any DPI
 * and add no asset downloads. Silhouettes follow the low-poly models: vehicles
 * get a hull and wheels/treads, aircraft get rotors/wings, structures get their
 * signature profile.
 */

export type ActionIcon = "hold" | "stop" | "upgrade" | "move" | "attack";
export type IconKey = UnitKind | BuildingKind | ActionIcon;

export const ICONS: Record<IconKey, string> = {
  /* ---------------- units ---------------- */

  builder: `
    <circle cx="16" cy="8" r="3.1"/>
    <path d="M12.4 7.2a3.6 3.6 0 0 1 7.2 0M11 7.2h10"/>
    <path d="M11.8 12h8.4l1.8 8H10z" fill="currentColor" fill-opacity=".18"/>
    <path d="M13 20l-2 7M19 20l2 7"/>
    <path d="M20.5 14.5l4-4M23 17h3.5"/>
  `,

  scout: `
    <path d="M4.5 21h23l-3.5-6H8z" fill="currentColor" fill-opacity=".18"/>
    <circle cx="10" cy="23" r="2.4"/>
    <circle cx="22" cy="23" r="2.4"/>
    <path d="M13 15v-5h6l2 5"/>
    <path d="M17 10V6l4 1.6"/>
  `,

  tank: `
    <path d="M3.5 21.5h25l-2.5-5.5H6z" fill="currentColor" fill-opacity=".18"/>
    <path d="M10 16v-3.2h10V16"/>
    <circle cx="15" cy="11.5" r="3"/>
    <path d="M19.5 10.5h9"/>
    <circle cx="8" cy="23.5" r="1.9"/><circle cx="14" cy="23.5" r="1.9"/>
    <circle cx="20" cy="23.5" r="1.9"/><circle cx="26" cy="23.5" r="1.9"/>
  `,

  "hover-tank": `
    <path d="M5 21h22l-3-4.5H8z" fill="currentColor" fill-opacity=".18"/>
    <path d="M7 24.5h18l3-3.5H4z" opacity=".65"/>
    <path d="M12 16.5v-2.3h8v2.3"/>
    <circle cx="16" cy="11.5" r="2.6"/>
    <path d="M19 10.5h8"/>
    <path d="M9 27h14" opacity=".45"/>
  `,

  artillery: `
    <path d="M4 22.5h20l-2.5-5.5H7z" fill="currentColor" fill-opacity=".18"/>
    <circle cx="10" cy="24.5" r="2.1"/><circle cx="18" cy="24.5" r="2.1"/>
    <circle cx="15" cy="17.5" r="2.6"/>
    <path d="M16.5 16L28 7" stroke-width="2.6"/>
    <path d="M26 5.5l3-1.5M27 8l3-1" opacity=".6"/>
  `,

  "heavy-tank": `
    <path d="M3 22.5h26l-3.5-6.5H6.5z" fill="currentColor" fill-opacity=".2"/>
    <rect x="10" y="10.5" width="12" height="5.5" rx="1.2" fill="currentColor" fill-opacity=".18"/>
    <path d="M21.5 12h8M21.5 15h8"/>
    <circle cx="8" cy="25" r="2"/><circle cx="14" cy="25" r="2"/>
    <circle cx="20" cy="25" r="2"/><circle cx="26" cy="25" r="2"/>
    <path d="M10 16v-1M22 16v-1"/>
  `,

  "laser-tank": `
    <path d="M4.5 21.5h23l-3-5.5H7.5z" fill="currentColor" fill-opacity=".18"/>
    <path d="M11.5 16v-2.6h9V16"/>
    <circle cx="16" cy="11" r="2.7"/>
    <path d="M19 9.5l9-4" stroke-width="2" stroke-dasharray="2.5 2"/>
    <circle cx="8" cy="23.5" r="1.9"/><circle cx="14" cy="23.5" r="1.9"/>
    <circle cx="20" cy="23.5" r="1.9"/><circle cx="26" cy="23.5" r="1.9"/>
  `,

  "missile-vehicle": `
    <path d="M4 22.5h18l3-4.5H6z" fill="currentColor" fill-opacity=".18"/>
    <circle cx="9" cy="24" r="2.1"/><circle cx="21" cy="24" r="2.1"/>
    <path d="M11 17l4-9 3.2 1.5-4 9z" fill="currentColor" fill-opacity=".18"/>
    <path d="M18 16.5l4-8 3 1.4-4 8z" fill="currentColor" fill-opacity=".18"/>
    <path d="M14 8.5l1.5-2M21 6.5l1.5-2" opacity=".6"/>
  `,

  "combat-engineer": `
    <circle cx="16" cy="7" r="3"/>
    <path d="M11 12h10l2 8H9z" fill="currentColor" fill-opacity=".2"/>
    <path d="M13 20l-2 7M19 20l2 7"/>
    <path d="M23 16l5-5M26 9.5h2.5V12"/>
    <path d="M10 15h4" opacity=".6"/>
  `,

  gunship: `
    <ellipse cx="16" cy="18.5" rx="9.5" ry="4.5" fill="currentColor" fill-opacity=".18"/>
    <path d="M16 14V6M6.5 6h19"/>
    <path d="M23.5 17l5-1.5-1 3z"/>
    <path d="M6.5 19.5h-3"/>
    <path d="M13 22v3M19 22v3" opacity=".55"/>
  `,

  bomber: `
    <path d="M2.5 18L16 12l13.5 6L16 27z" fill="currentColor" fill-opacity=".2"/>
    <path d="M16 12V5"/>
    <path d="M11 23l-2.5 5M21 23l2.5 5"/>
    <path d="M8 18h16" opacity=".5"/>
  `,

  interceptor: `
    <path d="M16 3.5l8.5 20L16 18l-8.5 5.5z" fill="currentColor" fill-opacity=".2"/>
    <path d="M16 13v13"/>
    <path d="M11 22l-3 5M21 22l3 5" opacity=".55"/>
    <path d="M16 6.5v5" opacity=".55"/>
  `,

  /* ---------------- buildings ---------------- */

  "command-center": `
    <path d="M7 28V14l9-7 9 7v14z" fill="currentColor" fill-opacity=".16"/>
    <path d="M12 28v-8h8v8"/>
    <path d="M16 7V3"/>
    <circle cx="16" cy="2.5" r="1.3"/>
    <path d="M4 28h24"/>
    <path d="M10.5 16.5h11" opacity=".55"/>
  `,

  extractor: `
    <path d="M5 28l11-18 11 18" fill="currentColor" fill-opacity=".14"/>
    <path d="M16 10V6"/>
    <circle cx="16" cy="4.8" r="1.6"/>
    <path d="M10 20h12M8 25h16"/>
    <path d="M3 29c4.5-2.5 8.5-2.5 13 0s8.5 2.5 13 0" opacity=".55"/>
  `,

  fabricator: `
    <path d="M5.5 28V15h21v13z" fill="currentColor" fill-opacity=".16"/>
    <path d="M11 15V8h6v7"/>
    <path d="M22 15V10h3.5v5"/>
    <path d="M10 28v-6h6v6"/>
    <circle cx="24" cy="7.5" r="1.5" opacity=".6"/>
    <path d="M23 5.5V3" opacity=".45"/>
  `,

  "land-factory": `
    <path d="M3.5 28V13.5L16 7l12.5 6.5V28z" fill="currentColor" fill-opacity=".16"/>
    <path d="M9 28v-9h14v9"/>
    <path d="M9 19h14M4 28h24"/>
    <path d="M12 24h8" opacity=".45"/>
  `,

  "air-factory": `
    <path d="M3 28V15l13-8 13 8v13z" fill="currentColor" fill-opacity=".14"/>
    <path d="M16 10l7 9h-14z" opacity=".75"/>
    <path d="M7 28v-8h18v8"/>
    <path d="M4 28h24" opacity=".6"/>
  `,

  turret: `
    <path d="M10 28h12l-2.5-7h-7z" fill="currentColor" fill-opacity=".18"/>
    <circle cx="16" cy="16.5" r="5" fill="currentColor" fill-opacity=".16"/>
    <path d="M19 13.5L28 7" stroke-width="2.6"/>
    <path d="M5.5 28h21"/>
    <circle cx="16" cy="16.5" r="1.4" opacity=".6"/>
  `,

  "aa-turret": `
    <path d="M10 28h12l-2.5-7h-7z" fill="currentColor" fill-opacity=".18"/>
    <rect x="11.5" y="14" width="9" height="6" rx="1.2" fill="currentColor" fill-opacity=".16"/>
    <path d="M13 14l-3.5-8M19 14l3.5-8"/>
    <path d="M8.5 5l2 1.5M23.5 5l-2 1.5" opacity=".7"/>
    <path d="M5.5 28h21"/>
  `,

  "repair-bay": `
    <path d="M4.5 28V18h23v10z" fill="currentColor" fill-opacity=".16"/>
    <path d="M4.5 18l5-6h13l5 6"/>
    <path d="M16 20v6M13 23h6"/>
    <path d="M9 28v-4M23 28v-4" opacity=".55"/>
  `,

  "laser-defense": `
    <path d="M9.5 28h13l-3-10h-7z" fill="currentColor" fill-opacity=".18"/>
    <path d="M16 18l6.5-8.5L16 4l-6.5 5.5z" fill="currentColor" fill-opacity=".16"/>
    <path d="M9.5 6L6 3M22.5 6L26 3M16 3V1.5"/>
    <path d="M16 9.5v4"/>
  `,

  /* ---------------- actions ---------------- */

  hold: `
    <path d="M16 3l9 3v8.5c0 6-3.8 10.4-9 13.5-5.2-3.1-9-7.5-9-13.5V6z" fill="currentColor" fill-opacity=".14"/>
    <path d="M12 15.5l3 3 5.5-6"/>
  `,

  stop: `
    <path d="M11 3h10l8 8v10l-8 8H11l-8-8V11z" fill="currentColor" fill-opacity=".12"/>
    <rect x="12" y="12" width="8" height="8" rx="1"/>
  `,

  upgrade: `
    <path d="M8 19l8-8 8 8"/>
    <path d="M8 27l8-8 8 8"/>
    <path d="M16 5v5" opacity=".55"/>
  `,

  move: `
    <path d="M16 3v24M16 3l-4 4M16 3l4 4M16 27l-4-4M16 27l4-4"/>
    <path d="M3 16h24M3 16l4-4M3 16l4 4M27 16l-4-4M27 16l-4 4"/>
  `,

  attack: `
    <circle cx="16" cy="16" r="9"/>
    <circle cx="16" cy="16" r="2"/>
    <path d="M16 3v6M16 23v6M3 16h6M23 16h6"/>
  `
};

export function iconMarkup(key: IconKey): string {
  return `<svg viewBox="0 0 32 32" role="img" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${ICONS[key]}</svg>`;
}
