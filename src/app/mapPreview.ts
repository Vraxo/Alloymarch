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

const VERDANT_GROUND = "#3f5c2e";
const ASHEN_GROUND = "#40502f";

const previewCache = new Map<string, string>();

function tileFill(terrain: number, ground: string): string {
  if (terrain === TERRAIN_ROCK) return "#33372f";
  if (terrain === TERRAIN_WATER) return "#2f6d80";
  if (terrain === TERRAIN_LAVA) return "#c9481f";
  if (terrain === TERRAIN_POOL) return "#1c1a14";
  return ground;
}

export function mapPreviewMarkup(presetId: string): string {
  const cached = previewCache.get(presetId);
  if (cached) return cached;

  const map = createMap(SHOWCASE_SEEDS[presetId] ?? 1, presetId);
  const ground = map.theme === "ashen" ? ASHEN_GROUND : VERDANT_GROUND;
  const runs = new Map<string, string[]>();
  // Merge horizontal runs of identical terrain into one path per colour. The
  // old per-tile rects produced ~10,000 SVG nodes across four cards and made
  // the first visit to deployment noticeably hitch while the browser laid them
  // out. Five paths render the same map almost instantly.
  for (let y = 0; y < map.height; y += 1) {
    let x = 0;
    while (x < map.width) {
      const fill = tileFill(map.terrain[y * map.width + x], ground);
      let end = x + 1;
      while (end < map.width && tileFill(map.terrain[y * map.width + end], ground) === fill) end += 1;
      const segments = runs.get(fill) ?? [];
      segments.push(`M${x} ${y}h${end - x}v1h${x - end}z`);
      runs.set(fill, segments);
      x = end;
    }
  }
  const cells = [...runs].map(([fill, segments]) => `<path d="${segments.join("")}" fill="${fill}"/>`);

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
        `<circle cx="${pool.x + 0.5}" cy="${pool.y + 0.5}" r="1.2" fill="none" stroke="#8d785c" stroke-width=".4" opacity=".55"/>`
    )
    .join("");

  const spawns = map.spawns
    .map((spawn, index) => {
      const x = spawn.x / map.tileSize;
      const y = spawn.y / map.tileSize;
      // Team 0 is the friendly green, team 1 the hostile red — same as battle.
      const color = index === 0 ? "#6ee06a" : "#ff5a44";
      return `<g><circle cx="${x}" cy="${y}" r="2.7" fill="${color}" fill-opacity=".16" stroke="${color}" stroke-width=".55"/><circle cx="${x}" cy="${y}" r=".8" fill="${color}"/></g>`;
    })
    .join("");

  const markup = `<svg viewBox="0 0 ${map.width} ${map.height}" preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false">
    <rect width="${map.width}" height="${map.height}" fill="${ground}"/>
    <g shape-rendering="crispEdges">${cells.join("")}</g>
    <g stroke="#f4e5cb" stroke-width=".18" opacity=".12">${grid.join("")}</g>
    ${pools}
    ${spawns}
  </svg>`;
  previewCache.set(presetId, markup);
  return markup;
}
