import * as THREE from "three";
import type { BuildingKind, TeamId, UnitKind } from "../../game/types";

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

export const TEAM_PALETTES: Record<TeamId, TeamPalette> = {
  0: { primary: 0x9e3226, glow: 0xff6a44, trim: 0x2a1a16, name: "Crimson" },
  1: { primary: 0x22508f, glow: 0x63a9ff, trim: 0x121c2e, name: "Azure" }
};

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

export function metalMaterial(color = 0x4b4f52, emissive = 0x000000, emissiveIntensity = 0): THREE.MeshStandardMaterial {
  const key = `metal:${color}:${emissive}:${emissiveIntensity}`;
  const cached = materialCache.get(key);
  if (cached) return cached as THREE.MeshStandardMaterial;
  const material = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.78,
    metalness: 0.35,
    flatShading: true,
    emissive,
    emissiveIntensity
  });
  materialCache.set(key, material);
  return material;
}

function teamMaterial(palette: TeamPalette, glow = false): THREE.MeshStandardMaterial {
  return metalMaterial(glow ? palette.glow : palette.primary, glow ? palette.glow : 0x000000, glow ? 1.1 : 0);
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

function addShadow(group: THREE.Group, radius: number): void {
  const material = new THREE.MeshBasicMaterial({
    color: 0x000000,
    transparent: true,
    opacity: 0.24,
    depthWrite: false
  });
  const mesh = new THREE.Mesh(new THREE.CircleGeometry(radius, 16), material);
  mesh.name = "shadow";
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.6;
  mesh.renderOrder = 1;
  group.add(mesh);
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
  const dark = metalMaterial(0x2c2f31);
  const team = teamMaterial(palette);
  const glow = teamMaterial(palette, true);
  const trim = metalMaterial(0x7d4a2f);

  switch (kind) {
    case "builder": {
      parts(group, box(20, 8, 26), metal, 0, 5, 0);
      parts(group, box(14, 8, 10), trim, 7, 10, 0);
      parts(group, box(6, 6, 8), dark, -10, 9, 0);
      parts(group, box(3, 12, 3), metal, -6, 14, 0, { z: 0.5 });
      parts(group, box(12, 3, 3), metal, -14, 20, 0, { z: 0.15 });
      parts(group, box(20, 2, 20), dark, 0, 1.5, 0);
      addTeamStripe(group, palette, 12, 9, 9);
      addShadow(group, 18);
      break;
    }
    case "scout": {
      parts(group, box(22, 6, 16), metal, 0, 5, 0);
      parts(group, box(10, 5, 12), trim, 3, 9, 0);
      parts(group, cylinder(1.6, 1.6, 22, 6), dark, 6, 10, 0, { z: Math.PI / 2 });
      for (const [x, z] of [[8, 8], [8, -8], [-8, 8], [-8, -8]]) {
        parts(group, cylinder(4, 4, 4, 8), dark, x, 4, z, { z: Math.PI / 2 });
      }
      parts(group, box(4, 3, 4), glow, -10, 8, 0);
      addTeamStripe(group, palette, 10, 6, 8);
      addShadow(group, 16);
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
      parts(turret, cylinder(2, 2, 30, 6), dark, 15, 2, 0, { z: Math.PI / 2 });
      turret.position.set(0, 13, 0);
      group.add(turret);
      addTeamStripe(group, palette, 16, 14, 9);
      addShadow(group, 22);
      break;
    }
    case "hover-tank": {
      parts(group, box(24, 8, 26), metal, 0, 9, 0);
      parts(group, box(28, 3, 32), team, 0, 4, 0);
      parts(group, box(24, 3, 26), glow, 0, 1, 0);
      const turret = new THREE.Group();
      turret.name = "turret";
      parts(turret, cylinder(9, 10, 6, 6), dark, 0, 0, 0);
      parts(turret, cylinder(1.6, 1.6, 24, 6), metal, 12, 1, 0, { z: Math.PI / 2 });
      turret.position.set(0, 14, 0);
      group.add(turret);
      addTeamStripe(group, palette, 12, 12, 12);
      addShadow(group, 20);
      break;
    }
    case "artillery": {
      parts(group, box(24, 8, 30), metal, 0, 7, 0);
      parts(group, box(20, 5, 22), dark, 0, 2, 0);
      const turret = new THREE.Group();
      turret.name = "turret";
      parts(turret, box(16, 9, 16), team, 0, 0, 0);
      parts(turret, cylinder(2.4, 2.4, 44, 6), dark, 20, 3, 0, { z: Math.PI / 2 - 0.16 });
      parts(turret, cylinder(3.4, 3.4, 6, 6), metal, 40, 7, 0, { z: Math.PI / 2 - 0.16 });
      turret.position.set(0, 12, 0);
      group.add(turret);
      addTeamStripe(group, palette, 14, 12, 8);
      addShadow(group, 20);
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
      parts(turret, cylinder(2.2, 2.2, 36, 6), dark, 22, 3, 6, { z: Math.PI / 2 });
      parts(turret, cylinder(2.2, 2.2, 36, 6), dark, 22, 3, -6, { z: Math.PI / 2 });
      turret.position.set(0, 15, 0);
      group.add(turret);
      addTeamStripe(group, palette, 20, 17, 10);
      addShadow(group, 26);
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
      parts(turret, cylinder(1.6, 2.6, 22, 6), metal, 14, 3, 0, { z: Math.PI / 2 });
      turret.position.set(0, 13, 0);
      group.add(turret);
      addShadow(group, 22);
      break;
    }
    case "missile-vehicle": {
      parts(group, box(24, 7, 30), metal, 0, 6, 0);
      parts(group, box(20, 4, 22), dark, 0, 2, 0);
      const launcher = new THREE.Group();
      launcher.name = "turret";
      parts(launcher, box(16, 8, 18), team, 0, 0, 0);
      for (const z of [-5, 0, 5]) {
        parts(launcher, cylinder(1.8, 1.8, 20, 6), dark, 8, 5, z, { z: Math.PI / 2 - 0.5 });
        parts(launcher, cone(1.8, 4, 6), glow, 18, 10, z, { z: -Math.PI / 2 });
      }
      launcher.position.set(0, 10, 0);
      group.add(launcher);
      addShadow(group, 20);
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
      addShadow(group, 18);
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
      parts(group, cylinder(1.4, 1.4, 16, 6), dark, 0, 10, 14, { x: Math.PI / 2 });
      parts(group, box(6, 3, 6), glow, 0, 14, -13);
      addTeamStripe(group, palette, 10, 12, 18);
      addShadow(group, 22);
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
      addShadow(group, 26);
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
      addShadow(group, 20);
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
  const metal = metalMaterial(0x565b5e);
  const dark = metalMaterial(0x2e3134);
  const rust = metalMaterial(0x74452c);
  const team = teamMaterial(palette);
  const glow = teamMaterial(palette, true);

  switch (kind) {
    case "command-center": {
      parts(group, box(250, 18, 250), dark, 0, 9, 0);
      parts(group, box(170, 46, 170), rust, 0, 41, 0);
      parts(group, box(120, 24, 120), metal, 0, 76, 0);
      parts(group, box(60, 66, 60), team, 0, 121, 0);
      parts(group, box(50, 10, 50), dark, 0, 158, 0);
      parts(group, cylinder(16, 22, 22, 8), metal, 0, 174, 0);
      parts(group, cylinder(1.4, 1.4, 40, 4), dark, 0, 200, 0);
      parts(group, new THREE.OctahedronGeometry(6, 0), glow, 0, 224, 0);
      for (const [x, z] of [[-110, 110], [110, 110], [-110, -110], [110, -110]]) {
        parts(group, box(34, 26, 34), metal, x, 13, z);
        parts(group, cylinder(7, 9, 12, 6), team, x, 28, z);
      }
      // Defensive missile pods.
      for (const x of [-70, 70]) {
        parts(group, box(18, 12, 28), dark, x, 60, 96);
        parts(group, cylinder(3, 3, 16, 6), glow, x, 66, 108, { x: -0.5 });
      }
      addShadow(group, 180);
      break;
    }
    case "extractor": {
      // Extractors occupy one cell now. Build the old rig at a smaller scale
      // so the silhouette still reads as machinery without overflowing the
      // pool tile onto neighbouring ground.
      const rig = new THREE.Group();
      rig.scale.setScalar(0.49);
      parts(rig, box(106, 10, 106), dark, 0, 5, 0);
      parts(rig, box(82, 8, 82), metal, 0, 14, 0);
      for (const [x, z] of [[-34, -34], [34, -34], [-34, 34], [34, 34]]) {
        parts(rig, box(8, 48, 8), rust, x, 38, z);
      }
      parts(rig, box(78, 9, 11), metal, 0, 62, 0);
      parts(rig, cylinder(8, 12, 16, 8), team, 0, 30, 0);
      const pump = new THREE.Group();
      pump.name = "rotor";
      parts(pump, box(9, 32, 9), metal, 0, 0, 0);
      parts(pump, box(9, 9, 32), metal, 0, 0, 0);
      pump.position.set(0, 48, 0);
      rig.add(pump);
      parts(rig, cylinder(9, 9, 7, 10), glow, 0, 20, 0);
      parts(rig, cylinder(27, 31, 6, 10), dark, 0, 7, 0, { x: Math.PI / 2 });
      addTeamStripe(rig, palette, 36, 49, 14);
      group.add(rig);
      addShadow(group, 30);
      break;
    }
    case "fabricator": {
      parts(group, box(150, 12, 150), dark, 0, 6, 0);
      parts(group, box(110, 44, 110), rust, 0, 34, 0);
      parts(group, box(80, 18, 80), metal, 0, 65, 0);
      parts(group, cylinder(16, 20, 30, 8), metal, 0, 82, 0);
      parts(group, cylinder(6, 6, 40, 6), dark, 0, 110, 0);
      parts(group, new THREE.OctahedronGeometry(8, 0), glow, 0, 132, 0);
      for (const [x, z] of [[-60, 50], [60, 50], [-60, -50], [60, -50]]) {
        parts(group, box(16, 10, 16), metal, x, 20, z);
      }
      addTeamStripe(group, palette, 70, 56, 46);
      addShadow(group, 84);
      break;
    }
    case "land-factory": {
      parts(group, box(250, 14, 250), dark, 0, 7, 0);
      parts(group, box(230, 56, 230), metal, 0, 42, 0);
      parts(group, box(210, 20, 210), rust, 0, 78, 0);
      parts(group, box(170, 12, 170), team, 0, 94, 0);
      parts(group, box(90, 40, 30), dark, 0, 34, 118);
      parts(group, box(100, 8, 40), metal, 0, 58, 118);
      parts(group, box(24, 8, 130), rust, -94, 96, 0);
      parts(group, box(8, 60, 8), dark, -94, 70, -40);
      parts(group, cylinder(6, 6, 48, 6), glow, 0, 32, 124, { z: Math.PI / 2 });
      for (const z of [-70, -20, 30]) {
        parts(group, box(200, 4, 16), metal, 0, 90, z);
      }
      addTeamStripe(group, palette, 120, 120, 40);
      addShadow(group, 170);
      break;
    }
    case "air-factory": {
      parts(group, box(240, 12, 240), dark, 0, 6, 0);
      parts(group, new THREE.CircleGeometry(100, 24), metal, 0, 12.5, 0, { x: -Math.PI / 2 });
      parts(group, new THREE.RingGeometry(84, 96, 24), team, 0, 13, 0, { x: -Math.PI / 2 });
      parts(group, new THREE.RingGeometry(40, 50, 20), glow, 0, 13, 0, { x: -Math.PI / 2 });
      parts(group, box(60, 60, 60), rust, -86, 42, -86);
      parts(group, box(52, 16, 52), metal, -86, 80, -86);
      parts(group, box(10, 80, 10), dark, -86, 128, -86);
      parts(group, new THREE.OctahedronGeometry(5, 0), glow, -86, 172, -86);
      for (const [x, z] of [[92, 92], [92, -92]]) {
        parts(group, box(28, 40, 28), metal, x, 26, z);
        parts(group, box(20, 6, 20), team, x, 48, z);
      }
      addShadow(group, 170);
      break;
    }
    case "turret": {
      parts(group, cylinder(34, 42, 16, 8), dark, 0, 8, 0);
      parts(group, cylinder(24, 30, 14, 8), metal, 0, 22, 0);
      const turret = new THREE.Group();
      turret.name = "turret";
      parts(turret, box(40, 26, 44), team, 0, 0, 0);
      parts(turret, box(14, 16, 20), dark, -18, 4, 0);
      const singleBarrel = parts(turret, cylinder(4, 4, 56, 6), metal, 30, 2, 0, { z: Math.PI / 2 });
      singleBarrel.name = "barrel-single";
      for (const z of [-8, 8]) {
        const barrel = parts(turret, cylinder(4, 4, 56, 6), metal, 30, 2, z, { z: Math.PI / 2 });
        barrel.name = "barrel-multi";
        barrel.visible = false;
      }
      turret.position.set(0, 36, 0);
      group.add(turret);
      addShadow(group, 44);
      break;
    }
    case "aa-turret": {
      parts(group, cylinder(30, 38, 16, 8), dark, 0, 8, 0);
      parts(group, cylinder(20, 26, 12, 8), metal, 0, 20, 0);
      const launcher = new THREE.Group();
      launcher.name = "turret";
      parts(launcher, box(44, 20, 36), team, 0, 0, 0);
      for (const z of [-10, 0, 10]) {
        parts(launcher, cylinder(3, 3, 38, 6), dark, 12, 8, z, { z: -0.7 });
        parts(launcher, cone(3, 6, 6), glow, 28, 20, z, { z: -0.7 });
      }
      launcher.position.set(0, 32, 0);
      group.add(launcher);
      addShadow(group, 40);
      break;
    }
    case "repair-bay": {
      parts(group, box(170, 12, 170), dark, 0, 6, 0);
      parts(group, box(150, 46, 60), metal, 0, 35, -46);
      parts(group, box(150, 8, 70), rust, 0, 58, -40);
      parts(group, box(20, 54, 130), metal, -66, 39, 0);
      parts(group, box(20, 54, 130), metal, 66, 39, 0);
      parts(group, box(130, 8, 16), rust, 0, 62, 0);
      parts(group, box(120, 3, 120), glow, 0, 13, 6);
      for (const x of [-30, 0, 30]) {
        parts(group, cylinder(3, 3, 50, 6), dark, x, 34, 40, { x: Math.PI / 2 });
      }
      addTeamStripe(group, palette, 90, 62, 30);
      addShadow(group, 110);
      break;
    }
    case "laser-defense": {
      parts(group, cylinder(26, 34, 18, 8), dark, 0, 9, 0);
      parts(group, box(30, 70, 30), metal, 0, 50, 0);
      parts(group, box(44, 16, 44), rust, 0, 88, 0);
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
      addShadow(group, 46);
      break;
    }
    default:
      parts(group, box(100, 40, 100), team, 0, 20, 0);
  }

  group.userData.kind = kind;
  return group;
}

/**
 * Applies upgrade-level details that differ only in silhouette. The turret
 * starts with a single centred barrel; its first upgrade swaps that for the
 * twin cannon.
 */
export function applyBuildingLevelVisuals(group: THREE.Object3D, level: number): void {
  const twin = level >= 2;
  group.traverse((child) => {
    if (child.name === "barrel-single") child.visible = !twin;
    else if (child.name === "barrel-multi") child.visible = twin;
  });
}
