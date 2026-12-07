import * as THREE from "three";
import { TERRAIN_GROUND, TERRAIN_LAVA, TERRAIN_POOL, TERRAIN_ROCK, TERRAIN_WATER, type MatchMap } from "../../game/types";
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

interface GrassField {
  mesh: THREE.InstancedMesh;
  time: THREE.IUniform<number>;
}

/**
 * A 10x10 lattice per ground cell gives a continuous, uniform lawn rather than
 * scattered clumps. Two crossed cards per tuft keep the whole field in one
 * instanced draw call.
 */
const GRASS_PER_TILE = 100;
const GRASS_COLUMNS = 10;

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
  const sand = new THREE.Color(verdant ? 0x4f7437 : 0x465f31);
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
  const rockMesh = new THREE.InstancedMesh(rockGeometry, rockMaterial, Math.max(1, rockTiles.length * 2));
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const positionVector = new THREE.Vector3();
  let instance = 0;
  for (const tile of rockTiles) {
    for (let sub = 0; sub < 2; sub += 1) {
      const jitterX = (hash2(tile.x + sub * 7, tile.y) - 0.5) * map.tileSize * 0.75;
      const jitterZ = (hash2(tile.x, tile.y + sub * 13) - 0.5) * map.tileSize * 0.75;
      const size = 18 + hash2(tile.x * 3 + sub, tile.y * 5) * 26;
      positionVector.set(
        (tile.x + 0.5) * map.tileSize + jitterX,
        size * 0.35,
        (tile.y + 0.5) * map.tileSize + jitterZ
      );
      quaternion.setFromEuler(new THREE.Euler(hash2(tile.x, tile.y) * 0.4, hash2(tile.y, tile.x) * Math.PI, 0));
      scale.set(size, size * (0.5 + hash2(tile.x, tile.y + 9) * 0.5), size);
      matrix.compose(positionVector, quaternion, scale);
      rockMesh.setMatrixAt(instance++, matrix);
    }
  }
  rockMesh.count = instance;
  rockMesh.instanceMatrix.needsUpdate = true;
  rockMesh.receiveShadow = true;
  rockMesh.castShadow = true;
  group.add(rockMesh);

  /* ---------------- grass ---------------- */

  const grass = createGrassField(map, verdant);
  if (grass) group.add(grass.mesh);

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
    const pit = new THREE.Mesh(createPoolPitGeometry(map.tileSize * 0.475, anchor.x, anchor.y), pitMaterial);
    pit.position.set((anchor.x + 0.5) * map.tileSize, 0, (anchor.y + 0.5) * map.tileSize);
    pit.receiveShadow = true;
    poolPits.add(pit);
  }
  group.add(poolPits);

  // Broken spoil around the lip sells the excavation and breaks the perfect
  // circular silhouette without pasting a sprite on the ground.
  const poolRubble = new THREE.InstancedMesh(rockGeometry, rockMaterial, Math.max(1, map.pools.length * 7));
  poolRubble.name = "resource-spoil";
  let rubbleCount = 0;
  for (const anchor of map.pools) {
    for (let shard = 0; shard < 7; shard += 1) {
      const angle = (shard / 7) * Math.PI * 2 + hash2(anchor.x + shard, anchor.y + 41) * 0.65;
      const size = 2.5 + hash2(anchor.x + shard * 5, anchor.y + 7) * 2.4;
      // Keep every shard inside the pool cell, including its own radius.
      const radius = Math.min(
        map.tileSize * (0.34 + hash2(anchor.y + shard, anchor.x) * 0.1),
        map.tileSize / 2 - size * 1.2
      );
      positionVector.set(
        (anchor.x + 0.5) * map.tileSize + Math.cos(angle) * radius,
        size * 0.35,
        (anchor.y + 0.5) * map.tileSize + Math.sin(angle) * radius
      );
      quaternion.setFromEuler(new THREE.Euler(hash2(anchor.x, anchor.y) * 0.5, angle, 0));
      scale.set(size, size * 0.55, size);
      matrix.compose(positionVector, quaternion, scale);
      poolRubble.setMatrixAt(rubbleCount++, matrix);
    }
  }
  poolRubble.count = rubbleCount;
  poolRubble.instanceMatrix.needsUpdate = true;
  poolRubble.castShadow = true;
  poolRubble.receiveShadow = true;
  group.add(poolRubble);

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
    update: (dt: number) => {
      updateWater?.(dt);
      if (grass) grass.time.value = (grass.time.value + dt) % 1000;
    },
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

/**
 * Instanced short grass: a dense lattice of two-card tufts, tinted within one
 * narrow green range and bent in the vertex shader. One draw call for the whole
 * field; tufts never cast shadows (the sun's shadow map cannot resolve them)
 * but do receive them.
 */
function createGrassField(map: MatchMap, verdant: boolean): GrassField | null {
  if (typeof document === "undefined") return null;
  let groundTiles = 0;
  for (const terrain of map.terrain) {
    if (terrain === TERRAIN_GROUND) groundTiles += 1;
  }
  if (groundTiles === 0) return null;

  const texture = createGrassTexture();
  if (!texture) return null;
  const time: THREE.IUniform<number> = { value: 0 };
  const material = new THREE.MeshStandardMaterial({
    map: texture.color,
    alphaMap: texture.alpha,
    alphaTest: 0.42,
    side: THREE.DoubleSide,
    roughness: 0.92,
    metalness: 0
  });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = time;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uTime;")
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
          float grassPhase = instanceMatrix[3].x * 0.085 + instanceMatrix[3].z * 0.062;
          float grassBend = position.y * position.y;
          transformed.x += (sin(uTime * 1.55 + grassPhase) * 0.16 + sin(uTime * 2.9 + grassPhase * 1.7) * 0.045) * grassBend;
          transformed.z += cos(uTime * 1.2 + grassPhase * 0.8) * 0.07 * grassBend;
        #endif`
      );
  };

  const mesh = new THREE.InstancedMesh(createGrassGeometry(), material, groundTiles * GRASS_PER_TILE);
  mesh.name = "grass-field";
  mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  mesh.receiveShadow = true;
  mesh.castShadow = false;

  const palettes = verdant
    ? [0x7d9b4b, 0x789447, 0x82a04f, 0x759246]
    : [0x879852, 0x82934d, 0x8c9d57, 0x7e8e49];
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  let index = 0;
  for (let ty = 0; ty < map.height; ty += 1) {
    for (let tx = 0; tx < map.width; tx += 1) {
      if (map.terrain[ty * map.width + tx] !== TERRAIN_GROUND) continue;
      for (let tuft = 0; tuft < GRASS_PER_TILE; tuft += 1) {
        const column = tuft % GRASS_COLUMNS;
        const row = Math.floor(tuft / GRASS_COLUMNS);
        const width = 5.5 + hash2(tx * 31 + tuft, ty * 43 + 11) * 2.2;
        const height = 4 + hash2(tx * 73 + 3, ty * 29 + tuft * 19) * 3;
        const spacing = map.tileSize / GRASS_COLUMNS;
        let localX = (column + 0.5) * spacing + (hash2(tx * 149 + tuft * 17, ty * 83 + 7) - 0.5) * spacing * 0.7;
        let localZ = (row + 0.5) * spacing + (hash2(tx * 61 + 5, ty * 137 + tuft * 29) - 0.5) * spacing * 0.7;
        // Overlap neighbouring ground cells so the lawn has no tile seams, but
        // stop a card at any shoreline instead of letting it hang over water.
        const half = width / 2;
        const west = tx > 0 ? map.terrain[ty * map.width + tx - 1] : -1;
        const east = tx < map.width - 1 ? map.terrain[ty * map.width + tx + 1] : -1;
        const north = ty > 0 ? map.terrain[(ty - 1) * map.width + tx] : -1;
        const south = ty < map.height - 1 ? map.terrain[(ty + 1) * map.width + tx] : -1;
        if (west !== TERRAIN_GROUND) localX = Math.max(half, localX);
        if (east !== TERRAIN_GROUND) localX = Math.min(map.tileSize - half, localX);
        if (north !== TERRAIN_GROUND) localZ = Math.max(half, localZ);
        if (south !== TERRAIN_GROUND) localZ = Math.min(map.tileSize - half, localZ);
        dummy.position.set(tx * map.tileSize + localX, 0, ty * map.tileSize + localZ);
        dummy.rotation.set(0, hash2(tx * 97 + tuft, ty * 59 + 23) * Math.PI * 2, 0);
        dummy.scale.set(width, height, width);
        dummy.updateMatrix();
        mesh.setMatrixAt(index, dummy.matrix);
        // Keep the tint close to one lawn green: wide per-tuft variation was
        // what made the field read as scattered patches.
        const shift = hash2(tx * 11 + tuft * 3, ty * 19 + 31) - 0.5;
        color
          .setHex(palettes[Math.floor(hash2(tx * 47 + tuft, ty * 71 + 37) * palettes.length)])
          .offsetHSL(shift * 0.008, shift * 0.04, shift * 0.05);
        mesh.setColorAt(index, color);
        index += 1;
      }
    }
  }
  mesh.count = index;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingSphere();
  return { mesh, time };
}

function createGrassGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const planes = 2;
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
    for (let blade = 0; blade < 26; blade += 1) {
      const rootX = 8 + hash2(blade, 3) * 112;
      const tipX = rootX + (hash2(blade, 7) - 0.5) * 30;
      const tipY = 8 + hash2(blade, 11) * 30;
      const controlX = rootX + (hash2(blade, 13) - 0.5) * 26;
      const controlY = 55 + hash2(blade, 17) * 50;
      if (mask) {
        context.strokeStyle = "rgba(255, 255, 255, 1)";
      } else {
        const gradient = context.createLinearGradient(rootX, size, tipX, tipY);
        gradient.addColorStop(0, "rgba(116, 132, 78, 0.95)");
        gradient.addColorStop(0.55, "rgba(200, 216, 152, 0.99)");
        gradient.addColorStop(1, "rgba(246, 249, 218, 1)");
        context.strokeStyle = gradient;
      }
      context.lineWidth = 1.3 + hash2(blade, 19) * 1.2;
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
 * Opaque alpha mask matching the terrain UVs: white ground, black circles over
 * pool cells. Used with alphaTest so the mesh is still one depth-writing opaque
 * surface, but the ground over each pit is genuinely absent.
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
  for (const pool of map.pools) {
    const centerX = (pool.x + 0.5) * pixelsPerTile;
    const centerY = (pool.y + 0.5) * pixelsPerTile;
    const radius = pixelsPerTile * 0.43;
    context.beginPath();
    for (let corner = 0; corner < 6; corner += 1) {
      const angle = (corner / 6) * Math.PI * 2;
      const x = centerX + Math.cos(angle) * radius;
      const y = centerY + Math.sin(angle) * radius;
      if (corner === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    }
    context.closePath();
    context.fill();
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

  // Dense, very short strokes. Light and dark passes overlap enough that no
  // bare base shows through, which keeps the lawn from reading as patches.
  context.lineCap = "round";
  for (let pass = 0; pass < 2; pass += 1) {
    for (let index = 0; index < 11000; index += 1) {
      const x = hash2(index, 101 + pass * 17) * size;
      const y = hash2(index, 137 + pass * 23) * size;
      const length = 3.5 + hash2(index, 149 + pass) * 8;
      const angle = hash2(index, 157 + pass * 3) * Math.PI * 2;
      const bend = (hash2(index, 163 + pass * 7) - 0.5) * 3;
      const value = pass === 0 ? 150 + Math.floor(hash2(index, 173) * 55) : 224 + Math.floor(hash2(index, 181) * 31);
      context.strokeStyle = `rgba(${value}, ${value + 5}, ${value - 9}, ${0.18 + hash2(index, 191) * 0.3})`;
      context.lineWidth = 0.8 + hash2(index, 197) * 0.9;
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

const WATER_RESOLUTION = 8;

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

  // Low-frequency wobble turns the tile staircase into an irregular bank.
  const maskData = softContext.getImageData(0, 0, softCanvas.width, softCanvas.height);
  for (let y = 0; y < softCanvas.height; y += 1) {
    for (let x = 0; x < softCanvas.width; x += 1) {
      const offset = (y * softCanvas.width + x) * 4;
      const wobble =
        Math.sin(x * 0.047 + Math.sin(y * 0.031) * 2.4) * 0.5 + Math.sin(y * 0.067 + 1.3) * 0.5;
      const value = Math.max(0, Math.min(255, maskData.data[offset] + wobble * 36));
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
  if (detail) detail.repeat.set(width / (map.tileSize * 9), height / (map.tileSize * 9));

  const geometry = new THREE.PlaneGeometry(width, height);
  geometry.rotateX(-Math.PI / 2);
  const water = new THREE.Mesh(
    geometry,
    new THREE.MeshStandardMaterial({
      color: 0x1a4a52,
      map: detail,
      bumpMap: detail,
      bumpScale: 0.014,
      alphaMap: maskTexture,
      transparent: true,
      opacity: 0.96,
      roughness: 0.24,
      metalness: 0.18,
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
      detail.offset.x = (detail.offset.x + dt * 0.0028) % 1;
      detail.offset.y = (detail.offset.y + dt * 0.0011) % 1;
    }
  };
}

function createWaterDetail(): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, size, size);

  for (let band = 0; band < 34; band += 1) {
    const baseY = (band + 0.5) * (size / 34);
    context.strokeStyle = band % 3 === 0 ? "rgba(210, 240, 238, 0.24)" : "rgba(8, 44, 50, 0.18)";
    context.lineWidth = band % 3 === 0 ? 1.2 : 0.8;
    context.beginPath();
    for (let x = 0; x <= size; x += 4) {
      const y = baseY + Math.sin(x * 0.045 + band * 1.9) * 2.4 + Math.sin(x * 0.017 + band) * 1.2;
      if (x === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    }
    context.stroke();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  return texture;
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
 * Irregular excavated pit. The outer lip overlaps the hole cut in the ground,
 * then four rings step down to a dark floor. The extractor base covers the
 * centre, leaving a readable lip and wall around it.
 */
function createPoolPitGeometry(radius: number, seedX: number, seedY: number): THREE.BufferGeometry {
  const segments = 6;
  const rings = [
    { radius: 1, y: 0.7, color: new THREE.Color(0x6c6255), seed: 11 },
    { radius: 0.82, y: 0.15, color: new THREE.Color(0x4b4134), seed: 23 },
    { radius: 0.62, y: -5.2, color: new THREE.Color(0x2a2218), seed: 37 },
    { radius: 0.42, y: -8.2, color: new THREE.Color(0x15110c), seed: 53 },
    { radius: 0.16, y: -9.1, color: new THREE.Color(0x080604), seed: 71 }
  ];
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  for (const [ringIndex, ring] of rings.entries()) {
    for (let point = 0; point < segments; point += 1) {
      const angle = (point / segments) * Math.PI * 2;
      const wobble =
        ringIndex === 0
          ? 0.96 + hash2(seedX + ring.seed + point, seedY + ringIndex * 13) * 0.08
          : 0.88 + hash2(seedX + ring.seed + point, seedY + ringIndex * 13) * 0.2;
      const r = radius * ring.radius * wobble;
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
