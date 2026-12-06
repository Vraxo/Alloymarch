import * as THREE from "three";
import { TERRAIN_GROUND, TERRAIN_LAVA, TERRAIN_POOL, TERRAIN_ROCK, TERRAIN_WATER, type MatchMap } from "../../game/types";

/**
 * Terrain is one vertex-coloured mesh plus instanced rocks and glowing resource
 * pools. Static geometry is built once per match; nothing here changes per tick.
 */
export interface TerrainView {
  group: THREE.Group;
  update: (dt: number) => void;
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
  const sandLight = new THREE.Color(verdant ? 0x53783b : 0x4b6135);
  const sandDark = new THREE.Color(verdant ? 0x466633 : 0x3d522b);
  const rock = new THREE.Color(0x6a635a);
  const pool = new THREE.Color(0x3d3a25);
  // Beds stay dark and neutral. Colouring the ground beneath water/lava teal
  // or orange bleeds through the shared shoreline vertices as a glowing halo.
  const waterBed = new THREE.Color(0x173029);
  const lavaBed = new THREE.Color(0x2e1c15);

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
    else if (terrain === TERRAIN_WATER) color.copy(waterBed).offsetHSL(0, 0, (noise - 0.5) * 0.03);
    else if (terrain === TERRAIN_LAVA) color.copy(lavaBed).offsetHSL(0, 0, (noise - 0.5) * 0.04);
    else {
      // Keep the grass field even. The old high-contrast patches and diagonal
      // banding read as giant shadows cast across the terrain.
      color.copy(sand).lerp(noise > 0.5 ? sandLight : sandDark, Math.abs(noise - 0.5) * 0.38);
    }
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
  const scaleVector = new THREE.Vector3();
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
  const poolTexture = createPoolTexture();
  const poolMaterial = new THREE.MeshStandardMaterial({
    color: poolTexture ? 0xffffff : 0xc99a3d,
    ...(poolTexture ? { map: poolTexture } : {}),
    emissive: 0x8f5415,
    emissiveIntensity: 0.28,
    roughness: 0.34,
    metalness: 0.16,
    transparent: true,
    depthWrite: false
  });
  const crystalMaterial = new THREE.MeshStandardMaterial({
    color: 0xf6b84f,
    emissive: 0xc67917,
    emissiveIntensity: 1.05,
    roughness: 0.3,
    metalness: 0.24,
    flatShading: true
  });
  const crystalGeometry = new THREE.ConeGeometry(1, 3, 5);
  const crystals = new THREE.InstancedMesh(crystalGeometry, crystalMaterial, Math.max(1, map.pools.length * 6));
  let crystalCount = 0;
  for (const anchor of map.pools) {
    const size = map.tileSize;
    const centerX = (anchor.x + 0.5) * size;
    const centerZ = (anchor.y + 0.5) * size;
    // An irregular mineral seep, not a bright square or a ring halo. The
    // transparent texture feathers into the grass at its own ragged edge.
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(size * 1.28, size * 1.28), poolMaterial);
    pad.rotation.x = -Math.PI / 2;
    pad.rotation.z = hash2(anchor.x, anchor.y) * Math.PI * 2;
    pad.position.set(centerX, 1.35, centerZ);
    pad.renderOrder = -1;
    poolGroup.add(pad);

    for (let shard = 0; shard < 6; shard += 1) {
      const angle = (shard / 6) * Math.PI * 2 + hash2(anchor.x + shard, anchor.y) * 0.7;
      const radius = size * (0.3 + hash2(anchor.y, anchor.x + shard) * 0.12);
      const scale = 2.6 + hash2(anchor.x + 3, anchor.y + shard) * 3.2;
      positionVector.set(centerX + Math.cos(angle) * radius, scale * 1.15, centerZ + Math.sin(angle) * radius);
      quaternion.setFromEuler(new THREE.Euler(0.12 * Math.sin(angle), angle, 0.16 * Math.cos(angle)));
      scaleVector.set(scale * 0.48, scale, scale * 0.48);
      matrix.compose(positionVector, quaternion, scaleVector);
      crystals.setMatrixAt(crystalCount++, matrix);
    }
  }
  crystals.count = crystalCount;
  crystals.instanceMatrix.needsUpdate = true;
  crystals.castShadow = true;
  crystals.receiveShadow = true;
  poolGroup.add(crystals);
  group.add(poolGroup);

  /* ---------------- scattered debris ---------------- */

  const debrisGeometry = new THREE.BoxGeometry(1, 1, 1);
  const debrisMaterial = new THREE.MeshStandardMaterial({ color: 0x5d564c, roughness: 0.9 });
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

  let elapsed = 0;
  return {
    group,
    update: (dt: number) => {
      elapsed += dt;
      updateWater?.(dt);
      poolMaterial.emissiveIntensity = 0.28 + Math.sin(elapsed * 1.4) * 0.06;
      crystalMaterial.emissiveIntensity = 1.05 + Math.sin(elapsed * 1.9 + 1.2) * 0.12;
    },
    dispose: () => {
      group.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
        const disposeMaterial = (entry: THREE.Material): void => {
          const standard = entry as THREE.MeshStandardMaterial;
          standard.map?.dispose();
          standard.alphaMap?.dispose();
          standard.bumpMap?.dispose();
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
  // Near-white so the map only modulates the vertex colours very slightly.
  // The previous dark blade strokes and grit tiles tiled into a visible
  // camouflage-like shadow pattern, which fought the clean grass field.
  context.fillStyle = ashen ? "#f7f4ec" : "#f8f8f2";
  context.fillRect(0, 0, size, size);
  for (let index = 0; index < 3200; index += 1) {
    const x = hash2(index, 11) * size;
    const y = hash2(index, 29) * size;
    const value = 238 + Math.floor(hash2(index, 47) * 16);
    context.fillStyle = `rgb(${value}, ${value}, ${value})`;
    context.fillRect(x, y, 1, 1);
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
 * A mineral seep painted as an irregular, feathered blob. It deliberately has
 * no circular glow or perfect ring: the extractor should sit on a natural
 * outcrop, not a UI halo.
 */
function createPoolTexture(): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const size = 192;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.clearRect(0, 0, size, size);
  const center = size / 2;

  const blob = (radius: number, fill: string | CanvasGradient, seed: number): void => {
    context.beginPath();
    for (let point = 0; point <= 24; point += 1) {
      const angle = (point / 24) * Math.PI * 2;
      const wobble = 0.82 + hash2(point + seed, seed * 3 + 7) * 0.28;
      const r = radius * wobble;
      const x = center + Math.cos(angle) * r;
      const y = center + Math.sin(angle) * r;
      if (point === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    }
    context.closePath();
    context.fillStyle = fill;
    context.fill();
  };

  blob(88, "#2a2117", 3);
  const glow = context.createRadialGradient(center, center, 4, center, center, 80);
  glow.addColorStop(0, "#ffd36b");
  glow.addColorStop(0.38, "#e7a53a");
  glow.addColorStop(0.76, "#9a641f");
  glow.addColorStop(1, "#4b351b");
  blob(83, glow, 8);

  // Dark fissures and a few brighter mineral veins keep the pool from reading
  // as a flat orange sticker.
  context.lineCap = "round";
  for (let index = 0; index < 14; index += 1) {
    const angle = hash2(index, 41) * Math.PI * 2;
    const inner = 9 + hash2(index, 53) * 22;
    const outer = 48 + hash2(index, 67) * 33;
    context.strokeStyle = index % 3 === 0 ? "rgba(255, 224, 150, 0.34)" : "rgba(42, 30, 17, 0.58)";
    context.lineWidth = index % 3 === 0 ? 1.1 : 1.8;
    context.beginPath();
    context.moveTo(center + Math.cos(angle) * inner, center + Math.sin(angle) * inner);
    context.quadraticCurveTo(
      center + Math.cos(angle + 0.28) * outer * 0.62,
      center + Math.sin(angle + 0.28) * outer * 0.62,
      center + Math.cos(angle + 0.1) * outer,
      center + Math.sin(angle + 0.1) * outer
    );
    context.stroke();
  }
  for (let index = 0; index < 160; index += 1) {
    const angle = hash2(index, 101) * Math.PI * 2;
    const radius = Math.sqrt(hash2(index, 113)) * 78;
    context.fillStyle = hash2(index, 127) > 0.55 ? "rgba(255, 227, 146, 0.62)" : "rgba(51, 34, 17, 0.62)";
    context.fillRect(center + Math.cos(angle) * radius, center + Math.sin(angle) * radius, 1.6, 1.2);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 4;
  return texture;
}

function hash2(x: number, y: number): number {
  let value = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
}
