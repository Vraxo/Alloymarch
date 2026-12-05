import { createMap } from "../game/map";
import { TERRAIN_LAVA, TERRAIN_POOL, TERRAIN_ROCK, TERRAIN_WATER } from "../game/types";

/**
 * Small deterministic terrain thumbnails for the deployment screen.
 *
 * Each preset uses a fixed showcase seed so the preview stays stable between
 * visits while still showing the actual generated layout for that preset.
 */

const SHOWCASE_SEEDS: Record<string, number> = {
  "dust-basin": 20261205,
  "rusted-pass": 1313,
  "ember-hollow": 727272,
  "ashwater-delta": 424242
};

const VERDANT_TONES = ["#3f5c2e", "#456431", "#395428", "#4a6a36"];
const ASHEN_TONES = ["#40502f", "#465736", "#39482b", "#4c5e3b"];
const ROCK_TONES = ["#2b2f2a", "#33372f", "#252924"];

export function mapPreviewMarkup(presetId: string): string {
  const map = createMap(SHOWCASE_SEEDS[presetId] ?? 1, presetId);
  const cells: string[] = [];
  const groundTones = map.theme === "ashen" ? ASHEN_TONES : VERDANT_TONES;
  for (let y = 0; y < map.height; y += 1) {
    for (let x = 0; x < map.width; x += 1) {
      const tile = map.terrain[y * map.width + x];
      let fill: string;
      if (tile === TERRAIN_ROCK) fill = ROCK_TONES[(x * 7 + y * 11) % ROCK_TONES.length];
      else if (tile === TERRAIN_WATER) fill = "#2f6d80";
      else if (tile === TERRAIN_LAVA) fill = "#c9481f";
      else if (tile === TERRAIN_POOL) fill = "#d4873f";
      else fill = groundTones[(x * 5 + y * 13) % groundTones.length];
      cells.push(`<rect x="${x}" y="${y}" width="1" height="1" fill="${fill}"/>`);
    }
  }

  const grid: string[] = [];
  for (let x = 8; x < map.width; x += 8) {
    grid.push(`<path d="M${x} 0V${map.height}"/>`);
  }
  for (let y = 8; y < map.height; y += 8) {
    grid.push(`<path d="M0 ${y}H${map.width}"/>`);
  }

  const pools = map.pools
    .map(
      (pool) =>
        `<circle cx="${pool.x + 1}" cy="${pool.y + 1}" r="2.4" fill="none" stroke="#ffc07a" stroke-width=".45" opacity=".75"/>`
    )
    .join("");

  const spawns = map.spawns
    .map((spawn, index) => {
      const x = spawn.x / map.tileSize;
      const y = spawn.y / map.tileSize;
      const color = index === 0 ? "#ff6f4f" : "#63a9ff";
      return `<g><circle cx="${x}" cy="${y}" r="2.7" fill="${color}" fill-opacity=".16" stroke="${color}" stroke-width=".55"/><circle cx="${x}" cy="${y}" r=".8" fill="${color}"/></g>`;
    })
    .join("");

  return `<svg viewBox="0 0 ${map.width} ${map.height}" preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false">
    <rect width="${map.width}" height="${map.height}" fill="#354426"/>
    <g shape-rendering="crispEdges">${cells.join("")}</g>
    <g stroke="#f4e5cb" stroke-width=".18" opacity=".12">${grid.join("")}</g>
    ${pools}
    ${spawns}
  </svg>`;
}
