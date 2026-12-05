import * as THREE from "three";
import { TERRAIN_LAVA, TERRAIN_POOL, TERRAIN_ROCK, TERRAIN_WATER, type MatchMap } from "../../game/types";

/**
 * Terrain is one vertex-coloured mesh plus instanced rocks and glowing resource
 * pools. Static geometry is built once per match; nothing here changes per tick.
 */
export interface TerrainView {
  group: THREE.Group;
  dispose: () => void;
}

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
  const sand = new THREE.Color(verdant ? 0x4c7036 : 0x435a30);
  const sandLight = new THREE.Color(verdant ? 0x5d8442 : 0x536b3a);
  const sandDark = new THREE.Color(verdant ? 0x3a552b : 0x344626);
  const rock = new THREE.Color(0x6a635a);
  const pool = new THREE.Color(0x8a6a33);
  const water = new THREE.Color(0x2a5a68);
  const lava = new THREE.Color(0x8f2a12);

  for (let index = 0; index < position.count; index += 1) {
    const x = position.getX(index);
    const z = position.getZ(index);
    const tx = Math.floor((x + width / 2) / map.tileSize);
    const ty = Math.floor((z + height / 2) / map.tileSize);
    const terrain = map.terrain[Math.min(map.height - 1, Math.max(0, ty)) * map.width + Math.min(map.width - 1, Math.max(0, tx))];
    const noise = hash2(tx, ty);
    const color = new THREE.Color();
    if (terrain === TERRAIN_ROCK) color.copy(rock).offsetHSL(0, 0, (noise - 0.5) * 0.08);
    else if (terrain === TERRAIN_POOL) color.copy(pool);
    else if (terrain === TERRAIN_WATER) color.copy(water).offsetHSL(0, 0, (noise - 0.5) * 0.04);
    else if (terrain === TERRAIN_LAVA) color.copy(lava).offsetHSL(0, 0, (noise - 0.5) * 0.06);
    else {
      color.copy(sand).lerp(noise > 0.5 ? sandLight : sandDark, Math.abs(noise - 0.5) * 1.4);
    }
    // Subtle banding reads as dry, cracked ground at this camera height.
    const band = Math.sin((x + z) * 0.006 + noise * 3) * 0.018;
    color.offsetHSL(0, 0, band);
    colors.push(color.r, color.g, color.b);
  }
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));

  const groundDetail = createGroundDetail(map.theme === "ashen");
  if (groundDetail) {
    groundDetail.repeat.set(width / (map.tileSize * 4), height / (map.tileSize * 4));
  }
  const groundMaterial = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: groundDetail,
    roughness: 1,
    metalness: 0.05,
    flatShading: false
  });
  const ground = new THREE.Mesh(geometry, groundMaterial);
  // Geometry is centred on the origin while map/rock/pool coordinates are
  // zero-based, so shift it onto the actual map footprint.
  ground.position.set(width / 2, 0, height / 2);
  ground.receiveShadow = true;
  group.add(ground);

  // Outer apron so the map does not end in a void.
  const apron = new THREE.Mesh(
    new THREE.PlaneGeometry(width * 2.4, height * 2.4),
    new THREE.MeshStandardMaterial({ color: verdant ? 0x2b3b22 : 0x293522, roughness: 1 })
  );
  apron.rotation.x = -Math.PI / 2;
  apron.position.set(width / 2, -2.5, height / 2);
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

  const surfaceGeometry = new THREE.PlaneGeometry(map.tileSize * 1.005, map.tileSize * 1.005);
  surfaceGeometry.rotateX(-Math.PI / 2);
  const surfaceMatrix = new THREE.Matrix4();
  if (waterTiles.length > 0) {
    const waterMesh = new THREE.InstancedMesh(
      surfaceGeometry,
      new THREE.MeshStandardMaterial({ color: 0x2f6b7a, roughness: 0.22, metalness: 0.24 }),
      waterTiles.length
    );
    waterTiles.forEach((tile, index) => {
      surfaceMatrix.makeTranslation((tile.x + 0.5) * map.tileSize, 1.35, (tile.y + 0.5) * map.tileSize);
      waterMesh.setMatrixAt(index, surfaceMatrix);
    });
    waterMesh.instanceMatrix.needsUpdate = true;
    waterMesh.receiveShadow = true;
    group.add(waterMesh);
  }
  if (lavaTiles.length > 0) {
    const lavaMesh = new THREE.InstancedMesh(
      surfaceGeometry,
      new THREE.MeshStandardMaterial({
        color: 0xd5531e,
        emissive: 0x9a2600,
        emissiveIntensity: 1.35,
        roughness: 0.74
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
  const rockMaterial = new THREE.MeshStandardMaterial({ color: 0x67605a, roughness: 0.95, metalness: 0.08, flatShading: true });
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

  /* ---------------- resource pools ---------------- */

  const poolGroup = new THREE.Group();
  const poolMaterial = new THREE.MeshStandardMaterial({
    color: 0xd9a83f,
    emissive: 0xb87a14,
    emissiveIntensity: 0.9,
    roughness: 0.4,
    metalness: 0.2
  });
  const poolRingMaterial = new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.55, side: THREE.DoubleSide });
  for (const anchor of map.pools) {
    const size = map.tileSize * 2;
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(size * 0.94, size * 0.94), poolMaterial);
    pad.rotation.x = -Math.PI / 2;
    pad.position.set((anchor.x + 1) * map.tileSize, 1.6, (anchor.y + 1) * map.tileSize);
    poolGroup.add(pad);

    const ring = new THREE.Mesh(new THREE.RingGeometry(size * 0.38, size * 0.5, 20), poolRingMaterial);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set((anchor.x + 1) * map.tileSize, 2.2, (anchor.y + 1) * map.tileSize);
    poolGroup.add(ring);

    const glow = new THREE.Mesh(
      new THREE.CircleGeometry(size * 1.1, 20),
      new THREE.MeshBasicMaterial({ color: 0xffb444, transparent: true, opacity: 0.12, depthWrite: false })
    );
    glow.rotation.x = -Math.PI / 2;
    glow.position.set((anchor.x + 1) * map.tileSize, 1.2, (anchor.y + 1) * map.tileSize);
    poolGroup.add(glow);
  }
  group.add(poolGroup);

  /* ---------------- scattered debris ---------------- */

  const debrisGeometry = new THREE.BoxGeometry(1, 1, 1);
  const debrisMaterial = new THREE.MeshStandardMaterial({ color: 0x5d564c, roughness: 0.9 });
  const debris = new THREE.InstancedMesh(debrisGeometry, debrisMaterial, 260);
  let debrisCount = 0;
  for (let attempt = 0; attempt < 1200 && debrisCount < 260; attempt += 1) {
    const tx = 3 + hash2(attempt, 91) * (map.width - 6);
    const ty = 3 + hash2(attempt, 173) * (map.height - 6);
    if (map.terrain[Math.floor(ty) * map.width + Math.floor(tx)] === TERRAIN_ROCK) continue;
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
    dispose: () => {
      group.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
        const disposeMaterial = (entry: THREE.Material): void => {
          const map = (entry as THREE.MeshStandardMaterial).map;
          if (map) map.dispose();
          entry.dispose();
        };
        if (Array.isArray(material)) material.forEach(disposeMaterial);
        else if (material) disposeMaterial(material);
      });
    }
  };
}

/**
 * Small repeating detail map: grass blades, grit and stones. It multiplies the
 * terrain vertex colours, replacing the soft vertex-gradient look with a crisp
 * surface at the battle camera's zoom.
 */
function createGroundDetail(ashen: boolean): THREE.Texture | null {
  if (typeof document === "undefined") return null;
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, size, size);

  for (let index = 0; index < 2400; index += 1) {
    const x = hash2(index, 11) * size;
    const y = hash2(index, 29) * size;
    const value = hash2(index, 47);
    if (ashen) {
      context.fillStyle = value > 0.6 ? "rgba(230, 220, 198, 0.24)" : "rgba(15, 24, 12, 0.2)";
      context.fillRect(x, y, 1.5, 1.5);
    } else {
      context.fillStyle = value > 0.55 ? "rgba(163, 196, 112, 0.26)" : "rgba(10, 28, 12, 0.24)";
      context.fillRect(x, y, 1.2, 1.2);
    }
  }

  context.lineWidth = 0.9;
  for (let index = 0; index < 900; index += 1) {
    const x = hash2(index, 71) * size;
    const y = hash2(index, 97) * size;
    context.strokeStyle = ashen ? "rgba(235, 226, 200, 0.2)" : "rgba(132, 171, 88, 0.28)";
    context.beginPath();
    context.moveTo(x, y);
    context.lineTo(x + (hash2(index, 131) - 0.5) * 3, y - 2 - hash2(index, 151) * 3);
    context.stroke();
  }

  for (let index = 0; index < 70; index += 1) {
    const x = hash2(index, 211) * size;
    const y = hash2(index, 233) * size;
    context.fillStyle = ashen ? "rgba(235, 226, 208, 0.32)" : "rgba(95, 103, 82, 0.3)";
    context.fillRect(x, y, 1.8, 1.4);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  return texture;
}

function hash2(x: number, y: number): number {
  let value = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
}
