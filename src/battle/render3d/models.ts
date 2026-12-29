import * as THREE from "three";
import { COMMANDER_COLORS, commanderColorIndex } from "../../content/commanderColors";
import type { BuildingKind, TeamId, UnitKind } from "../../game/types";
import { surfaceTexture } from "./textures";

/**
 * Procedural low-poly models. No external art is required: every unit and
 * structure is assembled from primitive geometry, which keeps the vertical
 * slice self-contained and makes faction colouring trivial.
 */

export interface TeamPalette {
  primary: number;
  glow: number;
  trim: number;
  name: string;
}

/**
 * Fallback palettes by *alignment*, used where no per-commander slot is known
 * (menu previews, effect sprites). On the battlefield each commander is
 * coloured by their deployment pad instead, so two allies stay distinguishable:
 * see `paletteForCommander`.
 *
 * Derived from the shared content table rather than restated here: these are the
 * first two pads' hues, which is exactly how the two alignments were coloured
 * before per-commander pads existed.
 */
export const TEAM_PALETTES: Record<TeamId, TeamPalette> = {
  0: paletteForPad(0),
  1: paletteForPad(1)
};

/** Palettes keyed by deployment pad. One entry per colour in the content table. */
export const COMMANDER_PALETTES: Record<number, TeamPalette> = Object.fromEntries(
  COMMANDER_COLORS.map((_, pad) => [pad, paletteForPad(pad)])
);

function paletteForPad(index: number): TeamPalette {
  const color = COMMANDER_COLORS[commanderColorIndex(index)];
  return { primary: color.primary, glow: color.glow, trim: color.trim, name: color.name };
}

/**
 * Palette for one entity: its owner's deployment pad when known, otherwise the
 * team fallback. Keeping this in one function means the scene, the minimap and
 * the selection rings can never disagree about a unit's colour.
 */
export function paletteForCommander(slot: number | null | undefined, team: TeamId): TeamPalette {
  if (slot === null || slot === undefined) return TEAM_PALETTES[team];
  return COMMANDER_PALETTES[commanderColorIndex(slot)] ?? TEAM_PALETTES[team];
}

/**
 * Give one model its own materials, and hand back the clones.
 *
 * Everything this factory builds shares two caches: geometries by dimensions and
 * materials by `kind:color:emissive`. That is the point — hundreds of tanks are one
 * draw state, and a material the shader has already compiled is a frame that does
 * not stall. But it means a model drawn from the cache owns *nothing*: a structure
 * that fades in during construction would fade in every other copy of itself, and
 * a visual that disposed its materials on death would force every live hull of that
 * type to rebuild its shader.
 *
 * So the caller clones, and the returned list is the complete set of materials that
 * clone — the only set the caller may dispose. Anything still on a mesh but absent
 * from this list belongs to the cache and must outlive the entity.
 */
export function cloneModelMaterials(group: THREE.Object3D): THREE.Material[] {
  const cache = new Map<THREE.Material, THREE.Material>();
  const clone = (material: THREE.Material): THREE.Material => {
    const existing = cache.get(material);
    if (existing) return existing;
    const copy = material.clone();
    cache.set(material, copy);
    return copy;
  };
  group.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    const material = child.material;
    child.material = Array.isArray(material) ? material.map(clone) : clone(material);
  });
  return [...cache.values()];
}

const geometryCache = new Map<string, THREE.BufferGeometry>();
const materialCache = new Map<string, THREE.Material>();

function box(width: number, height: number, depth: number): THREE.BufferGeometry {
  const key = `box:${width}:${height}:${depth}`;
  let geometry = geometryCache.get(key);
  if (!geometry) {
    geometry = new THREE.BoxGeometry(width, height, depth);
    geometryCache.set(key, geometry);
  }
  return geometry;
}

function cylinder(radiusTop: number, radiusBottom: number, height: number, segments = 8): THREE.BufferGeometry {
  const key = `cyl:${radiusTop}:${radiusBottom}:${height}:${segments}`;
  let geometry = geometryCache.get(key);
  if (!geometry) {
    geometry = new THREE.CylinderGeometry(radiusTop, radiusBottom, height, segments);
    geometryCache.set(key, geometry);
  }
  return geometry;
}

function sphere(radius: number, segments = 10): THREE.BufferGeometry {
  const key = `sph:${radius}:${segments}`;
  let geometry = geometryCache.get(key);
  if (!geometry) {
    geometry = new THREE.SphereGeometry(radius, segments, segments);
    geometryCache.set(key, geometry);
  }
  return geometry;
}

function cone(radius: number, height: number, segments = 6): THREE.BufferGeometry {
  const key = `cone:${radius}:${height}:${segments}`;
  let geometry = geometryCache.get(key);
  if (!geometry) {
    geometry = new THREE.ConeGeometry(radius, height, segments);
    geometryCache.set(key, geometry);
  }
  return geometry;
}

interface SurfaceMaterialOptions {
  roughness: number;
  metalness: number;
  texture: "metal" | "paint" | null;
  bumpScale: number;
}

function surfaceMaterial(
  kind: string,
  color: number,
  emissive: number,
  emissiveIntensity: number,
  options: SurfaceMaterialOptions
): THREE.MeshStandardMaterial {
  const key = `${kind}:${color}:${emissive}:${emissiveIntensity}`;
  const cached = materialCache.get(key);
  if (cached) return cached as THREE.MeshStandardMaterial;
  const detail = options.texture ? surfaceTexture(options.texture, 2) : null;
  const material = new THREE.MeshStandardMaterial({
    color,
    roughness: options.roughness,
    metalness: options.metalness,
    flatShading: true,
    emissive,
    emissiveIntensity,
    ...(detail
      ? { map: detail, bumpMap: detail, bumpScale: options.bumpScale, roughnessMap: detail }
      : {})
  });
  materialCache.set(key, material);
  return material;
}

/**
 * Forged hull metal: mid-rough, clearly metallic, with the pitting/scratch map
 * so plates read as worked steel rather than flat plastic.
 */
export function metalMaterial(color = 0x4b4f52, emissive = 0x000000, emissiveIntensity = 0): THREE.MeshStandardMaterial {
  return surfaceMaterial("metal", color, emissive, emissiveIntensity, {
    roughness: 0.58,
    metalness: 0.62,
    texture: "metal",
    bumpScale: 0.7
  });
}

/**
 * Bare machined steel — barrels, drills, rotors and other bright mechanical
 * parts. High metalness plus low roughness makes these catch the sun so every
 * unit shows unmistakable metal next to its painted and rubberised parts.
 */
export function steelMaterial(color = 0xa9b1b7): THREE.MeshStandardMaterial {
  return surfaceMaterial("steel", color, 0x000000, 0, {
    roughness: 0.3,
    metalness: 0.92,
    texture: "metal",
    bumpScale: 0.35
  });
}

/** Painted alloy plate: faction colour over metal, chipped at the edges. */
function paintMaterial(color: number, emissive = 0x000000, emissiveIntensity = 0): THREE.MeshStandardMaterial {
  return surfaceMaterial("paint", color, emissive, emissiveIntensity, {
    roughness: 0.52,
    metalness: 0.24,
    texture: "paint",
    bumpScale: 0.5
  });
}

/** Rubberised/composite trim — tracks, skirts, housings: matte, not shiny. */
function darkMaterial(color = 0x2c2f31): THREE.MeshStandardMaterial {
  return surfaceMaterial("dark", color, 0x000000, 0, {
    roughness: 0.84,
    metalness: 0.16,
    texture: "metal",
    bumpScale: 0.5
  });
}

function teamMaterial(palette: TeamPalette, glow = false): THREE.MeshStandardMaterial {
  return glow
    ? paintMaterial(palette.glow, palette.glow, 1.1)
    : paintMaterial(palette.primary);
}

function parts(
  parent: THREE.Object3D,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  x: number,
  y: number,
  z: number,
  rotation?: { x?: number; y?: number; z?: number },
  scale?: { x?: number; y?: number; z?: number }
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  if (rotation) mesh.rotation.set(rotation.x ?? 0, rotation.y ?? 0, rotation.z ?? 0);
  if (scale) mesh.scale.set(scale.x ?? 1, scale.y ?? 1, scale.z ?? 1);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function addTeamStripe(group: THREE.Group, palette: TeamPalette, width: number, z: number, y: number): void {
  parts(group, box(width, 1.4, 4), teamMaterial(palette), 0, y, z);
}

/* ------------------------------------------------------------------ */
/* Units                                                               */
/* ------------------------------------------------------------------ */

export function createUnitModel(kind: UnitKind, palette: TeamPalette): THREE.Group {
  const group = new THREE.Group();
  const metal = metalMaterial(0x4f5356);
  const steel = steelMaterial();
  const dark = darkMaterial();
  const team = teamMaterial(palette);
  const glow = teamMaterial(palette, true);
  const trim = paintMaterial(0x7d4a2f);

  switch (kind) {
    case "builder": {
      parts(group, box(20, 8, 26), metal, 0, 5, 0);
      parts(group, box(14, 8, 10), trim, 7, 10, 0);
      parts(group, box(6, 6, 8), dark, -10, 9, 0);
      parts(group, box(3, 12, 3), metal, -6, 14, 0, { z: 0.5 });
      parts(group, box(12, 3, 3), metal, -14, 20, 0, { z: 0.15 });
      parts(group, box(20, 2, 20), dark, 0, 1.5, 0);
      addTeamStripe(group, palette, 12, 9, 9);
      break;
    }
    case "scout": {
      parts(group, box(22, 6, 16), metal, 0, 5, 0);
      parts(group, box(10, 5, 12), trim, 3, 9, 0);
      parts(group, cylinder(1.6, 1.6, 22, 6), steel, 6, 10, 0, { z: Math.PI / 2 });
      for (const [x, z] of [[8, 8], [8, -8], [-8, 8], [-8, -8]]) {
        parts(group, cylinder(4, 4, 4, 8), dark, x, 4, z, { z: Math.PI / 2 });
      }
      parts(group, box(4, 3, 4), glow, -10, 8, 0);
      addTeamStripe(group, palette, 10, 6, 8);
      break;
    }
    case "tank": {
      parts(group, box(26, 9, 34), metal, 0, 7, 0);
      parts(group, box(26, 4, 8), dark, 0, 4, 0);
      parts(group, box(20, 4, 26), dark, 0, 2, 0);
      const turret = new THREE.Group();
      turret.name = "turret";
      parts(turret, cylinder(11, 12, 8, 8), team, 0, 0, 0);
      parts(turret, box(6, 5, 6), dark, -6, 2, 0);
      parts(turret, cylinder(2, 2, 30, 6), steel, 15, 2, 0, { z: Math.PI / 2 });
      turret.position.set(0, 13, 0);
      group.add(turret);
      addTeamStripe(group, palette, 16, 14, 9);
      break;
    }
    case "hover-tank": {
      parts(group, box(24, 8, 26), metal, 0, 9, 0);
      parts(group, box(28, 3, 32), team, 0, 4, 0);
      parts(group, box(24, 3, 26), glow, 0, 1, 0);
      const turret = new THREE.Group();
      turret.name = "turret";
      parts(turret, cylinder(9, 10, 6, 6), dark, 0, 0, 0);
      parts(turret, cylinder(1.6, 1.6, 24, 6), steel, 12, 1, 0, { z: Math.PI / 2 });
      turret.position.set(0, 14, 0);
      group.add(turret);
      addTeamStripe(group, palette, 12, 12, 12);
      break;
    }
    case "artillery": {
      parts(group, box(24, 8, 30), metal, 0, 7, 0);
      parts(group, box(20, 5, 22), dark, 0, 2, 0);
      const turret = new THREE.Group();
      turret.name = "turret";
      parts(turret, box(16, 9, 16), team, 0, 0, 0);
      parts(turret, cylinder(2.4, 2.4, 44, 6), steel, 20, 3, 0, { z: Math.PI / 2 + 0.16 });
      parts(turret, cylinder(3.4, 3.4, 6, 6), steel, 40, 7, 0, { z: Math.PI / 2 + 0.16 });
      turret.position.set(0, 12, 0);
      group.add(turret);
      addTeamStripe(group, palette, 14, 12, 8);
      break;
    }
    case "heavy-tank": {
      parts(group, box(34, 10, 42), metal, 0, 8, 0);
      parts(group, box(34, 5, 10), dark, 0, 4, 0);
      parts(group, box(26, 5, 32), dark, 0, 2.5, 0);
      const turret = new THREE.Group();
      turret.name = "turret";
      parts(turret, cylinder(14, 15, 10, 8), team, 0, 0, 0);
      parts(turret, box(8, 7, 10), dark, -8, 2, 0);
      parts(turret, cylinder(2.2, 2.2, 36, 6), steel, 22, 3, 6, { z: Math.PI / 2 });
      parts(turret, cylinder(2.2, 2.2, 36, 6), steel, 22, 3, -6, { z: Math.PI / 2 });
      turret.position.set(0, 15, 0);
      group.add(turret);
      addTeamStripe(group, palette, 20, 17, 10);
      break;
    }
    case "laser-tank": {
      parts(group, box(26, 9, 32), metal, 0, 7, 0);
      parts(group, box(22, 5, 26), dark, 0, 2, 0);
      const turret = new THREE.Group();
      turret.name = "turret";
      parts(turret, cylinder(11, 12, 7, 8), team, 0, 0, 0);
      parts(turret, box(10, 6, 10), dark, 0, 4, 0);
      parts(turret, new THREE.OctahedronGeometry(6, 0), glow, 4, 9, 0);
      parts(turret, cylinder(1.6, 2.6, 22, 6), steel, 14, 3, 0, { z: Math.PI / 2 });
      turret.position.set(0, 13, 0);
      group.add(turret);
      break;
    }
    case "missile-vehicle": {
      parts(group, box(24, 7, 30), metal, 0, 6, 0);
      parts(group, box(20, 4, 22), dark, 0, 2, 0);
      const launcher = new THREE.Group();
      launcher.name = "turret";
      parts(launcher, box(16, 8, 18), team, 0, 0, 0);
      for (const z of [-5, 0, 5]) {
        parts(launcher, cylinder(1.8, 1.8, 20, 6), steel, 8, 5, z, { z: Math.PI / 2 - 0.5 });
        parts(launcher, cone(1.8, 4, 6), glow, 18, 10, z, { z: -Math.PI / 2 });
      }
      launcher.position.set(0, 10, 0);
      group.add(launcher);
      break;
    }
    case "combat-engineer": {
      parts(group, box(18, 12, 20), metal, 0, 14, 0);
      parts(group, box(12, 6, 12), trim, 4, 21, 0);
      parts(group, box(5, 16, 5), dark, -6, 6, 8, { z: 0.2 });
      parts(group, box(5, 16, 5), dark, -6, 6, -8, { z: 0.2 });
      parts(group, box(5, 16, 5), dark, 6, 6, 7, { z: -0.18 });
      parts(group, box(5, 16, 5), dark, 6, 6, -7, { z: -0.18 });
      parts(group, box(4, 14, 4), metal, -12, 18, 0, { z: 0.6 });
      parts(group, box(10, 3, 3), metal, -18, 24, 0);
      parts(group, box(12, 4, 12), glow, 0, 11, 0);
      addTeamStripe(group, palette, 10, 8, 20);
      break;
    }
    case "gunship": {
      parts(group, box(16, 10, 30), metal, 0, 14, 0);
      parts(group, new THREE.CapsuleGeometry(6, 18, 3, 6), team, 0, 16, 4, { x: Math.PI / 2 });
      parts(group, box(38, 2, 6), dark, 0, 16, -4);
      parts(group, cylinder(0.8, 0.8, 10, 4), dark, 0, 22, -4);
      const rotor = new THREE.Group();
      rotor.name = "rotor";
      parts(rotor, box(46, 0.8, 3), metal, 0, 0, 0);
      parts(rotor, box(3, 0.8, 46), metal, 0, 0, 0);
      rotor.position.set(0, 27, -4);
      group.add(rotor);
      parts(group, box(4, 8, 4), dark, 0, 8, 8);
      parts(group, cylinder(1.4, 1.4, 16, 6), steel, 0, 10, 14, { x: Math.PI / 2 });
      parts(group, box(6, 3, 6), glow, 0, 14, -13);
      addTeamStripe(group, palette, 10, 12, 18);
      break;
    }
    case "bomber": {
      parts(group, box(14, 8, 34), metal, 0, 16, 0);
      const wing = new THREE.Shape();
      wing.moveTo(0, -16);
      wing.lineTo(30, 10);
      wing.lineTo(30, 16);
      wing.lineTo(0, 10);
      wing.lineTo(-30, 16);
      wing.lineTo(-30, 10);
      wing.closePath();
      const wingGeometry = new THREE.ExtrudeGeometry(wing, { depth: 3, bevelEnabled: false });
      wingGeometry.rotateX(Math.PI / 2);
      parts(group, wingGeometry, team, 0, 15, 0);
      parts(group, box(10, 6, 10), dark, 0, 19, -6);
      for (const x of [-12, 12]) {
        parts(group, cylinder(3, 3, 12, 6), dark, x, 13, 2);
        parts(group, new THREE.CircleGeometry(3, 6), glow, x, 13, 8.2);
      }
      parts(group, box(5, 4, 8), glow, 0, 16, -17);
      break;
    }
    case "interceptor": {
      parts(group, cone(5, 30, 5), metal, 0, 18, 0, { x: Math.PI / 2 });
      const wing = new THREE.Shape();
      wing.moveTo(0, -12);
      wing.lineTo(18, 12);
      wing.lineTo(6, 14);
      wing.lineTo(0, 8);
      wing.lineTo(-6, 14);
      wing.lineTo(-18, 12);
      wing.closePath();
      const wingGeometry = new THREE.ExtrudeGeometry(wing, { depth: 2, bevelEnabled: false });
      wingGeometry.rotateX(Math.PI / 2);
      parts(group, wingGeometry, team, 0, 18, 0);
      parts(group, box(4, 8, 10), dark, 0, 22, -6);
      parts(group, new THREE.CircleGeometry(3, 6), glow, 0, 18, -14);
      addTeamStripe(group, palette, 8, 6, 20);
      break;
    }
    default:
      parts(group, box(20, 10, 20), team, 0, 6, 0);
  }

  group.userData.kind = kind;
  return group;
}

/* ------------------------------------------------------------------ */
/* Buildings                                                           */
/* ------------------------------------------------------------------ */

export function createBuildingModel(kind: BuildingKind, palette: TeamPalette): THREE.Group {
  const group = new THREE.Group();
  // Structures are poured concrete and plated alloy: light-to-dark grey
  // dominates, and the faction colour is reserved for stripes, trims and
  // emblems so a base never reads as a solid block of team paint.
  const metal = metalMaterial(0x6c7276);
  const concrete = paintMaterial(0x8d9296);
  const steel = steelMaterial();
  const dark = darkMaterial(0x33373a);
  const shade = paintMaterial(0x4a4f53);
  const team = teamMaterial(palette);
  const glow = teamMaterial(palette, true);

  switch (kind) {
    case "command-center": {
      parts(group, box(250, 18, 250), dark, 0, 9, 0);
      parts(group, box(170, 46, 170), concrete, 0, 41, 0);
      parts(group, box(120, 24, 120), metal, 0, 76, 0);
      parts(group, box(60, 66, 60), shade, 0, 121, 0);
      parts(group, box(50, 10, 50), dark, 0, 158, 0);
      parts(group, cylinder(16, 22, 22, 8), metal, 0, 174, 0);
      parts(group, cylinder(1.4, 1.4, 40, 4), steel, 0, 200, 0);
      parts(group, new THREE.OctahedronGeometry(6, 0), glow, 0, 224, 0);
      for (const [x, z] of [[-110, 110], [110, 110], [-110, -110], [110, -110]]) {
        parts(group, box(34, 26, 34), metal, x, 13, z);
        parts(group, box(26, 3, 26), team, x, 28, z);
      }
      // Defensive missile pods.
      for (const x of [-70, 70]) {
        parts(group, box(18, 12, 28), dark, x, 60, 96);
        parts(group, cylinder(3, 3, 16, 6), glow, x, 66, 108, { x: -0.5 });
      }
      break;
    }
    case "extractor": {
      // Open gantry, not a solid slab: the rig must not cover the pit it is
      // extracting from. Feet sit on the cell corners outside the cutout and
      // the frame leaves the centre open down to the pit floor.
      const rig = new THREE.Group();
      rig.scale.setScalar(0.49);
      for (const [x, z] of [
        [-50, -50],
        [50, -50],
        [-50, 50],
        [50, 50]
      ]) {
        parts(rig, box(20, 6, 20), dark, x, 3, z);
        parts(rig, box(8, 50, 8), metal, x, 31, z);
      }
      // Deck frame: four beams around an open centre.
      parts(rig, box(110, 8, 10), metal, 0, 58, -50);
      parts(rig, box(110, 8, 10), metal, 0, 58, 50);
      parts(rig, box(10, 8, 110), metal, -50, 58, 0);
      parts(rig, box(10, 8, 110), metal, 50, 58, 0);
      // Drill pipe hanging into the excavation.
      parts(rig, cylinder(5, 7, 80, 8), steel, 0, 20, 0);
      parts(rig, cylinder(9, 7, 18, 8), metal, 0, 54, 0);
      // Pump and lifting frame stay above the deck.
      const pump = new THREE.Group();
      pump.name = "rotor";
      parts(pump, box(9, 32, 9), metal, 0, 0, 0);
      parts(pump, box(9, 9, 32), metal, 0, 0, 0);
      pump.position.set(0, 66, 0);
      rig.add(pump);
      parts(rig, cylinder(8, 12, 16, 8), shade, 0, 70, 0);
      parts(rig, cylinder(9, 9, 7, 10), glow, 0, 84, 0);
      parts(rig, box(78, 9, 11), metal, 0, 89, 0);
      addTeamStripe(rig, palette, 44, 54, 58);
      group.add(rig);
      break;
    }
    case "fabricator": {
      parts(group, box(150, 12, 150), dark, 0, 6, 0);
      parts(group, box(110, 44, 110), concrete, 0, 34, 0);
      parts(group, box(80, 18, 80), metal, 0, 65, 0);
      parts(group, cylinder(16, 20, 30, 8), metal, 0, 82, 0);
      parts(group, cylinder(6, 6, 40, 6), dark, 0, 110, 0);
      parts(group, new THREE.OctahedronGeometry(8, 0), glow, 0, 132, 0);
      for (const [x, z] of [[-60, 50], [60, 50], [-60, -50], [60, -50]]) {
        parts(group, box(16, 10, 16), metal, x, 20, z);
      }
      addTeamStripe(group, palette, 70, 56, 46);
      break;
    }
    case "land-factory": {
      // One cell wide, two deep — a narrow assembly hall, not a city block.
      // The line runs north-south and the bay mouth faces +Z, the direction
      // finished units drive out of.
      parts(group, box(56, 10, 122), dark, 0, 5, 0);
      parts(group, box(46, 34, 110), concrete, 0, 27, -2);
      parts(group, box(40, 10, 98), shade, 0, 49, -2);
      parts(group, box(30, 4, 64), metal, 0, 55, -10);
      // Raised gantry rails on both flanks and the crane spanning them.
      for (const x of [-22, 22]) {
        parts(group, box(6, 40, 6), dark, x, 22, -48);
        parts(group, box(6, 40, 6), dark, x, 22, 34);
      }
      parts(group, box(50, 5, 8), steel, 0, 66, -48);
      parts(group, cylinder(3, 3, 16, 5), steel, 0, 58, -30);
      // Bay mouth: dark tunnel, lit lintel and hazard teeth.
      parts(group, box(34, 24, 10), dark, 0, 22, 56);
      parts(group, box(42, 6, 8), metal, 0, 38, 56);
      for (const x of [-13, 0, 13]) {
        parts(group, box(7, 14, 2), team, x, 20, 62);
      }
      parts(group, cylinder(3, 3, 92, 5), glow, -25, 12, 4, { x: Math.PI / 2 });
      parts(group, box(40, 2.4, 5), team, 0, 53, 40);
      break;
    }
    case "air-factory": {
      // Two cells wide, one deep: a long apron with a tower at each end.
      parts(group, box(122, 10, 54), dark, 0, 5, 0);
      parts(group, box(110, 16, 46), concrete, 0, 18, 0);
      parts(group, new THREE.CircleGeometry(22, 20), metal, 0, 26.5, 0, { x: -Math.PI / 2 });
      parts(group, new THREE.RingGeometry(17, 21, 20), shade, 0, 27, 0, { x: -Math.PI / 2 });
      for (const angle of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
        parts(group, box(14, 2.2, 4), team, Math.cos(angle) * 13, 27.6, Math.sin(angle) * 13, { y: -angle });
      }
      parts(group, new THREE.RingGeometry(7, 10, 16), glow, 0, 27, 0, { x: -Math.PI / 2 });
      for (const x of [-46, 46]) {
        parts(group, box(18, 34, 40), concrete, x, 30, 0);
        parts(group, box(14, 8, 32), metal, x, 50, 0);
        parts(group, box(5, 30, 5), dark, x, 68, -10);
        parts(group, new THREE.OctahedronGeometry(3, 0), glow, x, 84, -10);
        parts(group, box(15, 2.4, 15), team, x, 55, 0);
      }
      // Apron lamps down the long edge.
      for (const x of [-22, 0, 22]) {
        parts(group, box(6, 14, 6), dark, x, 26, -24);
        parts(group, box(10, 4, 10), glow, x, 35, -24);
      }
      break;
    }
    case "turret": {
      // Simplified silhouette: one wide fixed base, one rotating head, and the
      // barrel group that the upgrade tree swaps in. No external greebles, so
      // the level change reads instantly at battle zoom.
      parts(group, cylinder(46, 56, 14, 10), dark, 0, 7, 0);
      parts(group, cylinder(36, 44, 12, 10), concrete, 0, 19, 0);
      const turret = new THREE.Group();
      turret.name = "turret";
      turret.position.set(0, 30, 0);
      // Head: a faceted block with a painted hood stripe.
      parts(turret, box(52, 28, 48), concrete, 0, 0, 0);
      parts(turret, box(56, 8, 30), shade, 0, 16, 0);
      parts(turret, box(24, 3, 14), team, -6, 21, 0);
      parts(turret, box(22, 12, 22), dark, -24, -2, 0);
      // Barrel groups per upgrade path: single, twin (Gun 2), triple
      // (Gun 3 adds the centre tube), artillery mantlet and flame nozzle.
      const singleBarrel = parts(turret, cylinder(5, 5, 66, 8), steel, 36, 0, 0, { z: Math.PI / 2 });
      singleBarrel.name = "barrel-single";
      for (const z of [-10, 10]) {
        const barrel = parts(turret, cylinder(4.6, 4.6, 62, 8), steel, 34, 0, z, { z: Math.PI / 2 });
        barrel.name = "barrel-multi";
        barrel.visible = false;
      }
      const centreBarrel = parts(turret, cylinder(4.2, 4.2, 66, 8), steel, 36, 0, 0, { z: Math.PI / 2 });
      centreBarrel.name = "barrel-centre";
      centreBarrel.visible = false;
      // Elevated long gun: children inherit the barrel's recoil, so the muzzle
      // brake rides with it instead of being a separately animated part.
      const artyBarrel = parts(turret, cylinder(7, 7, 74, 10), steel, 30, 8, 0, { z: Math.PI / 2 + 0.18 });
      artyBarrel.name = "barrel-arty";
      artyBarrel.visible = false;
      parts(artyBarrel, cylinder(9.5, 9.5, 13, 10), dark, 0, -41, 0);
      const flameNozzle = parts(turret, cylinder(6, 10, 40, 10), steel, 28, 0, 0, { z: Math.PI / 2 });
      flameNozzle.name = "barrel-flame";
      flameNozzle.visible = false;
      parts(flameNozzle, cylinder(11, 11, 6, 10), dark, 0, -20, 0);
      group.add(turret);
      break;
    }
    case "aa-turret": {
      parts(group, cylinder(30, 38, 16, 8), dark, 0, 8, 0);
      parts(group, cylinder(20, 26, 12, 8), metal, 0, 20, 0);
      const launcher = new THREE.Group();
      launcher.name = "turret";
      parts(launcher, box(44, 20, 36), concrete, 0, 0, 0);
      parts(launcher, box(16, 2.4, 10), team, -8, 11, 0);
      for (const z of [-10, 0, 10]) {
        parts(launcher, cylinder(3, 3, 38, 6), steel, 12, 8, z, { z: -0.7 });
        parts(launcher, cone(3, 6, 6), glow, 28, 20, z, { z: -0.7 });
      }
      launcher.position.set(0, 32, 0);
      group.add(launcher);
      break;
    }
    case "repair-bay": {
      parts(group, box(170, 12, 170), dark, 0, 6, 0);
      parts(group, box(150, 46, 60), metal, 0, 35, -46);
      parts(group, box(150, 8, 70), shade, 0, 58, -40);
      parts(group, box(20, 54, 130), metal, -66, 39, 0);
      parts(group, box(20, 54, 130), metal, 66, 39, 0);
      parts(group, box(130, 8, 16), shade, 0, 62, 0);
      parts(group, box(120, 3, 120), glow, 0, 13, 6);
      for (const x of [-30, 0, 30]) {
        parts(group, cylinder(3, 3, 50, 6), steel, x, 34, 40, { x: Math.PI / 2 });
      }
      addTeamStripe(group, palette, 90, 62, 30);
      break;
    }
    case "laser-defense": {
      parts(group, cylinder(26, 34, 18, 8), dark, 0, 9, 0);
      parts(group, box(30, 70, 30), metal, 0, 50, 0);
      parts(group, box(44, 16, 44), shade, 0, 88, 0);
      const lens = new THREE.Group();
      lens.name = "turret";
      parts(lens, sphere(15, 12), glow, 0, 0, 0);
      parts(lens, cylinder(17, 17, 4, 12), metal, 0, 8, 0);
      for (const angle of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
        parts(lens, box(6, 18, 6), dark, Math.cos(angle) * 20, 2, Math.sin(angle) * 20);
      }
      lens.position.set(0, 112, 0);
      group.add(lens);
      addTeamStripe(group, palette, 20, 0, 34);
      break;
    }
    default:
      parts(group, box(100, 40, 100), concrete, 0, 20, 0);
  }

  group.userData.kind = kind;
  return group;
}

/**
 * Applies upgrade-level details that differ only in silhouette. The turret
 * walks a small upgrade tree: Gun 2 fits the twin cannon (alternating
 * barrels), Gun 3 adds a centre tube, Artillery swaps in the long elevated
 * mount, and Fire fits the short splash projector. Levels outside those paths
 * leave the single barrel in place.
 */
export function applyBuildingLevelVisuals(group: THREE.Object3D, level: number): void {
  const twin = level === 2 || level === 3;
  const triple = level === 3;
  const arty = level === 4;
  const flame = level === 5;
  group.traverse((child) => {
    switch (child.name) {
      case "barrel-single":
        child.visible = level <= 1;
        break;
      case "barrel-multi":
        child.visible = twin;
        break;
      case "barrel-centre":
        child.visible = triple;
        break;
      case "barrel-arty":
        child.visible = arty;
        break;
      case "barrel-flame":
        child.visible = flame;
        break;
      default:
        break;
    }
  });
}
