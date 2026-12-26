import * as THREE from 'three';

/**
 * Stage 4A Procedural PBR CanvasTexture Generator (Zero external files / zero 404s).
 * Generates seamless tileable `map` (sRGB), `normalMap` (linear Sobel height-to-normal),
 * and `roughnessMap` (linear) at 512x512 (or 256x256 on Low quality) with RepeatWrapping
 * and anisotropy <= 4.
 *
 * Albedo maps are intentionally calibrated around high-value neutral luminance (~0.84–0.95)
 * so multiplying with each material's calibrated hex color or vertexColors preserves exact
 * Stage 2A/3 palette tones while adding crisp architectural micro-detail.
 */

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function hashPeriodic(ix, iy, px, py, seed) {
  const wx = ((ix % px) + px) % px;
  const wy = ((iy % py) + py) % py;
  const s = Math.sin(wx * 127.1 + wy * 311.7 + seed * 74.7) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * Tileable 2D value noise with exact integer periods (px, py) so textures wrap seamlessly.
 */
function tileNoise(u, v, px, py, seed = 1) {
  const x = u * px;
  const y = v * py;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const a = hashPeriodic(ix, iy, px, py, seed);
  const b = hashPeriodic(ix + 1, iy, px, py, seed);
  const c = hashPeriodic(ix, iy + 1, px, py, seed);
  const d = hashPeriodic(ix + 1, iy + 1, px, py, seed);

  return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
}

function tileFbm(u, v, px, py, octaves = 3, seed = 1) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fx = px;
  let fy = py;
  for (let i = 0; i < octaves; i++) {
    sum += tileNoise(u, v, fx, fy, seed + i * 19.3) * amp;
    norm += amp;
    fx *= 2;
    fy *= 2;
    amp *= 0.5;
  }
  return sum / norm;
}

/**
 * Converts a tileable float height buffer [0..1] into an OpenGL normal map canvas
 * using a 3x3 Sobel kernel with wrapped edge sampling.
 */
function buildNormalCanvas(heights, size, strength) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;

  const sample = (x, y) => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return heights[wy * size + wx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const gx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const gy = (bl + 2 * b + br) - (tl + 2 * t + tr);

      const nx = -gx * strength;
      const ny = gy * strength; // OpenGL +Y upward green channel convention
      const nz = 1.0;
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);

      const idx = (y * size + x) * 4;
      d[idx] = clamp(Math.round((nx * invLen * 0.5 + 0.5) * 255), 0, 255);
      d[idx + 1] = clamp(Math.round((ny * invLen * 0.5 + 0.5) * 255), 0, 255);
      d[idx + 2] = clamp(Math.round((nz * invLen * 0.5 + 0.5) * 255), 0, 255);
      d[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas;
}

function finalizeTexture(canvas, colorSpace, anisotropy) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = colorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = clamp(anisotropy, 1, 4);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Pixel-level generator factory for each of the 7 Stage 4A PBR texture slots.
 */
function generateSlotCanvases(slotName, size) {
  const diffCanvas = document.createElement('canvas');
  diffCanvas.width = size;
  diffCanvas.height = size;
  const diffCtx = diffCanvas.getContext('2d');
  const diffImg = diffCtx.createImageData(size, size);

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const roughCtx = roughCanvas.getContext('2d');
  const roughImg = roughCtx.createImageData(size, size);

  const heights = new Float32Array(size * size);
  const dd = diffImg.data;
  const rd = roughImg.data;
  let normalStrength = 2.4;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const pIdx = y * size + x;
      const idx = pIdx * 4;

      let r = 232;
      let g = 230;
      let b = 226;
      let h = 0.5;
      let rough = 225;

      if (slotName === 'rock_06') {
        // Stratified sandstone bands, softened vertical fractures & fine mineral sandstone grit
        normalStrength = 2.3;
        const warp = (tileFbm(u, v, 4, 4, 3, 11) - 0.5) * 0.08;
        const vW = (v + warp + 1) % 1;
        const strata = 0.5 + 0.5 * Math.sin(vW * Math.PI * 16) * 0.62 + 0.38 * Math.sin(vW * Math.PI * 34);
        const fractureField = Math.abs(tileFbm(u, v, 8, 2, 3, 29) - 0.5) * 2.0;
        const fracture = Math.pow(clamp(1.0 - fractureField * 3.8, 0, 1), 2.1);
        const grit = tileFbm(u, v, 24, 24, 2, 47);
        const fineGrit = tileFbm(u, v, 36, 36, 2, 59);
        const microSand = tileNoise(u, v, 64, 64, 67);

        h = clamp(
          0.46 + strata * 0.25 + (grit - 0.5) * 0.2 + (fineGrit - 0.5) * 0.14 - fracture * 0.28,
          0,
          1
        );
        const ao = 1.0 - fracture * 0.19 - (1.0 - strata) * 0.055;
        const grain = 0.91 + grit * 0.1 + fineGrit * 0.06 + (microSand - 0.5) * 0.04;
        const lum = clamp(240 * ao * grain, 168, 252);
        r = lum;
        g = lum * 0.985;
        b = lum * 0.955;
        rough = clamp(Math.round(220 + fracture * 22 + (1 - fineGrit) * 22), 190, 255);
      } else if (slotName === 'roof_tiles') {
        // Scalloped Japanese kawara tile rows with crisp tile-edge normal depth & faint moss variation
        normalStrength = 3.6;
        const cols = 14;
        const rows = 10;
        const tx = (u * cols) % 1;
        const ty = (v * rows) % 1;
        const rowIdx = Math.floor(v * rows);
        const colIdx = Math.floor(u * cols);

        // Concave scallop trough + rounded convex overlap rib
        const scallop = 0.5 + 0.5 * Math.cos((tx - 0.5) * Math.PI * 2);
        const tileSlope = 1.0 - ty * 0.42;
        const lipShadow = ty > 0.86 ? (ty - 0.86) / 0.14 : 0.0;
        const tileVar = hashPeriodic(colIdx, rowIdx, cols, rows, 71);
        const weather = tileFbm(u, v, 8, 8, 3, 83);
        const mossPatch = clamp((weather - 0.62) * 2.2, 0, 1) * (lipShadow * 0.8 + 0.2);

        h = clamp(scallop * 0.55 + tileSlope * 0.35 - lipShadow * 0.42 + (weather - 0.5) * 0.08, 0, 1);
        const shade = (0.86 + tileVar * 0.14 + scallop * 0.1) * (1.0 - lipShadow * 0.34);
        r = clamp(Math.round(234 * shade - mossPatch * 32), 110, 252);
        g = clamp(Math.round(232 * shade - mossPatch * 8), 115, 252);
        b = clamp(Math.round(228 * shade - mossPatch * 28), 108, 250);
        rough = clamp(Math.round(205 + lipShadow * 40 + (1 - tileVar) * 28 + mossPatch * 25), 170, 255);
      } else if (slotName === 'factory_wall') {
        // Standing-seam / ribbed copper-patina metal roof with oxidation mottling
        normalStrength = 3.0;
        const ribs = 16;
        const rx = (u * ribs) % 1;
        const seamDist = Math.min(rx, 1.0 - rx);
        const seamRidge = clamp(1.0 - seamDist / 0.085, 0, 1);
        const lockJoint = Math.abs(((v * 4) % 1) - 0.5) < 0.018 ? 1.0 : 0.0;
        const patina = tileFbm(u, v, 8, 8, 3, 107);
        const streak = tileFbm(u, v, 16, 4, 2, 119);

        h = clamp(0.38 + seamRidge * 0.52 + lockJoint * 0.14 + (patina - 0.5) * 0.1, 0, 1);
        const mottle = 0.87 + patina * 0.18 + (streak - 0.5) * 0.08;
        const seamShade = 1.0 + seamRidge * 0.12 - (seamDist > 0.085 && seamDist < 0.13 ? 0.16 : 0);
        r = clamp(Math.round(218 * mottle * seamShade), 130, 252);
        g = clamp(Math.round(236 * mottle * seamShade), 145, 255);
        b = clamp(Math.round(228 * mottle * seamShade), 140, 254);
        rough = clamp(Math.round(188 + patina * 52 + seamRidge * 18), 150, 255);
      } else if (slotName === 'dark_planks') {
        // Weathered timber plank seams, wood grain fibers & roughness breakup
        normalStrength = 2.6;
        const planks = 10;
        const py = (v * planks) % 1;
        const plankIdx = Math.floor(v * planks);
        const seamY = Math.min(py, 1.0 - py) < 0.042 ? 1.0 : 0.0;
        const stagger = (hashPeriodic(plankIdx, 0, planks, 1, 131) * 0.7) % 1;
        const buttDist = Math.abs(((u + stagger) % 1) - 0.5);
        const seamX = buttDist < 0.008 ? 1.0 : 0.0;
        const seam = Math.max(seamY, seamX);

        const plankTone = hashPeriodic(plankIdx, 3, planks, 4, 149);
        const grain = tileFbm(u, v, 4, 36, 3, 163);
        const fineGrain = tileNoise(u, v, 8, 64, 173);

        h = clamp(0.56 + (grain - 0.5) * 0.22 + (fineGrain - 0.5) * 0.1 - seam * 0.48, 0, 1);
        const shade = (0.84 + plankTone * 0.16 + (grain - 0.5) * 0.14) * (1.0 - seam * 0.42);
        r = clamp(Math.round(238 * shade), 105, 252);
        g = clamp(Math.round(232 * shade), 100, 248);
        b = clamp(Math.round(222 * shade), 92, 242);
        rough = clamp(Math.round(205 + seam * 45 + (1 - grain) * 32), 175, 255);
      } else if (slotName === 'white_stucco') {
        // Fine matte plaster grain with faint vertical rain-streak & lower-wall weathering
        normalStrength = 1.65;
        const fine = tileFbm(u, v, 24, 24, 3, 191);
        const broad = tileFbm(u, v, 4, 4, 3, 211);
        const rainStreak = tileFbm(u, v, 14, 2, 2, 223);
        const lowerWeather = clamp((v - 0.68) / 0.32, 0, 1) * (0.4 + 0.6 * rainStreak);

        h = clamp(0.5 + (fine - 0.5) * 0.32 + (broad - 0.5) * 0.16, 0, 1);
        const tint = 0.94 + (fine - 0.5) * 0.07 + (broad - 0.5) * 0.06 - lowerWeather * 0.09 - (1 - rainStreak) * 0.03;
        r = clamp(Math.round(245 * tint), 185, 254);
        g = clamp(Math.round(243 * tint), 182, 253);
        b = clamp(Math.round(238 * tint - lowerWeather * 10), 175, 250);
        rough = clamp(Math.round(224 + (1 - fine) * 26 + lowerWeather * 12), 205, 255);
      } else if (slotName === 'cobblestone_01') {
        // Worn rounded stone blocks, gritty mortar seams & subtle moss/dirt tint
        normalStrength = 3.5;
        const rows = 10;
        const cols = 8;
        const rowIdx = Math.floor(v * rows);
        const offsetU = (rowIdx % 2) * 0.5;
        const su = (u * cols + offsetU) % 1;
        const sv = (v * rows) % 1;
        const colIdx = Math.floor(u * cols + offsetU) % cols;

        // Rounded pillow stone profile with recessed mortar channel
        const dx = Math.abs(su - 0.5) * 2.0;
        const dy = Math.abs(sv - 0.5) * 2.0;
        const edgeDist = Math.max(dx, dy);
        const cornerDist = Math.hypot(Math.max(0, dx - 0.68), Math.max(0, dy - 0.68)) / 0.32;
        const mortar = clamp(Math.max((edgeDist - 0.82) / 0.18, cornerDist - 0.72), 0, 1);

        const stoneTone = hashPeriodic(colIdx, rowIdx, cols, rows, 241);
        const grit = tileFbm(u, v, 20, 20, 3, 257);
        const moss = mortar * clamp((tileFbm(u, v, 6, 6, 2, 269) - 0.45) * 2.2, 0, 1);

        const dome = Math.sqrt(clamp(1.0 - mortar * mortar, 0, 1));
        h = clamp(dome * 0.68 + (grit - 0.5) * 0.22 - mortar * 0.32, 0, 1);

        const baseShade = (0.82 + stoneTone * 0.2 + (grit - 0.5) * 0.14) * (1.0 - mortar * 0.34);
        r = clamp(Math.round(234 * baseShade - moss * 34), 108, 250);
        g = clamp(Math.round(231 * baseShade - moss * 12), 112, 248);
        b = clamp(Math.round(224 * baseShade - moss * 32), 102, 244);
        rough = clamp(Math.round(206 + mortar * 46 + (1 - grit) * 24), 175, 255);
      } else {
        // ground_soil: fine packed-earth, rich woodland moss/dry-grass foliage micro-noise & micro-pebbles
        normalStrength = 2.75;
        const soil = tileFbm(u, v, 6, 6, 3, 281);
        const midEarth = tileFbm(u, v, 16, 16, 3, 287);
        const grass = tileFbm(u, v, 12, 12, 3, 293);
        const fineGrass = tileFbm(u, v, 32, 32, 2, 299);
        const pebbles = tileNoise(u, v, 48, 48, 307);
        const microFoliage = tileNoise(u, v, 96, 96, 313);
        const pebbleBump = pebbles > 0.78 ? (pebbles - 0.78) * 3.1 : 0.0;
        const grassMask = clamp((grass * 0.62 + fineGrass * 0.38 - 0.44) * 2.9, 0, 1);

        h = clamp(
          0.45 +
            (soil - 0.5) * 0.22 +
            (midEarth - 0.5) * 0.2 +
            (microFoliage - 0.5) * 0.16 +
            pebbleBump * 0.4 +
            grassMask * 0.15,
          0,
          1
        );
        const baseLum =
          218 + (soil - 0.5) * 28 + (midEarth - 0.5) * 26 + (microFoliage - 0.5) * 22 + pebbleBump * 18;
        r = clamp(Math.round(baseLum - grassMask * 32), 125, 248);
        g = clamp(Math.round(baseLum * 0.995 - grassMask * 8), 136, 250);
        b = clamp(Math.round(baseLum * 0.92 - grassMask * 36), 118, 242);
        rough = clamp(Math.round(226 + (1 - midEarth) * 20 + (1 - microFoliage) * 12), 205, 255);
      }

      heights[pIdx] = h;
      dd[idx] = r;
      dd[idx + 1] = g;
      dd[idx + 2] = b;
      dd[idx + 3] = 255;

      rd[idx] = rough;
      rd[idx + 1] = rough;
      rd[idx + 2] = rough;
      rd[idx + 3] = 255;
    }
  }

  diffCtx.putImageData(diffImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);
  const normalCanvas = buildNormalCanvas(heights, size, normalStrength);

  return { diffCanvas, normalCanvas, roughCanvas };
}

// ---------------------------------------------------------------------------
// Cache & lifecycle management
// ---------------------------------------------------------------------------

/** @type {Map<string, { map: THREE.CanvasTexture, normalMap: THREE.CanvasTexture, roughnessMap: THREE.CanvasTexture, resolution: number }>} */
const textureSetCache = new Map();
let currentResolution = 512;
let currentAnisotropy = 4;

/**
 * Configures global procedural texture resolution (512 on Medium/High, 256 on Low)
 * and anisotropy (<= 4). Call before material creation or via setProceduralTextureResolution().
 */
export function configureProceduralTextures(resolution = 512, maxAnisotropy = 4) {
  currentResolution = resolution <= 256 ? 256 : 512;
  currentAnisotropy = clamp(maxAnisotropy, 1, 4);
}

/**
 * Returns a cached procedural PBR texture set (`map`, `normalMap`, `roughnessMap`)
 * for a given slot name (`rock_06`, `roof_tiles`, `factory_wall`, `dark_planks`,
 * `white_stucco`, `cobblestone_01`, `ground_soil`).
 */
export function getProceduralTextureSet(slotName, resolution = currentResolution, maxAnisotropy = currentAnisotropy) {
  const res = resolution <= 256 ? 256 : 512;
  const aniso = clamp(maxAnisotropy, 1, 4);
  const key = `${slotName}@${res}`;
  const existing = textureSetCache.get(key);
  if (existing) return existing;

  const { diffCanvas, normalCanvas, roughCanvas } = generateSlotCanvases(slotName, res);
  const set = {
    map: finalizeTexture(diffCanvas, THREE.SRGBColorSpace, aniso),
    normalMap: finalizeTexture(normalCanvas, THREE.NoColorSpace, aniso),
    roughnessMap: finalizeTexture(roughCanvas, THREE.NoColorSpace, aniso),
    resolution: res,
  };

  textureSetCache.set(key, set);
  return set;
}

/**
 * Disposes all cached procedural textures not matching `keepResolution` (or all if omitted)
 * so switching quality levels never leaks GPU memory.
 */
export function disposeProceduralTextures(keepResolution = null) {
  for (const [key, set] of textureSetCache.entries()) {
    if (keepResolution !== null && set.resolution === keepResolution) continue;
    set.map.dispose();
    set.normalMap.dispose();
    set.roughnessMap.dispose();
    textureSetCache.delete(key);
  }
}
