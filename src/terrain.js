import * as THREE from 'three';

/**
 * World coordinate system: 1 unit = 1 meter.
 * Stage 1 Hokage monument slot count — change to 5 or 7 in later stages
 * to recompute evenly spaced mounting anchors across the cliff recess.
 */
export const HOKAGE_SLOT_COUNT = 5;

const SLOT_WIDTH = 16;
const SLOT_HEIGHT = 21;
const SLOT_DEPTH = 4;
const RECESS_BOUNDS = Object.freeze({
  xMin: -60,
  xMax: 60,
  yMin: 36,
  yMax: 58,
  z: -56,
});

function buildHokageSlots(count) {
  const recessWidth = RECESS_BOUNDS.xMax - RECESS_BOUNDS.xMin;
  // Keep 6m margin at each end of the carved recess strip (usable 108m on 120m recess -> X = -46, -23, 0, +23, +46 for 5x16m slabs).
  const usableWidth = recessWidth - 12;
  const maxSlotW = count > 1 ? Math.min(SLOT_WIDTH, (usableWidth - (count - 1) * 2.0) / count) : SLOT_WIDTH;
  const centerSpan = count === 1 ? 0 : usableWidth - maxSlotW;
  const centerY = (RECESS_BOUNDS.yMin + RECESS_BOUNDS.yMax) * 0.5; // 47.0m (spans 36.5m–57.5m)

  const slots = [];
  for (let i = 0; i < count; i++) {
    const x = count === 1 ? 0 : -centerSpan * 0.5 + (i * centerSpan) / (count - 1);
    slots.push({
      index: i,
      label: `SLOT ${i + 1}`,
      position: { x: Number(x.toFixed(3)), y: centerY, z: RECESS_BOUNDS.z },
      rotation: { x: 0, y: 0, z: 0 },
      size: { width: Number(maxSlotW.toFixed(3)), height: SLOT_HEIGHT, depth: SLOT_DEPTH },
    });
  }
  return slots;
}

export const STAGE_ANCHORS = {
  hokageSlotCount: HOKAGE_SLOT_COUNT,
  recessBounds: RECESS_BOUNDS,
  hokageSlots: buildHokageSlots(HOKAGE_SLOT_COUNT),
  plaza: { x: 0, y: 3.6, z: -24, radius: 18 },
  hokageTower: { x: 0, y: 4.0, z: -24, baseRadius: 11 },
  canal: { xMin: -130, xMax: 130, zMin: 44, zMax: 62, waterY: 0.0, bankY: 2.0, bedY: -1.4 },
  mainBridge: { x: 0, zStart: 43, zEnd: 63, width: 8, peakY: 4.6 },
  sideBridges: [
    { x: -58, zStart: 43.5, zEnd: 62.5, width: 5.2, peakY: 3.6 },
    { x: 62, zStart: 43.5, zEnd: 62.5, width: 5.2, peakY: 3.6 },
  ],
  boatMoorings: [
    { x: -11.5, y: 0.0, z: 58.6, rotY: 0.04, hasCanopy: true, bank: 'south', stepX: -11.5, stepZ: 62.0 },
    { x: 15.0, y: 0.0, z: 46.5, rotY: -0.05, hasCanopy: true, bank: 'north', stepX: 15.0, stepZ: 44.0 },
    { x: 31.0, y: 0.0, z: 58.7, rotY: 0.03, hasCanopy: false, bank: 'south', stepX: 31.0, stepZ: 62.0 },
  ],
  mainAvenue: { halfWidth: 4.5, northStartZ: -8, northEndZ: 44, southStartZ: 62, southEndZ: 95 },
  sideStreets: {
    crossZ: 13.0,
    crossHalfWidth: 3.0,
    crossHalfLength: 96,
    westConnectorX: -58,
    eastConnectorX: 62,
    connectorHalfWidth: 2.75,
  },
};

// ---------------------------------------------------------------------------
// Deterministic pure-JS noise & math helpers
// ---------------------------------------------------------------------------

function hash2(ix, iy) {
  const s = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function smoothBox(val, min, max, feather) {
  return smoothstep(min - feather, min + feather, val) * (1 - smoothstep(max - feather, max + feather, val));
}

function noise2D(x, y) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);

  return lerp(lerp(a, b, ux), lerp(c, d, ux), uy) * 2 - 1;
}

function fbm2D(x, y, octaves = 4) {
  let value = 0;
  let amplitude = 0.5;
  let frequency = 1.0;
  let norm = 0;

  for (let i = 0; i < octaves; i++) {
    value += amplitude * noise2D(x * frequency, y * frequency);
    norm += amplitude;
    frequency *= 2.04;
    amplitude *= 0.5;
  }
  return value / norm;
}

function cliffCrestHeight(x) {
  const broad = fbm2D(x * 0.018, 1.7, 4) * 4.4;
  const crag = noise2D(x * 0.072, 3.1) * 1.6;
  const shoulderDip = -smoothstep(108, 145, Math.abs(x)) * 5.0;
  return clamp(70.8 + broad + crag + shoulderDip, 66.0, 76.0);
}

// ---------------------------------------------------------------------------
// Exported spatial query functions
// ---------------------------------------------------------------------------

/**
 * Returns true if (x, z) falls inside the foreground horizontal canal water channel.
 */
export function isCanal(x, z) {
  return x >= -130 && x <= 130 && z >= 44 && z <= 62;
}

/**
 * Returns true if (x, z) belongs to the central plaza, main cobblestone avenue,
 * secondary side streets, bridge approaches, or canal-bank stone promenade apron.
 */
export function isRoadOrPlaza(x, z) {
  // 1. Central Plaza around Hokage Tower
  if (Math.hypot(x, z + 24) <= 18.0) return true;
  if (Math.abs(x) <= 14.0 && z >= -41.0 && z <= -24.0) return true;

  // 2. Central cobblestone main avenue (width 9m -> |x| <= 4.5)
  if (Math.abs(x) <= 4.5 && ((z >= -8.0 && z <= 44.0) || (z >= 62.0 && z <= 95.0))) {
    return true;
  }

  // 3. Secondary side street 1: mid-village east-west cross street (width 6m)
  if (Math.abs(z - 13.0) <= 3.0 && Math.abs(x) <= 96.0) {
    return true;
  }

  // 4. Secondary side street 2: west/east bridge connector streets (width 5.5m)
  const onWestConnector = Math.abs(x + 58.0) <= 2.75;
  const onEastConnector = Math.abs(x - 62.0) <= 2.75;
  if ((onWestConnector || onEastConnector) && ((z >= -14.0 && z <= 44.0) || (z >= 62.0 && z <= 90.0))) {
    return true;
  }

  // Narrow stone promenade apron along canal coping walls so buildings set back cleanly
  if (Math.abs(x) <= 115.0 && ((z >= 41.4 && z < 44.0) || (z > 62.0 && z <= 64.6))) {
    return true;
  }

  return false;
}

/**
 * Returns world elevation Y (in meters) for any (x, z) coordinate.
 */
export function getTerrainHeight(x, z) {
  // Canal interior floor
  if (isCanal(x, z)) {
    return STAGE_ANCHORS.canal.bedY;
  }

  // Background sandstone cliff zone
  if (z < -52.0) {
    const t = clamp((-52.0 - z) / 10.0, 0, 1);
    const rise = smoothstep(0, 1, t);
    const crest = cliffCrestHeight(x);
    const plateau = fbm2D(x * 0.035, z * 0.035, 3) * 1.4 * smoothstep(-62.0, -76.0, z);
    return lerp(4.5, crest, rise) + plateau;
  }

  // South village ground (south of canal)
  if (z > 62.0) {
    const rise = smoothstep(68.0, 95.0, z) * 0.65;
    const microFade = smoothstep(64.5, 70.0, z);
    const micro = isRoadOrPlaza(x, z) ? 0 : fbm2D(x * 0.045, z * 0.045, 3) * 0.06 * microFade;
    return 2.0 + rise + micro;
  }

  // North village terraced ground (Z: -52 to +44), stepping softly from 4.5m to 2.0m
  let h = 4.5;
  h = lerp(h, 3.6, smoothstep(-36.5, -33.0, z));
  h = lerp(h, 2.85, smoothstep(-12.5, -7.5, z));
  h = lerp(h, 2.0, smoothstep(14.5, 21.0, z));

  // Lock canal bank top flat at Y = 2.0m for clean stone embankment lip
  h = lerp(h, 2.0, smoothstep(35.0, 38.0, z));

  // Smooth continuous ramp down the main avenue so street paving has no abrupt steps
  const roadBlend = (1 - smoothstep(4.5, 7.2, Math.abs(x))) * smoothBox(z, -8.5, 40.5, 3.5);
  if (roadBlend > 0) {
    const ramp = lerp(3.6, 2.0, smoothstep(-8.0, 38.0, z));
    h = lerp(h, ramp, roadBlend);
  }

  // Exact flat central plaza pad at Y = 3.6m
  const plazaDist = Math.hypot(x, z + 24.0);
  const plazaBlend = 1 - smoothstep(18.5, 21.5, plazaDist);
  if (plazaBlend > 0) {
    h = lerp(h, 3.6, plazaBlend);
  }

  // Subtle organic micro-relief attenuated on roads, plaza, and canal bank
  const edgeFade = (1 - smoothstep(35.0, 38.0, z)) * (1 - smoothstep(-52.0, -49.0, -z));
  const roadQuiet = isRoadOrPlaza(x, z) ? 0 : 1;
  const micro = fbm2D(x * 0.05, z * 0.05, 3) * 0.07 * edgeFade * roadQuiet * (1 - plazaBlend);

  return h + micro;
}

// ---------------------------------------------------------------------------
// Procedural CanvasTexture helpers (zero external assets)
// ---------------------------------------------------------------------------

function makeGrainBumpTexture(size = 256) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    const strata = Math.sin((y / size) * Math.PI * 16) * 20;
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const n = noise2D(x * 0.08, y * 0.14) * 32 + noise2D(x * 0.25, y * 0.25) * 16;
      const v = clamp(Math.round(128 + strata + n), 0, 255);
      img.data[idx] = v;
      img.data[idx + 1] = v;
      img.data[idx + 2] = v;
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 3);
  return tex;
}

function makeCobbleTexture(size = 256) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#9C9488';
  ctx.fillRect(0, 0, size, size);

  const rows = 12;
  const cols = 8;
  const cellH = size / rows;
  const cellW = size / cols;

  for (let r = 0; r < rows; r++) {
    const offsetX = r % 2 === 0 ? 0 : cellW * 0.5;
    for (let c = -1; c <= cols; c++) {
      const jitter = hash2(c + r * 17, r * 31);
      const shade = Math.round(156 + (jitter - 0.5) * 34);
      const warm = Math.round((hash2(c * 7, r + 13) - 0.5) * 12);
      ctx.fillStyle = `rgb(${shade + warm}, ${shade - 4}, ${shade - 12})`;

      const px = c * cellW + offsetX + 2;
      const py = r * cellH + 2;
      ctx.fillRect(px, py, cellW - 4, cellH - 4);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function makePlazaRadialTexture(size = 512) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const cx = size * 0.5;
  const cy = size * 0.5;

  ctx.fillStyle = '#AEA598';
  ctx.fillRect(0, 0, size, size);

  const rings = [240, 224, 185, 148, 112];
  rings.forEach((radius, idx) => {
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = idx % 2 === 0 ? '#A59B8D' : '#B5ACA0';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(72, 66, 58, 0.42)';
    ctx.stroke();
  });

  // Subtle radial paving joints
  ctx.strokeStyle = 'rgba(72, 66, 58, 0.25)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 32; i++) {
    const a = (i / 32) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * 112, cy + Math.sin(a) * 112);
    ctx.lineTo(cx + Math.cos(a) * 240, cy + Math.sin(a) * 240);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeStoneWallTexture(width = 512, height = 256) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#4B4B49';
  ctx.fillRect(0, 0, width, height);

  const rows = 8;
  const rowH = height / rows;
  for (let r = 0; r < rows; r++) {
    let x = (r % 2) * -32;
    while (x < width) {
      const w = 44 + Math.round(hash2(x * 0.13, r * 11.7) * 38);
      const tone = 114 + Math.round((hash2(r * 19.3, x * 0.07) - 0.5) * 36);
      const warm = Math.round((hash2(x * 0.21, r * 4.1) - 0.5) * 10);
      ctx.fillStyle = `rgb(${tone + warm}, ${tone + 1}, ${tone - 3})`;
      ctx.fillRect(x + 2, r * rowH + 2, w - 4, rowH - 4);
      x += w;
    }
  }

  // Subtle dark mossy waterline tint along lower 42% of canal wall
  const grad = ctx.createLinearGradient(0, height * 0.45, 0, height);
  grad.addColorStop(0, 'rgba(32, 48, 42, 0)');
  grad.addColorStop(0.55, 'rgba(28, 46, 40, 0.42)');
  grad.addColorStop(1, 'rgba(18, 34, 30, 0.78)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(16, 1);
  return tex;
}

function makeWaterNormalTexture(size = 256, seedOffset = 0) {
  const heights = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const ny = (y / size) * Math.PI * 2;
    for (let x = 0; x < size; x++) {
      const nx = (x / size) * Math.PI * 2;
      // Tileable multi-directional ripple field
      const w1 = Math.sin(nx * 2 + ny * 3 + seedOffset) * 0.42;
      const w2 = Math.sin(nx * 5 - ny * 4 + seedOffset * 1.7) * 0.26;
      const w3 = Math.cos(nx * 9 + ny * 7 - seedOffset * 0.9) * 0.14;
      const w4 = Math.sin(nx * 13 - ny * 11 + seedOffset * 2.3) * 0.08;
      heights[y * size + x] = w1 + w2 + w3 + w4;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const strength = 2.1;

  for (let y = 0; y < size; y++) {
    const yUp = (y - 1 + size) % size;
    const yDn = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xLt = (x - 1 + size) % size;
      const xRt = (x + 1) % size;

      const dx = (heights[y * size + xRt] - heights[y * size + xLt]) * strength;
      const dy = (heights[yDn * size + x] - heights[yUp * size + x]) * strength;
      const invLen = 1 / Math.sqrt(dx * dx + dy * dy + 1);

      const idx = (y * size + x) * 4;
      img.data[idx] = clamp(Math.round((-dx * invLen * 0.5 + 0.5) * 255), 0, 255);
      img.data[idx + 1] = clamp(Math.round((-dy * invLen * 0.5 + 0.5) * 255), 0, 255);
      img.data[idx + 2] = clamp(Math.round((invLen * 0.5 + 0.5) * 255), 0, 255);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(22, 3);
  return tex;
}

// ---------------------------------------------------------------------------
// Geometry builders
// ---------------------------------------------------------------------------

/**
 * Builds the high-resolution parametric sandstone cliff wall (X: [-145, 145], Z: [-115, -52])
 * with layered horizontal rock strata, vertical fBM erosion crevices, and a clean flat-ish
 * recessed monument strip at X: [-48, +48], Y: 36–58m, Z ≈ -56m (strictly zero carved faces).
 */
function buildSandstoneCliff(grainBump) {
  const segX = 280;
  const segV = 110;
  const cols = segX + 1;
  const rows = segV + 1;
  const vertCount = cols * rows;

  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const colors = new Float32Array(vertCount * 3);
  const indices = [];

  const cLight = new THREE.Color('#C8AE8C');
  const cMid = new THREE.Color('#B49876');
  const cCrevice = new THREE.Color('#7D664E');
  const cRecess = new THREE.Color('#A69276');
  const cRim = new THREE.Color('#928668');
  const tmpColor = new THREE.Color();

  for (let iv = 0; iv <= segV; iv++) {
    const v = iv / segV;
    for (let ix = 0; ix <= segX; ix++) {
      const u = ix / segX;
      const x = lerp(-145, 145, u);
      const crest = cliffCrestHeight(x);

      let y;
      let z;
      let creviceFactor = 0;
      let recessMask = 0;
      let plateauMask = 0;

      if (v <= 0.72) {
        // Front vertical cliff face sweeping from base (Y=4.5, Z≈-52) to crest (Y=66..76, Z≈-62)
        const f = v / 0.72;
        y = lerp(4.0, crest, f);

        // Gentle inward batter toward top crest
        let baseZ = lerp(-51.6, -61.5, Math.pow(f, 0.92));

        // Layered horizontal sedimentary rock strata
        const strataWave =
          Math.sin(y * 0.52 + noise2D(x * 0.03, y * 0.05) * 0.65) * 1.15 +
          Math.sin(y * 1.25) * 0.42;
        const shelfStep = (Math.floor(y / 8.5) % 2 === 0 ? 0.55 : -0.45) * Math.sin((y % 8.5) / 8.5 * Math.PI);

        // Anisotropic vertical fBM erosion fissures
        const verticalGullies = fbm2D(x * 0.055, y * 0.013, 4);
        const cragDetail = fbm2D(x * 0.16, y * 0.09, 3);
        const erosionZ = verticalGullies * 4.2 + cragDetail * 1.5;

        // Wing shoulders curve forward subtly near outer X edges for natural framing
        const wingAdvance = smoothstep(82, 138, Math.abs(x)) * 4.8 * (1 - f * 0.35);

        let faceZ = baseZ + strataWave + shelfStep + erosionZ + wingAdvance;

        // Attenuate displacement at the foot so cliff anchors solidly into Y=4.5m ground
        const footEase = smoothstep(0.0, 0.11, f);
        faceZ = lerp(-51.6, faceZ, footEase);

        // Clean carved recessed monument strip along X: [-60, +60], Y: 36–58m, Z ≈ -56m
        // Back wall sits at Z = -58.0m so 4m-deep slabs centered at Z = -56.0m mount flush.
        recessMask = smoothBox(x, -61.5, 61.5, 3.2) * smoothBox(y, 35.2, 58.8, 2.5);
        const subtleFlatGrain = fbm2D(x * 0.09, y * 0.09, 2) * 0.18;
        const recessWallZ = -58.0 + subtleFlatGrain;
        faceZ = lerp(faceZ, recessWallZ, recessMask);

        // Slight architectural rock ledge below Y=35.5m and brow overhang above Y=59m
        const lowerLedge = smoothBox(x, -63, 63, 4.0) * smoothBox(y, 32.0, 35.2, 1.4);
        const upperBrow = smoothBox(x, -64, 64, 4.5) * smoothBox(y, 58.8, 62.5, 1.6);
        faceZ += (lowerLedge * 1.3 + upperBrow * 1.8) * (1 - recessMask);

        z = faceZ;
        creviceFactor = clamp((-erosionZ - 0.8) / 4.2, 0, 1) * (1 - recessMask * 0.9);
      } else {
        // Craggy cliff-top plateau receding from Z≈-61.5 back to Z=-115
        const p = (v - 0.72) / 0.28;
        plateauMask = smoothstep(0.0, 0.18, p);
        z = lerp(-61.5, -115.0, p);
        const topRelief = fbm2D(x * 0.032, z * 0.036, 4) * 3.8 * smoothstep(0.0, 0.25, p);
        y = crest + topRelief + p * 3.0;
        creviceFactor = clamp((-topRelief) / 4.0, 0, 0.45);
      }

      const vi = iv * cols + ix;
      positions[vi * 3] = x;
      positions[vi * 3 + 1] = y;
      positions[vi * 3 + 2] = z;

      uvs[vi * 2] = u * 8.0;
      uvs[vi * 2 + 1] = v * 4.0;

      // Strata-aware vertex coloring
      const strataBand = clamp(0.5 + 0.5 * Math.sin(y * 0.58 + noise2D(x * 0.04, y * 0.04) * 0.9), 0, 1);
      tmpColor.copy(cMid).lerp(cLight, strataBand * 0.72);
      tmpColor.lerp(cCrevice, creviceFactor * 0.78);
      tmpColor.lerp(cRecess, recessMask * 0.85);
      tmpColor.lerp(cRim, plateauMask * 0.55);

      colors[vi * 3] = tmpColor.r;
      colors[vi * 3 + 1] = tmpColor.g;
      colors[vi * 3 + 2] = tmpColor.b;
    }
  }

  // CCW winding so cliff front normal points +Z and plateau normal points +Y
  for (let iv = 0; iv < segV; iv++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iv * cols + ix;
      const b = a + 1;
      const c = (iv + 1) * cols + ix + 1;
      const d = (iv + 1) * cols + ix;
      indices.push(a, b, d, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.92,
    metalness: 0.02,
    bumpMap: grainBump,
    bumpScale: 0.35,
  });

  const cliffMesh = new THREE.Mesh(geo, mat);
  cliffMesh.name = 'SandstoneCliff';
  cliffMesh.castShadow = true;
  cliffMesh.receiveShadow = true;

  // Solid side return skirts so extreme orbit angles never see open backfaces
  const cliffGroup = new THREE.Group();
  cliffGroup.name = 'SandstoneCliffGroup';
  cliffGroup.add(cliffMesh);

  const skirtMat = new THREE.MeshStandardMaterial({
    color: '#9A8469',
    roughness: 0.95,
    metalness: 0.0,
  });
  for (const sideX of [-145, 145]) {
    const skirt = new THREE.Mesh(new THREE.BoxGeometry(2, 74, 65), skirtMat);
    skirt.position.set(sideX + (sideX > 0 ? -1 : 1), 35, -83.5);
    skirt.receiveShadow = true;
    cliffGroup.add(skirt);
  }

  return cliffGroup;
}

/**
 * Distant misty mountain ridge backdrop on the right/rear (X: 110–260, Z: -160 to +40),
 * smoothly tapering to Y = 0 outside its ridge footprint so no cut edges show.
 */
function buildDistantMountainRidge() {
  const segX = 80;
  const segZ = 80;
  const cols = segX + 1;
  const rows = segZ + 1;
  const xMin = 92;
  const xMax = 290;
  const zMin = -185;
  const zMax = 82;

  const positions = new Float32Array(cols * rows * 3);
  const colors = new Float32Array(cols * rows * 3);
  const indices = [];

  const cLow = new THREE.Color('#4E6059');
  const cMid = new THREE.Color('#647675');
  const cPeak = new THREE.Color('#78888B');
  const tmpColor = new THREE.Color();

  for (let iz = 0; iz <= segZ; iz++) {
    const fz = iz / segZ;
    const z = lerp(zMin, zMax, fz);
    for (let ix = 0; ix <= segX; ix++) {
      const fx = ix / segX;
      const x = lerp(xMin, xMax, fx);

      // Envelope peak inside X: [110, 260], Z: [-160, +40]
      const envX = smoothstep(95, 142, x) * (1 - smoothstep(248, 288, x));
      const envZ = smoothstep(-182, -138, z) * (1 - smoothstep(22, 78, z));
      const envelope = envX * envZ;

      const ridgeNoise =
        0.55 +
        0.45 * Math.abs(fbm2D(x * 0.011 + 2.3, z * 0.009 - 1.1, 4)) +
        0.22 * fbm2D(x * 0.025, z * 0.022, 3);
      const y = envelope * clamp(86 + ridgeNoise * 42, 0, 128);

      const vi = iz * cols + ix;
      positions[vi * 3] = x;
      positions[vi * 3 + 1] = y - 1.5;
      positions[vi * 3 + 2] = z;

      const ht = clamp(y / 115, 0, 1);
      if (ht < 0.5) {
        tmpColor.copy(cLow).lerp(cMid, ht * 2);
      } else {
        tmpColor.copy(cMid).lerp(cPeak, (ht - 0.5) * 2);
      }
      colors[vi * 3] = tmpColor.r;
      colors[vi * 3 + 1] = tmpColor.g;
      colors[vi * 3 + 2] = tmpColor.b;
    }
  }

  // Upward-facing winding (+Y)
  for (let iz = 0; iz < segZ; iz++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iz * cols + ix;
      const b = a + 1;
      const c = (iz + 1) * cols + ix + 1;
      const d = (iz + 1) * cols + ix;
      indices.push(a, d, b, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.97,
    metalness: 0.0,
  });

  const ridge = new THREE.Mesh(geo, mat);
  ridge.name = 'DistantMountainRidge';
  ridge.castShadow = false;
  ridge.receiveShadow = false;
  return ridge;
}

/**
 * Generates an upward-facing terraced terrain strip sampled directly from getTerrainHeight(x, z).
 */
function buildGroundStrip(name, xMin, xMax, zMin, zMax, segX, segZ) {
  const cols = segX + 1;
  const rows = segZ + 1;
  const positions = new Float32Array(cols * rows * 3);
  const colors = new Float32Array(cols * rows * 3);
  const indices = [];

  const cEarth = new THREE.Color('#9B8B73');
  const cWarmEarth = new THREE.Color('#A89880');
  const cMoss = new THREE.Color('#6D7B58');
  const cBankStone = new THREE.Color('#8E8A82');
  const tmpColor = new THREE.Color();

  for (let iz = 0; iz <= segZ; iz++) {
    const z = lerp(zMin, zMax, iz / segZ);
    for (let ix = 0; ix <= segX; ix++) {
      const x = lerp(xMin, xMax, ix / segX);
      const y = getTerrainHeight(x, z);

      const vi = iz * cols + ix;
      positions[vi * 3] = x;
      positions[vi * 3 + 1] = y;
      positions[vi * 3 + 2] = z;

      const patch = clamp(0.5 + 0.5 * fbm2D(x * 0.042 + 4.1, z * 0.042 - 2.3, 3), 0, 1);
      tmpColor.copy(cEarth).lerp(cWarmEarth, patch * 0.65);

      // Subtle mossy/grassy courtyard tints outside roads and canal apron
      const grassPatch = smoothstep(0.52, 0.78, patch) * (isRoadOrPlaza(x, z) ? 0.0 : 1.0);
      const cliffSkirtMoss = smoothstep(-40, -51, z) * 0.35;
      tmpColor.lerp(cMoss, clamp(grassPatch * 0.58 + cliffSkirtMoss, 0, 0.65));

      // Stone-tinted canal promenade edge
      if (Math.abs(x) <= 115 && ((z >= 41.2 && z <= 44.1) || (z >= 61.9 && z <= 64.8))) {
        tmpColor.lerp(cBankStone, 0.85);
      }

      colors[vi * 3] = tmpColor.r;
      colors[vi * 3 + 1] = tmpColor.g;
      colors[vi * 3 + 2] = tmpColor.b;
    }
  }

  for (let iz = 0; iz < segZ; iz++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iz * cols + ix;
      const b = a + 1;
      const c = (iz + 1) * cols + ix + 1;
      const d = (iz + 1) * cols + ix;
      indices.push(a, d, b, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.94,
    metalness: 0.0,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  return mesh;
}

/**
 * Builds a terrain-conforming cobblestone road ribbon slightly offset above ground.
 */
function buildRoadRibbon(name, xMin, xMax, zMin, zMax, segX, segZ, texture, repeatX, repeatY) {
  const cols = segX + 1;
  const rows = segZ + 1;
  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const indices = [];

  for (let iz = 0; iz <= segZ; iz++) {
    const fz = iz / segZ;
    const z = lerp(zMin, zMax, fz);
    for (let ix = 0; ix <= segX; ix++) {
      const fx = ix / segX;
      const x = lerp(xMin, xMax, fx);
      const y = getTerrainHeight(x, z) + 0.04;
      const vi = iz * cols + ix;
      positions[vi * 3] = x;
      positions[vi * 3 + 1] = y;
      positions[vi * 3 + 2] = z;
      uvs[vi * 2] = fx * repeatX;
      uvs[vi * 2 + 1] = fz * repeatY;
    }
  }

  for (let iz = 0; iz < segZ; iz++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iz * cols + ix;
      const b = a + 1;
      const c = (iz + 1) * cols + ix + 1;
      const d = (iz + 1) * cols + ix;
      indices.push(a, d, b, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    map: texture,
    roughness: 0.88,
    metalness: 0.02,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.receiveShadow = true;
  return mesh;
}

function buildRoadsAndPlaza() {
  const group = new THREE.Group();
  group.name = 'RoadsAndPlaza';

  const baseCobble = makeCobbleTexture(256);

  const cloneCobble = () => {
    const tex = baseCobble.clone();
    tex.needsUpdate = true;
    return tex;
  };

  // Central Plaza (radius 18m at (0, 3.6, -24))
  const plazaTex = makePlazaRadialTexture(512);
  const plazaMat = new THREE.MeshStandardMaterial({
    map: plazaTex,
    roughness: 0.86,
    metalness: 0.02,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const plazaDisc = new THREE.Mesh(new THREE.CircleGeometry(18.0, 64), plazaMat);
  plazaDisc.rotation.x = -Math.PI / 2;
  plazaDisc.position.set(0, 3.65, -24);
  plazaDisc.receiveShadow = true;
  plazaDisc.name = 'CentralPlaza';
  group.add(plazaDisc);

  // Main cobblestone avenue north (-8 to 44) and south (62 to 95)
  const mainNorthTex = cloneCobble();
  mainNorthTex.repeat.set(1, 1);
  group.add(buildRoadRibbon('MainAvenueNorth', -4.5, 4.5, -8.0, 44.0, 4, 48, mainNorthTex, 2.5, 13.0));

  const mainSouthTex = cloneCobble();
  group.add(buildRoadRibbon('MainAvenueSouth', -4.5, 4.5, 62.0, 95.0, 4, 24, mainSouthTex, 2.5, 8.2));

  // Secondary side street 1: east-west cross street at Z = 13.0
  const crossTex = cloneCobble();
  group.add(buildRoadRibbon('CrossStreet', -96.0, 96.0, 10.0, 16.0, 64, 3, crossTex, 48.0, 1.6));

  // Secondary side street 2: west/east bridge connector streets
  const westConnTex = cloneCobble();
  group.add(buildRoadRibbon('WestConnectorNorth', -60.75, -55.25, -14.0, 44.0, 2, 36, westConnTex, 1.6, 14.5));
  const westConnSouthTex = cloneCobble();
  group.add(buildRoadRibbon('WestConnectorSouth', -60.75, -55.25, 62.0, 90.0, 2, 16, westConnSouthTex, 1.6, 7.0));

  const eastConnTex = cloneCobble();
  group.add(buildRoadRibbon('EastConnectorNorth', 59.25, 64.75, -14.0, 44.0, 2, 36, eastConnTex, 1.6, 14.5));
  const eastConnSouthTex = cloneCobble();
  group.add(buildRoadRibbon('EastConnectorSouth', 59.25, 64.75, 62.0, 90.0, 2, 16, eastConnSouthTex, 1.6, 7.0));

  // Canal-bank stone promenade strips
  const promNorthTex = cloneCobble();
  group.add(buildRoadRibbon('CanalPromenadeNorth', -115, 115, 41.4, 44.0, 40, 2, promNorthTex, 56.0, 0.8));
  const promSouthTex = cloneCobble();
  group.add(buildRoadRibbon('CanalPromenadeSouth', -115, 115, 62.0, 64.6, 40, 2, promSouthTex, 56.0, 0.8));

  return group;
}

/**
 * Builds vertical stone embankment walls, coping cap stones, timber mooring steps/docks,
 * canal bed floor, and the animated teal-green water plane at Y = 0.0m.
 */
function buildCanal() {
  const canalGroup = new THREE.Group();
  canalGroup.name = 'CanalGroup';

  const length = 260;
  const wallHeight = 3.4; // Y: -1.4m bed to +2.0m bank top
  const wallTex = makeStoneWallTexture(512, 256);

  const wallMat = new THREE.MeshStandardMaterial({
    map: wallTex,
    roughness: 0.9,
    metalness: 0.03,
  });

  // North embankment wall facing +Z (at Z = 44)
  const northWall = new THREE.Mesh(new THREE.BoxGeometry(length, wallHeight, 0.8), wallMat);
  northWall.position.set(0, 0.3, 43.6);
  northWall.receiveShadow = true;
  northWall.castShadow = true;
  canalGroup.add(northWall);

  // South embankment wall facing -Z (at Z = 62)
  const southWall = new THREE.Mesh(new THREE.BoxGeometry(length, wallHeight, 0.8), wallMat);
  southWall.position.set(0, 0.3, 62.4);
  southWall.receiveShadow = true;
  southWall.castShadow = true;
  canalGroup.add(southWall);

  // Continuous coping cap blocks along top lip (Y: 2.0m to 2.16m)
  const copingMat = new THREE.MeshStandardMaterial({
    color: '#9A968F',
    roughness: 0.85,
    metalness: 0.02,
  });
  for (const cz of [43.82, 62.18]) {
    const coping = new THREE.Mesh(new THREE.BoxGeometry(length, 0.16, 0.72), copingMat);
    coping.position.set(0, 2.08, cz);
    coping.receiveShadow = true;
    coping.castShadow = true;
    canalGroup.add(coping);
  }

  // Canal bed floor at Y = -1.4m
  const bedMat = new THREE.MeshStandardMaterial({
    color: '#1A2E2F',
    roughness: 0.96,
    metalness: 0.0,
  });
  const bed = new THREE.Mesh(new THREE.PlaneGeometry(length, 19.0), bedMat);
  bed.rotation.x = -Math.PI / 2;
  bed.position.set(0, STAGE_ANCHORS.canal.bedY, 53);
  canalGroup.add(bed);

  // Canal bank wooden/stone step landings & mooring docks at boatMoorings (+ extra north landing)
  const woodDockMat = new THREE.MeshStandardMaterial({ color: '#6E513A', roughness: 0.88 });
  const pilingMat = new THREE.MeshStandardMaterial({ color: '#3E2B1E', roughness: 0.92 });
  const landingSpecs = [
    ...STAGE_ANCHORS.boatMoorings.map((m) => ({ x: m.stepX, bank: m.bank })),
    { x: -12.0, bank: 'north' },
  ];

  landingSpecs.forEach(({ x, bank }) => {
    const dir = bank === 'north' ? 1 : -1;
    const edgeZ = bank === 'north' ? 44.0 : 62.0;

    // Low wooden mooring dock platform at Y = 0.36m
    const dock = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.18, 2.0), woodDockMat);
    dock.position.set(x, 0.36, edgeZ + dir * 1.15);
    dock.castShadow = true;
    dock.receiveShadow = true;
    canalGroup.add(dock);

    // Corner pilings dropping into canal bed
    for (const px of [-2.4, 2.4]) {
      for (const pz of [0.35, 1.95]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 2.4, 8), pilingMat);
        post.position.set(x + px, 0.12, edgeZ + dir * pz);
        post.castShadow = true;
        canalGroup.add(post);
      }
    }

    // Timber stair flight descending from embankment coping (Y=2.0) to dock (Y=0.45)
    const steps = 6;
    for (let s = 0; s < steps; s++) {
      const st = s / (steps - 1);
      const tread = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.14, 0.44), woodDockMat);
      tread.position.set(
        x - 1.35,
        lerp(1.9, 0.48, st),
        edgeZ + dir * lerp(0.18, 1.35, st)
      );
      tread.castShadow = true;
      tread.receiveShadow = true;
      canalGroup.add(tread);
    }
  });

  // Animated water surface plane at Y = 0.0m (#2A4D4E deep teal-green)
  const rippleMapA = makeWaterNormalTexture(256, 0.0);
  const rippleMapB = makeWaterNormalTexture(256, 2.4);

  const waterMat = new THREE.MeshStandardMaterial({
    color: '#2A4D4E',
    roughness: 0.2,
    metalness: 0.16,
    normalMap: rippleMapA,
    normalScale: new THREE.Vector2(0.28, 0.28),
    envMapIntensity: 1.0,
  });

  // Layer a subtle secondary specular sheen mesh offset +0.008m with counter-scrolling normal map
  const waterGeo = new THREE.PlaneGeometry(length, 18.0, 120, 16);
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.rotation.x = -Math.PI / 2;
  waterMesh.position.set(0, 0.0, 53.0);
  waterMesh.receiveShadow = true;
  waterMesh.name = 'CanalWater';
  canalGroup.add(waterMesh);

  const sheenMat = new THREE.MeshStandardMaterial({
    color: '#3F6E70',
    roughness: 0.14,
    metalness: 0.28,
    normalMap: rippleMapB,
    normalScale: new THREE.Vector2(0.22, 0.22),
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
  });
  const sheenMesh = new THREE.Mesh(waterGeo, sheenMat);
  sheenMesh.rotation.x = -Math.PI / 2;
  sheenMesh.position.set(0, 0.012, 53.0);
  sheenMesh.name = 'CanalWaterSheen';
  canalGroup.add(sheenMesh);

  return {
    canalGroup,
    rippleMapA,
    rippleMapB,
  };
}

// ---------------------------------------------------------------------------
// Main exported terrain assembly
// ---------------------------------------------------------------------------

/**
 * Builds and attaches all Stage 1 terrain, cliff, mountain backdrop, road, plaza,
 * and canal elements to the provided Three.js scene.
 *
 * @param {THREE.Scene} scene
 * @returns {{ terrainGroup: THREE.Group, updateTerrain: (elapsed: number) => void }}
 */
export function createTerrain(scene) {
  const terrainGroup = new THREE.Group();
  terrainGroup.name = 'TerrainRoot';

  const grainBump = makeGrainBumpTexture(256);

  terrainGroup.add(buildSandstoneCliff(grainBump));
  terrainGroup.add(buildDistantMountainRidge());

  // Terraced village ground split cleanly around the canal channel
  terrainGroup.add(buildGroundStrip('VillageGroundNorth', -130, 130, -53, 44, 180, 96));
  terrainGroup.add(buildGroundStrip('VillageGroundSouth', -130, 130, 62, 96, 180, 36));

  terrainGroup.add(buildRoadsAndPlaza());

  const { canalGroup, rippleMapA, rippleMapB } = buildCanal();
  terrainGroup.add(canalGroup);

  scene.add(terrainGroup);

  return {
    terrainGroup,
    updateTerrain(elapsedTime) {
      rippleMapA.offset.x = (elapsedTime * 0.022) % 1;
      rippleMapA.offset.y = (elapsedTime * 0.008) % 1;
      rippleMapB.offset.x = (-elapsedTime * 0.016) % 1;
      rippleMapB.offset.y = (elapsedTime * 0.013) % 1;
    },
  };
}
