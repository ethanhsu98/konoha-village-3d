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
        // Worn rounded stone blocks, softened gritty mortar seams (~25% softer contrast) & subtle moss tint
        normalStrength = 2.65;
        const rows = 10;
        const cols = 8;
        const rowIdx = Math.floor(v * rows);
        const offsetU = (rowIdx % 2) * 0.5;
        const su = (u * cols + offsetU) % 1;
        const sv = (v * rows) % 1;
        const colIdx = Math.floor(u * cols + offsetU) % cols;

        // Rounded pillow stone profile with gently recessed mortar channel
        const dx = Math.abs(su - 0.5) * 2.0;
        const dy = Math.abs(sv - 0.5) * 2.0;
        const edgeDist = Math.max(dx, dy);
        const cornerDist = Math.hypot(Math.max(0, dx - 0.68), Math.max(0, dy - 0.68)) / 0.32;
        const mortar = clamp(Math.max((edgeDist - 0.82) / 0.18, cornerDist - 0.72), 0, 1);

        const stoneTone = hashPeriodic(colIdx, rowIdx, cols, rows, 241);
        const grit = tileFbm(u, v, 20, 20, 3, 257);
        const moss = mortar * clamp((tileFbm(u, v, 6, 6, 2, 269) - 0.45) * 2.0, 0, 1);

        const dome = Math.sqrt(clamp(1.0 - mortar * mortar, 0, 1));
        h = clamp(dome * 0.66 + (grit - 0.5) * 0.2 - mortar * 0.23, 0, 1);

        const baseShade = (0.85 + stoneTone * 0.17 + (grit - 0.5) * 0.12) * (1.0 - mortar * 0.24);
        r = clamp(Math.round(234 * baseShade - moss * 26), 124, 250);
        g = clamp(Math.round(231 * baseShade - moss * 10), 126, 248);
        b = clamp(Math.round(224 * baseShade - moss * 24), 118, 244);
        rough = clamp(Math.round(206 + mortar * 36 + (1 - grit) * 22), 178, 255);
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

// ---------------------------------------------------------------------------
// Stage 5B: Procedural Alpha-Cutout Foliage Cards & Soft Radial Contact AO
// ---------------------------------------------------------------------------

function makeSeededRand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates a crisp 512x512 alpha-cutout Japanese cedar / pine bough CanvasTexture.
 * High-value neutral-tinted foliage strokes multiply cleanly with per-instance color
 * and vertex AO, cutting naturally at alphaTest: 0.42 with zero rectangular borders.
 */
function buildPineNeedleCardCanvas(size = 512) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);

  const rand = makeSeededRand(51501);
  const cx = size * 0.5;
  const baseY = size * 0.91;
  const tipY = size * 0.08;

  // Helper to paint a radiating cluster of fine overlapping pine needles along a twig
  const drawNeedleTuft = (x, y, dirAngle, scale, brightness) => {
    const needles = 11 + Math.floor(rand() * 7);
    for (let i = 0; i < needles; i++) {
      const fan = ((i / (needles - 1)) - 0.5) * 2.15 + (rand() - 0.5) * 0.22;
      const ang = dirAngle + fan;
      const len = (24 + rand() * 30) * scale;
      const width = (2.6 + rand() * 2.2) * scale;
      const shade = clamp(brightness + (rand() - 0.45) * 0.24, 0.56, 1.0);
      const r = Math.round(clamp(shade * 224 + (rand() - 0.5) * 14, 115, 252));
      const g = Math.round(clamp(shade * 244 + (rand() - 0.5) * 12, 130, 255));
      const b = Math.round(clamp(shade * 212 + (rand() - 0.5) * 14, 105, 245));

      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.96)`;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x, y);
      const midX = x + Math.cos(ang) * len * 0.55;
      const midY = y + Math.sin(ang) * len * 0.55 + len * 0.06;
      const endX = x + Math.cos(ang) * len;
      const endY = y + Math.sin(ang) * len + len * 0.14;
      ctx.quadraticCurveTo(midX, midY, endX, endY);
      ctx.stroke();
    }
  };

  // Sub-branch skeleton fanning from the woody base up into a lush feathered cedar bough
  const branches = [
    // Central main spine
    { x0: cx, y0: baseY, x1: cx + 4, y1: tipY, steps: 14, scale: 1.05, bright: 0.9 },
    // Left & right sweeping lower-to-upper lateral boughs
    { x0: cx, y0: size * 0.80, x1: size * 0.14, y1: size * 0.62, steps: 9, scale: 0.98, bright: 0.82 },
    { x0: cx, y0: size * 0.80, x1: size * 0.86, y1: size * 0.60, steps: 9, scale: 0.98, bright: 0.84 },
    { x0: cx, y0: size * 0.64, x1: size * 0.10, y1: size * 0.40, steps: 10, scale: 1.02, bright: 0.88 },
    { x0: cx, y0: size * 0.64, x1: size * 0.90, y1: size * 0.42, steps: 10, scale: 1.02, bright: 0.90 },
    { x0: cx, y0: size * 0.47, x1: size * 0.18, y1: size * 0.24, steps: 8, scale: 0.90, bright: 0.94 },
    { x0: cx, y0: size * 0.47, x1: size * 0.82, y1: size * 0.25, steps: 8, scale: 0.90, bright: 0.95 },
    { x0: cx, y0: size * 0.30, x1: size * 0.30, y1: size * 0.13, steps: 6, scale: 0.78, bright: 0.97 },
    { x0: cx, y0: size * 0.30, x1: size * 0.70, y1: size * 0.14, steps: 6, scale: 0.78, bright: 0.97 },
  ];

  // Pass 1: Back darker shaded needle bed for lush overlapping volume
  for (const br of branches) {
    const ang = Math.atan2(br.y1 - br.y0, br.x1 - br.x0);
    for (let s = 1; s <= br.steps; s++) {
      const t = s / br.steps;
      const px = lerp(br.x0, br.x1, t) + (rand() - 0.5) * 10;
      const py = lerp(br.y0, br.y1, t) + (rand() - 0.5) * 10;
      const sc = br.scale * lerp(1.05, 0.58, t);
      drawNeedleTuft(px, py, ang, sc, br.bright * 0.74);
    }
  }

  // Pass 2: Subtle dark woody stems & forks peeking through inner needles
  ctx.lineCap = 'round';
  for (let bi = 0; bi < branches.length; bi++) {
    const br = branches[bi];
    ctx.strokeStyle = 'rgba(110, 88, 70, 0.92)';
    ctx.lineWidth = bi === 0 ? 7.5 : 4.2;
    ctx.beginPath();
    ctx.moveTo(br.x0, br.y0);
    ctx.lineTo(lerp(br.x0, br.x1, 0.78), lerp(br.y0, br.y1, 0.78));
    ctx.stroke();
  }

  // Pass 3: Sunlit foreground needle fans with crisp outer tips
  for (const br of branches) {
    const ang = Math.atan2(br.y1 - br.y0, br.x1 - br.x0);
    for (let s = 1; s <= br.steps; s++) {
      const t = s / br.steps;
      const px = lerp(br.x0, br.x1, t) + (rand() - 0.5) * 8;
      const py = lerp(br.y0, br.y1, t) + (rand() - 0.5) * 8;
      const sc = br.scale * lerp(0.95, 0.54, t);
      drawNeedleTuft(px, py, ang, sc, lerp(br.bright * 0.88, 1.0, t));
    }
  }

  return canvas;
}

/**
 * Generates a lush 512x512 alpha-cutout broadleaf foliage cluster CanvasTexture.
 * Overlapping individual pointed oval leaves arranged into billowing sub-clusters
 * leave airy serrated silhouette cutouts so sunlight filters gently through branches.
 */
function buildBroadleafClusterCardCanvas(size = 512) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);

  const rand = makeSeededRand(51502);
  const cx = size * 0.5;
  const cy = size * 0.5;

  const drawLeaf = (x, y, rx, ry, angle, shade, warmShift) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);

    const r = Math.round(clamp(shade * (224 + warmShift * 24), 108, 255));
    const g = Math.round(clamp(shade * (244 + warmShift * 8), 126, 255));
    const b = Math.round(clamp(shade * (206 - warmShift * 18), 96, 245));

    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.98)`;
    ctx.beginPath();
    ctx.moveTo(-rx, 0);
    ctx.bezierCurveTo(-rx * 0.45, -ry * 1.15, rx * 0.45, -ry * 1.05, rx, 0);
    ctx.bezierCurveTo(rx * 0.45, ry * 1.05, -rx * 0.45, ry * 1.15, -rx, 0);
    ctx.closePath();
    ctx.fill();

    // Faint central leaf midrib & subtle rim highlight
    ctx.strokeStyle = `rgba(${Math.min(255, r + 18)}, ${Math.min(255, g + 16)}, ${Math.min(255, b + 12)}, 0.42)`;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(-rx * 0.72, 0);
    ctx.lineTo(rx * 0.76, 0);
    ctx.stroke();

    ctx.restore();
  };

  // 5 organic sub-cluster puffs forming a soft, irregular cloud-like leafy silhouette
  const clusters = [
    { x: cx, y: cy - 10, rad: size * 0.25, count: 44, baseShade: 0.92 },
    { x: cx - size * 0.17, y: cy + size * 0.05, rad: size * 0.19, count: 32, baseShade: 0.85 },
    { x: cx + size * 0.18, y: cy + size * 0.04, rad: size * 0.19, count: 32, baseShade: 0.88 },
    { x: cx - size * 0.08, y: cy - size * 0.18, rad: size * 0.17, count: 28, baseShade: 0.96 },
    { x: cx + size * 0.10, y: cy - size * 0.16, rad: size * 0.16, count: 26, baseShade: 0.97 },
    { x: cx, y: cy + size * 0.19, rad: size * 0.15, count: 22, baseShade: 0.78 },
  ];

  // Pass 1: Deep shaded interior leaves giving dense canopy core
  for (const cl of clusters) {
    for (let i = 0; i < Math.floor(cl.count * 0.55); i++) {
      const a = rand() * Math.PI * 2;
      const dist = Math.sqrt(rand()) * cl.rad * 0.92;
      const lx = cl.x + Math.cos(a) * dist;
      const ly = cl.y + Math.sin(a) * dist;
      const rx = 18 + rand() * 16;
      const ry = rx * (0.48 + rand() * 0.22);
      const outAng = Math.atan2(ly - cy, lx - cx) + (rand() - 0.5) * 1.1;
      drawLeaf(lx, ly, rx, ry, outAng, cl.baseShade * (0.68 + rand() * 0.14), (rand() - 0.5) * 0.6);
    }
  }

  // Pass 2: Subtle interior dark woody twig forks
  ctx.strokeStyle = 'rgba(104, 82, 64, 0.85)';
  ctx.lineWidth = 4.5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx, cy + size * 0.26);
  ctx.lineTo(cx, cy - size * 0.06);
  ctx.moveTo(cx, cy + size * 0.08);
  ctx.lineTo(cx - size * 0.16, cy - size * 0.02);
  ctx.moveTo(cx, cy + size * 0.06);
  ctx.lineTo(cx + size * 0.17, cy - size * 0.03);
  ctx.stroke();

  // Pass 3: Sunlit outer & upper leaves creating crisp serrated leafy margins
  for (const cl of clusters) {
    for (let i = 0; i < cl.count; i++) {
      const a = rand() * Math.PI * 2;
      const dist = Math.pow(rand(), 0.62) * cl.rad;
      const lx = cl.x + Math.cos(a) * dist;
      const ly = cl.y + Math.sin(a) * dist;
      // Keep leaves comfortably inside canvas border so UV edges stay 100% transparent
      const edgeDist = Math.hypot(lx - cx, ly - cy);
      if (edgeDist > size * 0.435) continue;

      const rx = 15 + rand() * 15;
      const ry = rx * (0.46 + rand() * 0.24);
      const outAng = Math.atan2(ly - cy, lx - cx) + (rand() - 0.5) * 0.95;
      const topLift = clamp(1.0 - ly / size, 0, 1) * 0.14;
      const shade = clamp(cl.baseShade * (0.86 + rand() * 0.16) + topLift, 0.68, 1.0);
      drawLeaf(lx, ly, rx, ry, outAng, shade, (rand() - 0.35) * 0.9);
    }
  }

  return canvas;
}

/**
 * Generates a soft radial Contact AO decal texture (256x256 RGBA) with smooth falloff
 * to seat trees, buildings, and wooden dock posts softly into the earth.
 */
function buildContactAOTextureCanvas(size = 256) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);

  const c = size * 0.5;
  const grad = ctx.createRadialGradient(c, c, size * 0.04, c, c, size * 0.49);
  grad.addColorStop(0.0, 'rgba(18, 20, 16, 0.96)');
  grad.addColorStop(0.36, 'rgba(20, 22, 18, 0.72)');
  grad.addColorStop(0.68, 'rgba(22, 24, 20, 0.28)');
  grad.addColorStop(0.88, 'rgba(22, 24, 20, 0.07)');
  grad.addColorStop(1.0, 'rgba(22, 24, 20, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return canvas;
}

let cachedFoliageCards = null;

/**
 * Returns cached procedural Stage 5B alpha-cutout foliage textures (`pineMap`,
 * `broadleafMap`) and soft radial `contactAOMap` (zero external file requests).
 */
export function getFoliageCardTextures(maxAnisotropy = currentAnisotropy) {
  if (cachedFoliageCards) return cachedFoliageCards;

  const aniso = clamp(maxAnisotropy, 1, 4);

  const makeCardTex = (canvas, srgb = true) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = aniso;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  };

  cachedFoliageCards = {
    pineMap: makeCardTex(buildPineNeedleCardCanvas(512), true),
    broadleafMap: makeCardTex(buildBroadleafClusterCardCanvas(512), true),
    contactAOMap: makeCardTex(buildContactAOTextureCanvas(256), true),
  };

  return cachedFoliageCards;
}

