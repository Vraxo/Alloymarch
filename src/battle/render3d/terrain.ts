import * as THREE from "three";
import { TERRAIN_GROUND, TERRAIN_LAVA, TERRAIN_POOL, TERRAIN_ROCK, TERRAIN_WATER, type MatchMap } from "../../game/types";
import { buildWaterTextures } from "./waterTexture";
import { isSharedSurfaceTexture, surfaceTexture } from "./textures";

/**
 * Terrain is one vertex-coloured mesh plus instanced rocks and recessed
 * resource pits. Static geometry is built once per match; nothing here changes
 * per tick.
 */
export interface TerrainView {
  group: THREE.Group;
  update: (dt: number) => void;
  dispose: () => void;
}

/**
 * A 12x12 lattice per ground cell gives a continuous, uniform lawn rather than
 * scattered clumps. Three crossed cards per tuft keep the whole field in one
 * instanced draw call. The cards are deliberately short and tinted close to
 * the ground colour, so they read as turf nap instead of pale individual
 * blades.
 */
const GRASS_PER_TILE = 144;
const GRASS_COLUMNS = 12;

export function createTerrain(map: MatchMap): TerrainView {
  const group = new THREE.Group();
  const width = map.width * map.tileSize;
  const height = map.height * map.tileSize;

  /* ---------------- ground ---------------- */

  const segmentsX = map.width * 2;
  const segmentsY = map.height * 2;
  const geometry = new THREE.PlaneGeometry(width, height, segmentsX, segmentsY);
  geometry.rotateX(-Math.PI / 2);

  const colors: number[] = [];
  const position = geometry.getAttribute("position");
  const verdant = map.theme === "verdant";
  const sand = new THREE.Color(verdant ? 0x557f3f : 0x4d6b39);
  const rock = new THREE.Color(0x6a635a);
  // Pool-adjacent ground stays grass-toned: the pit geometry supplies the
  // darkness. Tinting shared boundary vertices black bled into a blurry halo
  // around every hole.
  const pool = new THREE.Color(verdant ? 0x425c2f : 0x3a4d29);
  // Beds stay dark and neutral. Colouring the ground beneath water/lava teal
  // or orange bleeds through the shared shoreline vertices as a glowing halo.
  const waterBed = new THREE.Color(0x173029);
  const lavaBed = new THREE.Color(0x2e1c15);
  for (let index = 0; index < position.count; index += 1) {
    const x = position.getX(index);
    const z = position.getZ(index);
    const worldX = x + width / 2;
    const worldZ = z + height / 2;
    const tx = Math.floor(worldX / map.tileSize);
    const ty = Math.floor(worldZ / map.tileSize);
    const terrain = map.terrain[Math.min(map.height - 1, Math.max(0, ty)) * map.width + Math.min(map.width - 1, Math.max(0, tx))];
    const noise = hash2(tx, ty);
    const color = new THREE.Color();
    if (terrain === TERRAIN_ROCK) color.copy(rock).offsetHSL(0, 0, (noise - 0.5) * 0.08);
    else if (terrain === TERRAIN_POOL) color.copy(pool);
    else if (terrain === TERRAIN_WATER) color.copy(waterBed).offsetHSL(0, 0, (noise - 0.5) * 0.03);
    else if (terrain === TERRAIN_LAVA) color.copy(lavaBed).offsetHSL(0, 0, (noise - 0.5) * 0.04);
    else {
      // The field is one continuous lawn. Patch variation at tile scale read
      // as bald spots and banding; all surface variation now comes from the
      // short-grass detail map and the instanced blades.
      color.copy(sand);
    }
    colors.push(color.r, color.g, color.b);
  }
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();

  const groundDetail = createGroundDetail(map.theme === "ashen");
  if (groundDetail) {
    groundDetail.repeat.set(width / (map.tileSize * 4), height / (map.tileSize * 4));
  }
  // The ground is an opaque mesh with alpha-tested circular holes. Unlike
  // deleting triangles this gives a clean per-pixel cut that stays inside the
  // pool cell and does not depend on the terrain grid resolution.
  const poolCutout = createPoolCutout(map);
  const groundMaterial = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
    metalness: 0.05,
    flatShading: false,
    ...(poolCutout ? { alphaMap: poolCutout, alphaTest: 0.5 } : {}),
    ...(groundDetail ? { map: groundDetail, bumpMap: groundDetail, bumpScale: 0.45, roughnessMap: groundDetail } : {})
  });
  const ground = new THREE.Mesh(geometry, groundMaterial);
  // Geometry is centred on the origin while map/rock/pool coordinates are
  // zero-based, so shift it onto the actual map footprint.
  ground.position.set(width / 2, 0, height / 2);
  ground.receiveShadow = true;
  group.add(ground);

  // Outer apron so the map does not end in a void.
  const apronDetail = surfaceTexture("ground", 18, 18);
  const apron = new THREE.Mesh(
    new THREE.PlaneGeometry(width * 2.4, height * 2.4),
    new THREE.MeshStandardMaterial({
      color: verdant ? 0x2b3b22 : 0x293522,
      roughness: 1,
      ...(apronDetail ? { map: apronDetail, bumpMap: apronDetail, bumpScale: 1.4 } : {})
    })
  );
  apron.rotation.x = -Math.PI / 2;
  apron.position.set(width / 2, -2.5, height / 2);
  apron.receiveShadow = true;
  group.add(apron);

  /* ---------------- water and lava surfaces ---------------- */

  const waterTiles: { x: number; y: number }[] = [];
  const lavaTiles: { x: number; y: number }[] = [];
  for (let ty = 0; ty < map.height; ty += 1) {
    for (let tx = 0; tx < map.width; tx += 1) {
      const tile = map.terrain[ty * map.width + tx];
      if (tile === TERRAIN_WATER) waterTiles.push({ x: tx, y: ty });
      else if (tile === TERRAIN_LAVA) lavaTiles.push({ x: tx, y: ty });
    }
  }

  let updateWater: ((dt: number) => void) | null = null;
  if (waterTiles.length > 0) {
    const surface = createWaterSurface(map, waterTiles);
    if (surface) {
      group.add(surface.mesh);
      updateWater = surface.update;
    }
  }

  const surfaceGeometry = new THREE.PlaneGeometry(map.tileSize * 1.005, map.tileSize * 1.005);
  surfaceGeometry.rotateX(-Math.PI / 2);
  const surfaceMatrix = new THREE.Matrix4();
  if (lavaTiles.length > 0) {
    const lavaDetail = surfaceTexture("rock", 1);
    const lavaMesh = new THREE.InstancedMesh(
      surfaceGeometry,
      new THREE.MeshStandardMaterial({
        color: 0xd5531e,
        emissive: 0x9a2600,
        emissiveIntensity: 1.35,
        roughness: 0.74,
        ...(lavaDetail ? { map: lavaDetail, bumpMap: lavaDetail, bumpScale: 1.2 } : {})
      }),
      lavaTiles.length
    );
    lavaTiles.forEach((tile, index) => {
      surfaceMatrix.makeTranslation((tile.x + 0.5) * map.tileSize, 1.45, (tile.y + 0.5) * map.tileSize);
      lavaMesh.setMatrixAt(index, surfaceMatrix);
    });
    lavaMesh.instanceMatrix.needsUpdate = true;
    lavaMesh.receiveShadow = true;
    group.add(lavaMesh);
  }

  /* ---------------- rocks ---------------- */

  const rockTiles: { x: number; y: number }[] = [];
  for (let ty = 0; ty < map.height; ty += 1) {
    for (let tx = 0; tx < map.width; tx += 1) {
      if (map.terrain[ty * map.width + tx] === TERRAIN_ROCK) rockTiles.push({ x: tx, y: ty });
    }
  }

  const rockGeometry = new THREE.IcosahedronGeometry(1, 0);
  const rockDetail = surfaceTexture("rock", 1);
  const rockMaterial = new THREE.MeshStandardMaterial({
    color: 0x67605a,
    roughness: 0.95,
    metalness: 0.08,
    flatShading: true,
    ...(rockDetail ? { map: rockDetail, bumpMap: rockDetail, bumpScale: 2.2 } : {})
  });
  // One boulder per rock cell, sized so its footprint stays inside that cell.
  // Grouping two or three per cell made the obstacle look like a rock pile
  // spanning several tiles; a single uniform rock reads as a wall of small
  // blockers, which is what the terrain grid actually is.
  const rockMesh = new THREE.InstancedMesh(rockGeometry, rockMaterial, Math.max(1, rockTiles.length));
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const positionVector = new THREE.Vector3();
  let instance = 0;
  for (const tile of rockTiles) {
    const cell = map.tileSize;
    // Radius well inside half a cell, so neighbours never overlap.
    const size = cell * (0.34 + hash2(tile.x * 7, tile.y * 11) * 0.06);
    positionVector.set(
      (tile.x + 0.5) * cell,
      size * 0.42,
      (tile.y + 0.5) * cell
    );
    // Yaw only: a tilted boulder breaks the grid silhouette.
    quaternion.setFromEuler(new THREE.Euler(0, hash2(tile.y, tile.x) * Math.PI, 0));
    scale.set(size, size * (0.72 + hash2(tile.x, tile.y + 9) * 0.2), size);
    matrix.compose(positionVector, quaternion, scale);
    rockMesh.setMatrixAt(instance, matrix);
    instance += 1;
  }
  rockMesh.count = instance;
  rockMesh.name = "rock-field";
  rockMesh.instanceMatrix.needsUpdate = true;
  rockMesh.receiveShadow = true;
  rockMesh.castShadow = true;
  group.add(rockMesh);

  /* ---------------- grass ---------------- */

  // The lawn covers every open ground cell. The *pool cell itself* is dressed
  // by the collar geometry below, not by extra grass around it.
  const grass = createGrassField(map, verdant, planGrassCells(map));
  if (grass) group.add(grass);

  /* ---------------- resource pools ---------------- */

  const poolPits = new THREE.Group();
  poolPits.name = "resource-pits";
  const pitDetail = surfaceTexture("rock", 2);
  const pitMaterial = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.96,
    metalness: 0.02,
    flatShading: true,
    side: THREE.DoubleSide,
    ...(pitDetail ? { map: pitDetail, bumpMap: pitDetail, bumpScale: 1.8 } : {})
  });
  for (const anchor of map.pools) {
    const pit = new THREE.Mesh(createPoolPitGeometry(map.tileSize * 0.475), pitMaterial);
    pit.position.set((anchor.x + 0.5) * map.tileSize, 0, (anchor.y + 0.5) * map.tileSize);
    pit.receiveShadow = true;
    poolPits.add(pit);

    // The cell around the hexagon, shaped into a shallow collar. Sharing the
    // pit's own material keeps the two reading as one excavated basin.
    const lid = new THREE.Mesh(createPoolCellLid(map.tileSize), pitMaterial);
    lid.position.copy(pit.position);
    lid.receiveShadow = true;
    lid.name = "pool-cell-collar";
    poolPits.add(lid);
  }
  group.add(poolPits);

  // No spoil heaps around the lip: each pool is a clean, perfect hexagon cut
  // into the ground, matching the hexagon on the minimap.

  /* ---------------- scattered debris ---------------- */

  const debrisGeometry = new THREE.BoxGeometry(1, 1, 1);
  const debrisDetail = surfaceTexture("rock", 1);
  const debrisMaterial = new THREE.MeshStandardMaterial({
    color: 0x5d564c,
    roughness: 0.9,
    ...(debrisDetail ? { map: debrisDetail, bumpMap: debrisDetail, bumpScale: 1.5 } : {})
  });
  const debris = new THREE.InstancedMesh(debrisGeometry, debrisMaterial, 260);
  let debrisCount = 0;
  for (let attempt = 0; attempt < 1200 && debrisCount < 260; attempt += 1) {
    const tx = 3 + hash2(attempt, 91) * (map.width - 6);
    const ty = 3 + hash2(attempt, 173) * (map.height - 6);
    // Debris belongs on dry ground only; otherwise it pokes through water and
    // lava surfaces as floating brown blocks.
    if (map.terrain[Math.floor(ty) * map.width + Math.floor(tx)] !== TERRAIN_GROUND) continue;
    const size = 2 + hash2(attempt, 37) * 5;
    positionVector.set(tx * map.tileSize, size * 0.3, ty * map.tileSize);
    quaternion.setFromEuler(new THREE.Euler(0, hash2(tx, ty) * Math.PI, 0));
    scale.set(size * 1.6, size * 0.6, size);
    matrix.compose(positionVector, quaternion, scale);
    debris.setMatrixAt(debrisCount++, matrix);
  }
  debris.count = debrisCount;
  debris.instanceMatrix.needsUpdate = true;
  group.add(debris);

  return {
    group,
    update: (dt: number) => updateWater?.(dt),
    dispose: () => {
      group.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
        const disposeMaterial = (entry: THREE.Material): void => {
          const standard = entry as THREE.MeshStandardMaterial;
          if (!isSharedSurfaceTexture(standard.map)) standard.map?.dispose();
          if (!isSharedSurfaceTexture(standard.alphaMap)) standard.alphaMap?.dispose();
          if (!isSharedSurfaceTexture(standard.bumpMap)) standard.bumpMap?.dispose();
          entry.dispose();
        };
        if (Array.isArray(material)) material.forEach(disposeMaterial);
        else if (material) disposeMaterial(material);
      });
    }
  };
}

export interface GrassCellPlan {
  /** Every open ground cell; gets the dense short lawn. */
  lawn: { x: number; y: number }[];
}

/**
 * Decide which cells carry grass.
 *
 * The map generator clears a one-tile apron around every pool, so the ring
 * around an extraction site is legal ground with nothing on it. Leaving those
 * cells bare is what made every pool sit in a bald patch, so the apron is
 * dressed like any other lawn cell and a band of taller blades frames the lip.
 */
export function planGrassCells(map: MatchMap): GrassCellPlan {
  const plan: GrassCellPlan = { lawn: [] };
  for (let ty = 0; ty < map.height; ty += 1) {
    for (let tx = 0; tx < map.width; tx += 1) {
      // Pools, water, lava and rock tops stay bare.
      if (map.terrain[ty * map.width + tx] !== TERRAIN_GROUND) continue;
      plan.lawn.push({ x: tx, y: ty });
    }
  }
  return plan;
}

/**
 * Instanced short grass: a dense lattice of three-card tufts in one flat
 * colour. Static geometry, one draw call for the whole field. Tufts never cast
 * shadows (the sun's shadow map cannot resolve them) but do receive them.
 */
function createGrassField(map: MatchMap, verdant: boolean, plan: GrassCellPlan): THREE.InstancedMesh | null {
  if (typeof document === "undefined") return null;
  let groundTiles = 0;
  for (const terrain of map.terrain) {
    if (terrain === TERRAIN_GROUND) groundTiles += 1;
  }
  if (groundTiles === 0) return null;

  const texture = createGrassTexture();
  if (!texture) return null;
  const material = new THREE.MeshStandardMaterial({
    color: verdant ? 0x678c4c : 0x74804e,
    map: texture.color,
    alphaMap: texture.alpha,
    alphaTest: 0.32,
    side: THREE.DoubleSide,
    roughness: 0.92,
    metalness: 0
  });

  const mesh = new THREE.InstancedMesh(createGrassGeometry(), material, groundTiles * GRASS_PER_TILE);
  mesh.name = "grass-field";
  mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  mesh.receiveShadow = true;
  mesh.castShadow = false;

  const dummy = new THREE.Object3D();
  let index = 0;
  const exactLawn = new Set(plan.lawn.map((cell) => cell.y * map.width + cell.x));
  // A neighbouring cell is "turf" when it is open ground, including the apron
  // the generator flattens around each pool, so cards overlap across seams but
  // stop at a shoreline.
  const turf = (tx: number, ty: number): boolean => {
    if (tx < 0 || ty < 0 || tx >= map.width || ty >= map.height) return false;
    const cell = map.terrain[ty * map.width + tx];
    // Turf grows on open ground only; pools, water, lava and rock stay bare.
    return cell === TERRAIN_GROUND;
  };

  for (let ty = 0; ty < map.height; ty += 1) {
    for (let tx = 0; tx < map.width; tx += 1) {
      if (!exactLawn.has(ty * map.width + tx)) continue;
      for (let tuft = 0; tuft < GRASS_PER_TILE; tuft += 1) {
        const column = tuft % GRASS_COLUMNS;
        const row = Math.floor(tuft / GRASS_COLUMNS);
        const width = 7;
        const height = 3.4;
        const spacing = map.tileSize / GRASS_COLUMNS;
        let localX = (column + 0.5) * spacing + (hash2(tx * 149 + tuft * 17, ty * 83 + 7) - 0.5) * spacing * 0.55;
        let localZ = (row + 0.5) * spacing + (hash2(tx * 61 + 5, ty * 137 + tuft * 29) - 0.5) * spacing * 0.55;
        // Overlap neighbouring ground cells so the lawn has no tile seams, but
        // stop a card at any shoreline instead of letting it hang over water.
        const half = width / 2;
        if (!turf(tx - 1, ty)) localX = Math.max(half, localX);
        if (!turf(tx + 1, ty)) localX = Math.min(map.tileSize - half, localX);
        if (!turf(tx, ty - 1)) localZ = Math.max(half, localZ);
        if (!turf(tx, ty + 1)) localZ = Math.min(map.tileSize - half, localZ);
        dummy.position.set(tx * map.tileSize + localX, 0, ty * map.tileSize + localZ);
        dummy.rotation.set(0, hash2(tx * 97 + tuft, ty * 59 + 23) * Math.PI * 2, 0);
        dummy.scale.set(width, height, width);
        dummy.updateMatrix();
        mesh.setMatrixAt(index, dummy.matrix);
        index += 1;
      }
    }
  }
  mesh.count = index;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}

function createGrassGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const planes = 3;
  for (let plane = 0; plane < planes; plane += 1) {
    const angle = (plane / planes) * Math.PI;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const base = positions.length / 3;
    for (const [x, y, u, v] of [
      [-0.5, 0, 0, 0],
      [0.5, 0, 1, 0],
      [0.5, 1, 1, 1],
      [-0.5, 1, 0, 1]
    ]) {
      positions.push(x * cos, y, -x * sin);
      uvs.push(u, v);
      normals.push(sin, 0, cos);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(indices);
  return geometry;
}

function createGrassTexture(): { color: THREE.CanvasTexture; alpha: THREE.CanvasTexture } | null {
  if (typeof document === "undefined") return null;
  const size = 128;
  const colorCanvas = document.createElement("canvas");
  const alphaCanvas = document.createElement("canvas");
  colorCanvas.width = alphaCanvas.width = size;
  colorCanvas.height = alphaCanvas.height = size;
  const colorContext = colorCanvas.getContext("2d");
  const alphaContext = alphaCanvas.getContext("2d");
  if (!colorContext || !alphaContext) return null;

  colorContext.fillStyle = "#ffffff";
  colorContext.fillRect(0, 0, size, size);
  alphaContext.fillStyle = "#000000";
  alphaContext.fillRect(0, 0, size, size);

  for (const [context, mask] of [
    [colorContext, false],
    [alphaContext, true]
  ] as const) {
    context.lineCap = "round";
    for (let blade = 0; blade < 52; blade += 1) {
      const rootX = 4 + hash2(blade, 3) * 120;
      const tipX = rootX + (hash2(blade, 7) - 0.5) * 34;
      const tipY = 5 + hash2(blade, 11) * 34;
      const controlX = rootX + (hash2(blade, 13) - 0.5) * 30;
      const controlY = 50 + hash2(blade, 17) * 56;
      if (mask) {
        context.strokeStyle = "rgba(255, 255, 255, 1)";
      } else {
        const gradient = context.createLinearGradient(rootX, size, tipX, tipY);
        gradient.addColorStop(0, "rgba(88, 104, 64, 0.98)");
        gradient.addColorStop(0.55, "rgba(178, 192, 142, 0.98)");
        gradient.addColorStop(1, "rgba(226, 234, 198, 1)");
        context.strokeStyle = gradient;
      }
      context.lineWidth = 0.9 + hash2(blade, 19) * 0.8;
      context.beginPath();
      context.moveTo(rootX, size);
      context.quadraticCurveTo(controlX, controlY, tipX, tipY);
      context.stroke();
    }
  }

  const color = new THREE.CanvasTexture(colorCanvas);
  color.colorSpace = THREE.SRGBColorSpace;
  color.wrapS = color.wrapT = THREE.ClampToEdgeWrapping;
  color.minFilter = THREE.LinearMipmapLinearFilter;
  color.magFilter = THREE.LinearFilter;
  color.anisotropy = 4;

  const alpha = new THREE.CanvasTexture(alphaCanvas);
  alpha.colorSpace = THREE.NoColorSpace;
  alpha.wrapS = alpha.wrapT = THREE.ClampToEdgeWrapping;
  alpha.minFilter = THREE.LinearMipmapLinearFilter;
  alpha.magFilter = THREE.LinearFilter;
  alpha.anisotropy = 4;
  return { color, alpha };
}

/**
 * The ground mesh under each pool cell, cut away so the excavated collar is what
 * shows. The cut is the cell's own square, a hair inside the boundary, so the
 * lawn overlaps the collar's outer edge and no seam shows. Used with alphaTest
 * so the mesh is still one depth-writing opaque surface.
 */
function createPoolCutout(map: MatchMap): THREE.Texture | null {
  if (typeof document === "undefined" || map.pools.length === 0) return null;
  const pixelsPerTile = 32;
  const canvas = document.createElement("canvas");
  canvas.width = map.width * pixelsPerTile;
  canvas.height = map.height * pixelsPerTile;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#000000";
  // A hair inside the cell so the lawn overlaps the collar's outer edge.
  const half = pixelsPerTile * 0.505;
  for (const pool of map.pools) {
    const centerX = (pool.x + 0.5) * pixelsPerTile;
    const centerY = (pool.y + 0.5) * pixelsPerTile;
    context.fillRect(centerX - half, centerY - half, half * 2, half * 2);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.colorSpace = THREE.NoColorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  return texture;
}

/**
 * Small repeating detail map: grass blades, grit and stones. It multiplies the
 * terrain vertex colours, replacing the soft vertex-gradient look with a crisp
 * surface at the battle camera's zoom.
 */
function createGroundDetail(ashen: boolean): THREE.Texture | null {
  if (typeof document === "undefined") return null;
  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) return null;
  // Near-white base: the ground's vertex colour supplies the green, while this
  // map paints a continuous carpet of short blades. One repeat covers four
  // world tiles, so blade length lands at roughly 3-6 world units.
  context.fillStyle = ashen ? "#e7e8d6" : "#e6ead3";
  context.fillRect(0, 0, size, size);

  // Dense, very short strokes. Several tonal passes overlap enough that no
  // bare base shows through and the ground reads as an unbroken carpet at the
  // battle camera's zoom, matching the mottled texture of a 2D RTS lawn.
  context.lineCap = "round";
  for (let pass = 0; pass < 3; pass += 1) {
    for (let index = 0; index < 15000; index += 1) {
      const x = hash2(index, 101 + pass * 17) * size;
      const y = hash2(index, 137 + pass * 23) * size;
      const length = 2.5 + hash2(index, 149 + pass) * 6.5;
      const angle = hash2(index, 157 + pass * 3) * Math.PI * 2;
      const bend = (hash2(index, 163 + pass * 7) - 0.5) * 2.6;
      const value =
        pass === 0
          ? 126 + Math.floor(hash2(index, 173) * 54)
          : pass === 1
            ? 190 + Math.floor(hash2(index, 177) * 46)
            : 229 + Math.floor(hash2(index, 181) * 26);
      const alpha = pass === 0 ? 0.16 + hash2(index, 191) * 0.26 : 0.14 + hash2(index, 191) * 0.24;
      context.strokeStyle = `rgba(${value}, ${value + 5}, ${value - 9}, ${alpha})`;
      context.lineWidth = 0.7 + hash2(index, 197) * 0.8;
      context.beginPath();
      context.moveTo(x, y);
      context.quadraticCurveTo(
        x + Math.cos(angle) * length * 0.55 + bend,
        y + Math.sin(angle) * length * 0.55,
        x + Math.cos(angle) * length,
        y + Math.sin(angle) * length
      );
      context.stroke();
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  return texture;
}


/* ------------------------------------------------------------------ */
/* Water                                                               */
/* ------------------------------------------------------------------ */

interface WaterSurface {
  mesh: THREE.Group;
  update: (dt: number) => void;
}

const WATER_RESOLUTION = 16;

/**
 * Separable box blur repeated a few times: a cheap gaussian. The water mask
 * used to be a 2px canvas blur plus a sine wobble on a mask only 8 pixels per
 * tile, which left the rippled tile boundaries visible as hard steps along the
 * shore — the blotchy outline in the screenshot.
 */
export function blurMask(data: Uint8ClampedArray, width: number, height: number, radius: number, passes: number): void {
  const temp = new Float32Array(width * height);
  const source = new Float32Array(width * height);
  for (let index = 0; index < width * height; index += 1) source[index] = data[index * 4];
  for (let pass = 0; pass < passes; pass += 1) {
    // Horizontal.
    for (let y = 0; y < height; y += 1) {
      let sum = 0;
      let count = 0;
      for (let x = -radius; x <= radius; x += 1) sum += source[y * width + Math.min(width - 1, Math.max(0, x))];
      for (let x = 0; x < width; x += 1) {
        temp[y * width + x] = sum / (radius * 2 + 1);
        const out = Math.min(width - 1, Math.max(0, x - radius));
        const into = Math.min(width - 1, Math.max(0, x + radius + 1));
        sum += source[y * width + into] - source[y * width + out];
        count += 1;
      }
      void count;
    }
    // Vertical.
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      for (let y = -radius; y <= radius; y += 1) sum += temp[Math.min(height - 1, Math.max(0, y)) * width + x];
      for (let y = 0; y < height; y += 1) {
        source[y * width + x] = sum / (radius * 2 + 1);
        const out = Math.min(height - 1, Math.max(0, y - radius));
        const into = Math.min(height - 1, Math.max(0, y + radius + 1));
        sum += temp[into * width + x] - temp[out * width + x];
      }
    }
  }
  for (let index = 0; index < width * height; index += 1) {
    const value = Math.max(0, Math.min(255, source[index]));
    data[index * 4] = value;
    data[index * 4 + 1] = value;
    data[index * 4 + 2] = value;
    data[index * 4 + 3] = 255;
  }
}

/**
 * The old water was one flat square per tile, which read as a stair-stepped
 * teal slab. Instead, paint a soft, wave-perturbed mask and stretch one surface
 * across the map. The mask feathers the banks, while a tiled detail map and a
 * foam band break up the colour.
 */
function createWaterSurface(map: MatchMap, waterTiles: { x: number; y: number }[]): WaterSurface | null {
  if (typeof document === "undefined") return null;
  const maskCanvas = document.createElement("canvas");
  maskCanvas.width = map.width * WATER_RESOLUTION;
  maskCanvas.height = map.height * WATER_RESOLUTION;
  const rawContext = maskCanvas.getContext("2d");
  if (!rawContext) return null;

  rawContext.fillStyle = "#000000";
  rawContext.fillRect(0, 0, maskCanvas.width, maskCanvas.height);
  rawContext.fillStyle = "#ffffff";
  for (const tile of waterTiles) {
    rawContext.fillRect(tile.x * WATER_RESOLUTION, tile.y * WATER_RESOLUTION, WATER_RESOLUTION, WATER_RESOLUTION);
  }

  // Blur into an opaque greyscale canvas: alphaMap reads luminance, not alpha.
  const softCanvas = document.createElement("canvas");
  softCanvas.width = maskCanvas.width;
  softCanvas.height = maskCanvas.height;
  const softContext = softCanvas.getContext("2d");
  if (!softContext) return null;
  softContext.fillStyle = "#000000";
  softContext.fillRect(0, 0, softCanvas.width, softCanvas.height);
  softContext.filter = "blur(4px)";
  softContext.drawImage(maskCanvas, 0, 0);
  softContext.filter = "none";

  // A real blur, not a 2px canvas filter: the shore has to roll, not step.
  // Blurring at the higher mask resolution also removes the tile-square edges
  // that the old per-tile fill rects left behind. The radius is capped against
  // the pool footprint — a fixed wide blur ate right through the middle of a
  // single-tile pool and left nothing opaque behind.
  const maskData = softContext.getImageData(0, 0, softCanvas.width, softCanvas.height);
  blurMask(maskData.data, softCanvas.width, softCanvas.height, 4, 3);
  // A gentle low-frequency wobble keeps the bank organic; the previous version
  // also multiplied the mask's *interior* down, which punched the visible
  // blotches and pinholes through the middle of every pool.
  for (let y = 0; y < softCanvas.height; y += 1) {
    for (let x = 0; x < softCanvas.width; x += 1) {
      const offset = (y * softCanvas.width + x) * 4;
      const current = maskData.data[offset];
      if (current < 8) continue;
      const wobble =
        Math.sin(x * 0.021 + Math.sin(y * 0.014) * 1.8) * 0.5 + Math.sin(y * 0.026 + 1.3) * 0.5;
      // Only nudge the very edge of the bank; the body of the pool stays solid.
      const edgeWeight = Math.max(0, Math.min(1, (current / 255 - 0.55) / 0.35));
      const value = Math.max(0, Math.min(255, current + wobble * 26 * (1 - edgeWeight) + 26 * edgeWeight));
      maskData.data[offset] = value;
      maskData.data[offset + 1] = value;
      maskData.data[offset + 2] = value;
      maskData.data[offset + 3] = 255;
    }
  }
  softContext.putImageData(maskData, 0, 0);

  const maskTexture = new THREE.CanvasTexture(softCanvas);
  maskTexture.minFilter = THREE.LinearFilter;
  maskTexture.magFilter = THREE.LinearFilter;
  maskTexture.generateMipmaps = false;
  maskTexture.colorSpace = THREE.NoColorSpace;

  const detail = createWaterDetail();
  const width = map.width * map.tileSize;
  const height = map.height * map.tileSize;
  if (detail) {
    // Repeat in world units, not tile counts. The texture carries ~23 crest
    // cells across its width, so one texture tile per 8 map tiles gives a crest
    // every ~22 world units: ripple-sized at the battle camera, and coarse
    // enough that the finest octave still lands under a pixel. (It used to be
    // one tile per 3.5 map tiles with only 5-9 cells in the texture, which is
    // why the lake read as a few enormous soft blotches.)
    const repeats = width / (map.tileSize * 8);
    detail.texture.repeat.set(repeats, repeats);
    detail.normal.repeat.set(repeats, repeats);
  }

  const geometry = new THREE.PlaneGeometry(width, height);
  geometry.rotateX(-Math.PI / 2);
  const water = new THREE.Mesh(
    geometry,
    new THREE.MeshStandardMaterial({
      // Open-water teal. The previous value was 0x0e3a40 — so dark that in the
      // battle camera's shadowed light it came out almost black, and the only
      // thing left to see was the ripple noise, which read as fog on the lake.
      // The sheet stays near-opaque: the bed underneath supplies the depth
      // variation, so a translucent surface only washes the whole pool out.
      color: 0x1e6b74,
      map: detail?.texture ?? null,
      normalMap: detail?.normal ?? null,
      normalScale: new THREE.Vector2(0.3, 0.3),
      alphaMap: maskTexture,
      transparent: true,
      opacity: 0.94,
      // Slightly rougher than a mirror: at 0.16 the only specular was one
      // narrow sun glint and everything else went flat, which darkened the
      // whole surface. 0.24 spreads it into a sheen across the ripples.
      roughness: 0.24,
      metalness: 0.2,
      depthWrite: false
    })
  );
  water.position.set(width / 2, 1.4, height / 2);
  water.receiveShadow = true;
  water.renderOrder = -1;

  const shore = createShoreFoam(softCanvas, maskData);
  const shoreMesh = shore
    ? new THREE.Mesh(
        new THREE.PlaneGeometry(width, height),
        new THREE.MeshBasicMaterial({
          map: shore,
          transparent: true,
          opacity: 0.32,
          depthWrite: false
        })
      )
    : null;
  if (shoreMesh) {
    shoreMesh.rotation.x = -Math.PI / 2;
    shoreMesh.position.set(width / 2, 1.48, height / 2);
    shoreMesh.renderOrder = 0;
  }

  const mesh = new THREE.Group();
  mesh.add(water);
  if (shoreMesh) mesh.add(shoreMesh);

  return {
    mesh,
    update: (dt: number) => {
      if (!detail) return;
      // Two layers drifting at different rates would need two meshes; scrolling
      // the pair in x and y at slightly different speeds gives the same sense
      // of moving water for one draw call.
      detail.texture.offset.x = (detail.texture.offset.x + dt * 0.012) % 1;
      detail.texture.offset.y = (detail.texture.offset.y + dt * 0.007) % 1;
      detail.normal.offset.set(detail.texture.offset.x, detail.texture.offset.y);
    }
  };
}

/**
 * Upload the procedural water shading once and configure it for tiling.
 *
 * The pattern itself lives in waterTexture.ts: value noise warped by another
 * noise field, which tiles seamlessly and has no lattice to see through.
 */
function createWaterDetail(): { texture: THREE.CanvasTexture; normal: THREE.CanvasTexture } | null {
  if (typeof document === "undefined") return null;
  const canvases = buildWaterTextures();
  const configure = (canvas: HTMLCanvasElement, srgb: boolean): THREE.CanvasTexture => {
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    // A normal map is geometry data, not colour, and must not be colour-managed.
    texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    return texture;
  };
  return {
    texture: configure(canvases.color, true),
    normal: configure(canvases.normal, false)
  };
}

function createShoreFoam(maskCanvas: HTMLCanvasElement, maskData: ImageData): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = maskCanvas.width;
  canvas.height = maskCanvas.height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const image = context.createImageData(canvas.width, canvas.height);
  for (let y = 0; y < canvas.height; y += 1) {
    for (let x = 0; x < canvas.width; x += 1) {
      const offset = (y * canvas.width + x) * 4;
      const mask = maskData.data[offset] / 255;
      // Foam lives only on the water side of the bank. Drawing it outside as
      // well produced the same kind of glowing halo the old water had.
      if (mask < 0.5) continue;
      const band = Math.max(0, 1 - (mask - 0.5) / 0.38);
      if (band <= 0.015) continue;
      const speckle = 0.45 + hash2(x, y) * 0.55;
      image.data[offset] = 170;
      image.data[offset + 1] = 215;
      image.data[offset + 2] = 205;
      image.data[offset + 3] = Math.round(Math.pow(band, 1.5) * 180 * speckle);
    }
  }
  context.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}


/**
 * Perfect hexagonal pit: five concentric six-sided rings stepping down to a
 * dark floor, every vertex exactly on its ring radius so the silhouette is a
 * true hexagon. The outer lip overlaps the hexagon cut in the ground; the
 * extractor rig covers the centre, leaving a readable lip around it.
 */
/**
 * One extraction pit.
 *
 * The mouth is a hexagon, and the *same cell* around it used to be utterly
 * flat — the ground plane runs through to the hexagon's lip, so the cell read
 * as a hexagon punched into a lawn with nothing in between.
 *
 * The lid below turns the rest of that cell into a shallow earthen collar: it
 * runs from the pit's lip out to the cell's own corners and up to ground level,
 * so the hexagon sits in a sunken basin rather than being pasted on top of the
 * grass. It is generated from the same jittered-corner geometry as the pit, so
 * the two can never separate.
 */
function createPoolCellLid(tile: number): THREE.BufferGeometry {
  // The cell that holds the hexagon used to stay a flat sheet of lawn with a
  // hole stamped through it, so the pit looked pasted on. Now the whole cell is
  // excavated into a shallow funnel: it meets the lawn exactly at the cell
  // boundary and sinks to the pit's own mouth, which sits just below ground.
  //
  // The ground mesh cuts this entire cell away (see createPoolCutout) and only
  // this collar fills the cut, so no part of it is buried under the lawn.
  const mouthRadius = tile * 0.475;
  const edgeHalf = tile * 0.5;
  const skirtHalf = tile * 0.53;
  const lipY = -0.45;
  const edgeY = -0.02;
  const segments = 24;

  // Distance from the centre to the mouth hexagon in a given direction. Its
  // vertices point right and left, matching the pit geometry's own winding.
  const hexRadius = (angle: number): number => {
    const step = Math.PI / 3;
    const offset = (((angle % step) + step) % step) - step / 2;
    return (mouthRadius * Math.cos(Math.PI / 6)) / Math.cos(offset);
  };
  // Distance to a square boundary of the given half-width: the pool cell is a
  // square, so its corners reach further out than its edges.
  const squareRadius = (half: number, angle: number): number =>
    half / Math.max(Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle)));

  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const lipColor = new THREE.Color(0x6c6255);
  const midColor = new THREE.Color(0x5a5245);
  const edgeColor = new THREE.Color(0x4a4536);

  // One ring of vertices. `blend` 0 is the hexagon mouth, 1 is the cell edge;
  // in between the radius is interpolated per angle so every ring is monotone
  // outward and the band can never fold over itself.
  const ring = (blend: number, half: number, y: number, color: THREE.Color): void => {
    for (let segment = 0; segment < segments; segment += 1) {
      const angle = (segment / segments) * Math.PI * 2;
      const r = hexRadius(angle) + (squareRadius(half, angle) - hexRadius(angle)) * blend;
      positions.push(Math.cos(angle) * r, y, Math.sin(angle) * r);
      colors.push(color.r, color.g, color.b);
    }
  };
  ring(0, edgeHalf, lipY, lipColor);
  ring(0.55, edgeHalf, lipY + (edgeY - lipY) * 0.55, midColor);
  ring(1, edgeHalf, edgeY, edgeColor);
  // A skirt runs past the cut so the lawn's cut edge always overlaps the collar
  // instead of leaving a hairline of missing ground.
  ring(1, skirtHalf, edgeY - 0.09, edgeColor);

  for (let band = 0; band < 3; band += 1) {
    const inner = band * segments;
    const outer = (band + 1) * segments;
    for (let segment = 0; segment < segments; segment += 1) {
      const next = (segment + 1) % segments;
      indices.push(inner + segment, outer + segment, inner + next);
      indices.push(inner + next, outer + segment, outer + next);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function createPoolPitGeometry(radius: number): THREE.BufferGeometry {
  const segments = 6;
  const rings = [
    { radius: 1, y: -0.45, color: new THREE.Color(0x6c6255) },
    { radius: 0.82, y: -1.6, color: new THREE.Color(0x4b4134) },
    { radius: 0.62, y: -5.2, color: new THREE.Color(0x2a2218) },
    { radius: 0.42, y: -8.2, color: new THREE.Color(0x15110c) },
    { radius: 0.16, y: -9.1, color: new THREE.Color(0x080604) }
  ];
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  for (const ring of rings) {
    for (let point = 0; point < segments; point += 1) {
      const angle = (point / segments) * Math.PI * 2;
      const r = radius * ring.radius;
      positions.push(Math.cos(angle) * r, ring.y, Math.sin(angle) * r);
      colors.push(ring.color.r, ring.color.g, ring.color.b);
    }
  }
  const uvs: number[] = [];
  for (let point = 0; point < positions.length / 3; point += 1) {
    uvs.push(0.5 + positions[point * 3] / (radius * 2), 0.5 + positions[point * 3 + 2] / (radius * 2));
  }
  const centerIndex = positions.length / 3;
  positions.push(0, -9.4, 0);
  uvs.push(0.5, 0.5);
  colors.push(0.02, 0.017, 0.012);
  for (let ringIndex = 0; ringIndex < rings.length - 1; ringIndex += 1) {
    for (let point = 0; point < segments; point += 1) {
      const next = (point + 1) % segments;
      const a = ringIndex * segments + point;
      const b = ringIndex * segments + next;
      const c = (ringIndex + 1) * segments + point;
      const d = (ringIndex + 1) * segments + next;
      indices.push(a, c, b, b, c, d);
    }
  }
  const lastRing = (rings.length - 1) * segments;
  for (let point = 0; point < segments; point += 1) {
    indices.push(lastRing + point, centerIndex, lastRing + ((point + 1) % segments));
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function hash2(x: number, y: number): number {
  let value = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
}
