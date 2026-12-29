import * as THREE from 'three';
import {
  GeometryBatcher,
  createPBRMaterial,
  ensureUV1,
} from './assets.js';

/**
 * World coordinate system: 1 unit = 1 meter.
 * 5 Hokage monument slots (1st through 5th Hokage) spaced evenly across X: [-60, +60].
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
  // 6m margin at each end of the 120m recess -> X = -46, -23, 0, +23, +46 for 5x16m slabs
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
  hokageTower: { x: 0, y: 4.0, z: -24, baseRadius: 11, baseDiameter: 22 },
  canal: { xMin: -130, xMax: 130, zMin: 44, zMax: 62, waterY: 0.0, bankY: 2.0, bedY: -1.4 },
  mainBridge: { x: 0, zStart: 43, zEnd: 63, width: 8, peakY: 4.6 },
  sideBridges: [
    { x: -58, zStart: 43.5, zEnd: 62.5, width: 5.2, peakY: 3.6 },
    { x: 62, zStart: 43.5, zEnd: 62.5, width: 5.2, peakY: 3.6 },
  ],
  boatMoorings: [
    { x: -11.5, y: 0.0, z: 58.6, rotY: 0.04, hasCanopy: true, bank: 'south', stepX: -11.5, stepZ: 62.0 },
    { x: 15.0, y: 0.0, z: 46.5, rotY: -0.05, hasCanopy: false, bank: 'north', stepX: 15.0, stepZ: 44.0 },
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

function ridgedFbm2D(x, y, octaves = 4) {
  let value = 0;
  let amplitude = 0.5;
  let frequency = 1.0;
  let norm = 0;
  let weight = 1.0;

  for (let i = 0; i < octaves; i++) {
    const n = 1.0 - Math.abs(noise2D(x * frequency, y * frequency));
    const ridge = n * n * weight;
    weight = clamp(ridge * 1.8, 0.15, 1.0);
    value += amplitude * ridge;
    norm += amplitude;
    frequency *= 2.08;
    amplitude *= 0.5;
  }
  return value / norm;
}

/**
 * Computes the canon jagged cliff crest elevation at a given X.
 * Monument zone (X: [-60, +60]) rises into uneven jagged sandstone rock spires and layered crags
 * (+6m to +14m above the Y=58m monument line -> Y: 64–78m), while outer flanks (|x| > 126)
 * taper organically downward into rugged woodland amphitheater slopes.
 */
function cliffCrestHeight(x) {
  const broad = fbm2D(x * 0.017 + 0.6, 1.7, 4) * 5.2;
  const jaggedSpire = ridgedFbm2D(x * 0.036 + 2.4, 3.1, 4) * 12.2;
  const sharpNotch = (ridgedFbm2D(x * 0.082 - 1.1, 7.4, 3) - 0.42) * 5.2;
  // Asymmetric taller shoulder peaks flanking the monument center (canon Konoha silhouette)
  const shoulderBoost =
    smoothstep(32, 78, Math.abs(x)) * (1.0 - smoothstep(105, 134, Math.abs(x))) * 4.8;
  const mainCrest = clamp(63.2 + broad + jaggedSpire + sharpNotch + shoulderBoost, 63.5, 82.0);

  // Smoothly taper outer cliff flanks beyond X = ±126 down into woodland amphitheater foothills
  const outerTaper = smoothstep(126, 192, Math.abs(x));
  const flankCrags = ridgedFbm2D(x * 0.03, 5.2, 3) * 8.5;
  const flankSlope = lerp(mainCrest, 11.5 + flankCrags, Math.pow(outerTaper, 1.65));
  return flankSlope;
}

/**
 * Shared parametric cliff wall surface evaluator.
 * Used both by buildSandstoneCliff() and exported via getCliffSurfaceZ(x, y)
 * so cliffside catwalks, diagonal struts, stairs, and pavilions embed solidly into rock.
 */
function evaluateCliffFrontFace(x, y, crest) {
  const f = clamp((y - 4.0) / Math.max(1.0, crest - 4.0), 0, 1);

  // Gentle inward batter toward top crest
  const baseZ = lerp(-51.6, -61.5, Math.pow(f, 0.92));

  // Canon amphitheater bowl: outer flanks (|x| > 120) curve gently FORWARD (+Z) wrapping
  // around the outer village outskirts while staying clear of buildings (|x| <= 118) & canal
  const flankCurve = smoothstep(120, 192, Math.abs(x));
  const amphitheaterZ = flankCurve * flankCurve * 34.0;

  // Domain-warped strata (breaks up repetitive horizontal striping into natural fractured bedding)
  const warpX = fbm2D(x * 0.024 + 3.1, y * 0.022, 3);
  const yWarped = y + warpX * 6.4;
  const bedding =
    Math.sin(yWarped * 0.34 + noise2D(x * 0.045, y * 0.03) * 1.4) * 0.95 +
    Math.sin(yWarped * 0.88 + warpX * 2.2) * 0.42;

  // Irregular fractured rock overhangs (patchy jutting sandstone ledges rather than uniform bars)
  const overhangPatch = smoothstep(0.08, 0.62, fbm2D(x * 0.038 - 1.4, y * 0.045 + 0.7, 3));
  const overhangShelf = Math.max(0, Math.sin(yWarped * 0.46)) * overhangPatch * 2.35;

  // Deep vertical fissure crevices & columnar jointing
  const fissureRaw = Math.abs(fbm2D(x * 0.068 + 0.5, y * 0.012, 4));
  const fissureCut = -Math.pow(clamp(1.0 - fissureRaw * 2.4, 0, 1), 1.6) * 4.4;
  const verticalGullies = fbm2D(x * 0.042, y * 0.014, 4) * 3.6;
  const cragDetail = fbm2D(x * 0.14, y * 0.085, 3) * 1.55;

  const erosionZ = verticalGullies + fissureCut + cragDetail;
  let faceZ = baseZ + amphitheaterZ + bedding + overhangShelf + erosionZ;

  // Anchor cliff foot cleanly into ground level at Y=4.5m
  const footEase = smoothstep(0.0, 0.1, f);
  faceZ = lerp(-51.6 + amphitheaterZ, faceZ, footEase);

  // Clean carved recessed monument strip along X: [-60, +60], Y: 36–58m, Z ≈ -56m
  // Back wall sits at Z = -58.0m so 4m-deep slabs centered at Z = -56.0m mount flush.
  const recessMask = smoothBox(x, -61.5, 61.5, 3.2) * smoothBox(y, 35.2, 58.8, 2.5);
  const subtleFlatGrain = fbm2D(x * 0.09, y * 0.09, 2) * 0.16;
  const recessWallZ = -58.0 + subtleFlatGrain;
  faceZ = lerp(faceZ, recessWallZ, recessMask);

  // Subtle architectural rock ledge below Y=35.5m and jagged brow crags above Y=59m
  const lowerLedge = smoothBox(x, -63, 63, 4.0) * smoothBox(y, 32.0, 35.2, 1.4);
  const upperBrow = smoothBox(x, -64, 64, 4.5) * smoothBox(y, 58.8, 63.0, 1.6);
  faceZ += (lowerLedge * 1.25 + upperBrow * 1.85) * (1 - recessMask);

  const ridgeFactor = clamp((overhangShelf + bedding + verticalGullies * 0.55) / 3.8, 0, 1) * (1 - recessMask * 0.85);
  const creviceFactor = clamp((-erosionZ - 0.5) / 4.8, 0, 1) * (1 - recessMask * 0.9);
  const deepFissureFactor = clamp((-fissureCut) / 3.6, 0, 1) * (1 - recessMask * 0.92);

  return {
    z: faceZ,
    recessMask,
    ridgeFactor,
    creviceFactor,
    deepFissureFactor,
  };
}

/**
 * Returns the front cliff rock face Z coordinate at any (x, y) on the cliff face.
 * Used by cliffStructures.js to firmly embed catwalks, diagonal struts, and pavilions into rock.
 */
export function getCliffSurfaceZ(x, y) {
  const crest = cliffCrestHeight(x);
  return evaluateCliffFrontFace(x, y, crest).z;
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

// ---------------------------------------------------------------------------
// Geometry builders
// ---------------------------------------------------------------------------

/**
 * High-resolution parametric sandstone cliff (X: [-192, +192]) with jagged sandstone
 * rock spires (+6m to +14m above the monument line), untouched flat-ish 5-slot monument recess,
 * and canon amphitheater outer flanks tapering smoothly into woodland slopes.
 */
function buildSandstoneCliff() {
  const segX = 300;
  const segV = 128;
  const cols = segX + 1;
  const rows = segV + 1;
  const vertCount = cols * rows;

  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const colors = new Float32Array(vertCount * 3);
  const indices = [];

  // Calibrated sandstone vertex palette + rich muted woodland moss-green for cliff shoulders & flanks
  const cLit = new THREE.Color('#C8B08E');
  const cRidge = new THREE.Color('#D8C3A5');
  const cCrevice = new THREE.Color('#7F6D5A');
  const cDeep = new THREE.Color('#655547');
  const cRecess = new THREE.Color('#B59F81');
  const cWoodlandLight = new THREE.Color('#4A663E');
  const cWoodlandDeep = new THREE.Color('#395232');
  const tmpColor = new THREE.Color();

  for (let iv = 0; iv <= segV; iv++) {
    const v = iv / segV;
    for (let ix = 0; ix <= segX; ix++) {
      const u = ix / segX;
      const x = lerp(-192, 192, u);
      const crest = cliffCrestHeight(x);
      const flankCurve = smoothstep(120, 192, Math.abs(x));
      const amphitheaterZ = flankCurve * flankCurve * 34.0;
      const flankWoodland = smoothstep(112, 178, Math.abs(x));

      let y;
      let z;
      let ridgeFactor = 0;
      let creviceFactor = 0;
      let deepFissureFactor = 0;
      let recessMask = 0;
      let plateauMask = 0;
      let backSlopeMask = 0;

      if (v <= 0.66) {
        const f = v / 0.66;
        y = lerp(4.0, crest, f);
        const evalFace = evaluateCliffFrontFace(x, y, crest);
        z = evalFace.z;
        recessMask = evalFace.recessMask;
        ridgeFactor = evalFace.ridgeFactor;
        creviceFactor = evalFace.creviceFactor;
        deepFissureFactor = evalFace.deepFissureFactor;
      } else {
        // Jagged layered sandstone rock spires & crags rising +6m to +14m behind the cliff rim
        const p = (v - 0.66) / 0.34;
        plateauMask = smoothstep(0.0, 0.22, p);
        backSlopeMask = smoothstep(0.36, 0.94, p);
        const startZ = -61.5 + amphitheaterZ;
        z = lerp(startZ, -182.0, p);

        // Angular ridged crag spires crowning the cliff top (breaks up any flat tabletop shelf)
        const spireEnv = Math.sin(clamp(p / 0.42, 0, 1) * Math.PI);
        const spireRidges =
          ridgedFbm2D(x * 0.032 + 1.8, z * 0.03 - 0.7, 4) * 14.0 +
          ridgedFbm2D(x * 0.075 - 0.5, z * 0.065 + 1.2, 3) * 5.2;
        const layeredSpires = spireEnv * (2.5 + spireRidges) * (1.0 - flankCurve * 0.55);

        // Stepped back-slope descending behind the crags into the forested valley
        const backDrop = Math.pow(smoothstep(0.3, 1.0, p), 1.32) * lerp(38.0, 10.0, flankCurve);
        const cragUndulation = fbm2D(x * 0.022, z * 0.024, 3) * 6.5 * smoothstep(0.05, 0.35, p);

        y = Math.max(3.5, crest + layeredSpires + cragUndulation - backDrop);
        creviceFactor = clamp((-cragUndulation) / 5.5, 0, 0.45);
        ridgeFactor = clamp(layeredSpires / 14.0, 0, 0.85);
      }

      const vi = iv * cols + ix;
      positions[vi * 3] = x;
      positions[vi * 3 + 1] = y;
      positions[vi * 3 + 2] = z;

      uvs[vi * 2] = u * 11.0;
      uvs[vi * 2 + 1] = v * 5.2;

      const rockMottle = clamp(0.5 + 0.5 * fbm2D(x * 0.045 + 1.2, y * 0.055 - 0.8, 3), 0, 1);
      tmpColor.copy(cLit).lerp(cRidge, clamp(ridgeFactor * 0.82 + rockMottle * 0.24, 0, 1));
      tmpColor.lerp(cCrevice, creviceFactor * 0.52);
      tmpColor.lerp(cDeep, deepFissureFactor * 0.45);
      tmpColor.lerp(cRecess, recessMask * 0.78);

      // Rich woodland moss-green climbing up the outer amphitheater flanks & rear slopes
      const mossPatch = clamp(0.45 + 0.55 * fbm2D(x * 0.036 - 2.1, z * 0.036 + 1.4, 3), 0, 1);
      const shoulderMoss = clamp(plateauMask * 0.55 * (1.0 - ridgeFactor * 0.5) + flankWoodland * 0.72, 0, 0.84);
      tmpColor.lerp(cWoodlandLight, shoulderMoss * (0.65 + mossPatch * 0.35));
      tmpColor.lerp(cWoodlandDeep, clamp(backSlopeMask * 0.78 + flankWoodland * mossPatch * 0.45, 0, 0.86));

      colors[vi * 3] = tmpColor.r;
      colors[vi * 3 + 1] = tmpColor.g;
      colors[vi * 3 + 2] = tmpColor.b;
    }
  }

  // CCW winding so cliff front normal points +Z and plateau/crags normal points +Y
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
  ensureUV1(geo);

  const mat = createPBRMaterial('rock_06', {
    vertexColors: true,
    roughness: 0.92,
    metalness: 0.02,
    repeat: [1, 1], // UVs already scaled 11x5.2 above
    normalScale: 0.56,
  });

  const cliffMesh = new THREE.Mesh(geo, mat);
  cliffMesh.name = 'SandstoneCliff';
  cliffMesh.castShadow = true;
  cliffMesh.receiveShadow = true;
  return cliffMesh;
}

/**
 * Builds 3 layered distant jagged mountain ridge silhouettes pushed far back into the
 * eastern, rear, and western horizons using multi-octave ridged fBM noise.
 * Eliminates the looming smooth pale mound behind the bridge in Canal Boat, while
 * exposing mountainMat so Afternoon (#506964), Sunset (#4F4054), and Night (#182236)
 * atmospheric mountain tints cross-fade seamlessly with FogExp2.
 */
function buildDistantMountainRidge() {
  const segX = 160;
  const segZ = 112;
  const cols = segX + 1;
  const rows = segZ + 1;
  const xMin = -490;
  const xMax = 530;
  const zMin = -420;
  const zMax = 240;

  const positions = new Float32Array(cols * rows * 3);
  const colors = new Float32Array(cols * rows * 3);
  const indices = [];

  // Neutral grayscale elevation shading multiplied dynamically by mountainMat.color per lighting preset
  const cBase = new THREE.Color('#8E9696');
  const cMid = new THREE.Color('#C4CCCC');
  const cCrest = new THREE.Color('#EFF4F4');
  const tmpColor = new THREE.Color();

  for (let iz = 0; iz <= segZ; iz++) {
    const z = lerp(zMin, zMax, iz / segZ);
    for (let ix = 0; ix <= segX; ix++) {
      const x = lerp(xMin, xMax, ix / segX);

      // Keep the village bowl and canal approach (X < 215 along canal Z) completely open!
      const canalVistaClear =
        smoothstep(185, 255, x) + (1.0 - smoothstep(10, 42, z)) * 0.0;

      // Layer 1 (Mid-distant jagged range): rear-right & far east past canal end
      const eastMidX = smoothstep(235, 310, x) * (1.0 - smoothstep(370, 445, x));
      const eastMidZ = smoothstep(-290, -180, z) * (1.0 - smoothstep(115, 215, z));
      const eastMidEnv = eastMidX * eastMidZ;

      // Layer 2 (Far towering jagged horizon skyline): far east & rear-right behind Layer 1
      const eastFarX = smoothstep(345, 430, x) * (1.0 - smoothstep(480, 528, x));
      const eastFarZ = smoothstep(-395, -240, z) * (1.0 - smoothstep(140, 235, z));
      const eastFarEnv = eastFarX * eastFarZ;

      // Layer 3 (Rear distant mountain ranges behind the Hokage cliff spires: 2 staggered chains)
      const rearMidX = smoothstep(-420, -250, x) * (1.0 - smoothstep(260, 430, x));
      const rearMidZ = smoothstep(-295, -230, z) * (1.0 - smoothstep(-195, -150, z));
      const rearMidEnv = rearMidX * rearMidZ;

      const rearFarX = smoothstep(-480, -320, x) * (1.0 - smoothstep(330, 500, x));
      const rearFarZ = smoothstep(-418, -345, z) * (1.0 - smoothstep(-285, -235, z));
      const rearFarEnv = rearFarX * rearFarZ;

      // Distant western mountain backdrop balancing the left horizon
      const westFarX = smoothstep(-485, -380, x) * (1.0 - smoothstep(-275, -210, x));
      const westFarZ = smoothstep(-340, -190, z) * (1.0 - smoothstep(90, 195, z));
      const westFarEnv = westFarX * westFarZ;

      // Multi-octave sharp ridged noise for angular anime mountain peaks
      const rMid =
        0.22 +
        0.78 * ridgedFbm2D(x * 0.0095 + 1.4, z * 0.0095 - 2.1, 4) +
        0.24 * ridgedFbm2D(x * 0.024 - 0.8, z * 0.022 + 1.6, 3);
      const rFar =
        0.28 +
        0.84 * ridgedFbm2D(x * 0.0072 - 3.2, z * 0.0075 + 0.9, 4) +
        0.26 * ridgedFbm2D(x * 0.019 + 2.4, z * 0.018 - 1.3, 3);

      const hEastMid = eastMidEnv * (48.0 + rMid * 52.0);
      const hEastFar = eastFarEnv * (72.0 + rFar * 74.0);
      const hRearMid = rearMidEnv * (58.0 + rMid * 54.0);
      const hRearFar = rearFarEnv * (88.0 + rFar * 86.0);
      const hWestFar = westFarEnv * (56.0 + rFar * 58.0);

      let y = Math.max(hEastMid, hEastFar, hRearMid, hRearFar, hWestFar);
      // Extra safety feather so nothing ever encroaches near the canal vista
      if (x > 90 && x < 255 && z > -20 && z < 120) {
        y *= canalVistaClear;
      }

      const vi = iz * cols + ix;
      positions[vi * 3] = x;
      positions[vi * 3 + 1] = y - 2.4;
      positions[vi * 3 + 2] = z;

      const ht = clamp(y / 145.0, 0, 1);
      // Differentiate nearer vs farther ridge silhouette contrast cleanly
      const farFade = clamp(Math.max(eastFarEnv, rearFarEnv) * 0.28, 0, 0.28);
      if (ht < 0.45) {
        tmpColor.copy(cBase).lerp(cMid, ht / 0.45);
      } else {
        tmpColor.copy(cMid).lerp(cCrest, (ht - 0.45) / 0.55);
      }
      tmpColor.lerp(cCrest, farFade);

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
    color: '#506964', // Synced dynamically per preset: #506964 Afternoon / #4F4054 Sunset / #182236 Night
    vertexColors: true,
    roughness: 0.98,
    metalness: 0.0,
  });
  mat.name = 'DistantHorizonRidgesMat';

  const ridge = new THREE.Mesh(geo, mat);
  ridge.name = 'DistantMountainRidge';
  ridge.castShadow = false;
  ridge.receiveShadow = false;
  return { ridge, mountainMat: mat };
}

/**
 * Evaluates the outer canal centerline Z and half-width beyond the straight village
 * stone embankments (|x| <= 148 stays strictly straight at Z=53, halfWidth=9.0m).
 * Beyond |x| > 148, the channel curves gently northward toward the valley foothills
 * and narrows from 18m down to ~6.8m so the canal flows naturally out of sight
 * behind rocks, reeds, and misty woodland instead of ending as a squared dead-end.
 *
 * @param {number} x
 * @returns {{ centerZ: number, halfWidth: number, bendT: number }}
 */
export function getOuterCanalProfile(x) {
  const absX = Math.abs(x);
  if (absX <= 148.0) {
    return { centerZ: 53.0, halfWidth: 9.0, bendT: 0.0 };
  }
  const bendT = clamp((absX - 148.0) / 108.0, 0.0, 1.0);
  const curveZ = -Math.pow(bendT, 1.48) * 24.0;
  const halfWidth = lerp(9.0, 3.4, smoothstep(0.0, 1.0, bendT));
  return { centerZ: 53.0 + curveZ, halfWidth, bendT };
}

/**
 * Outer low-detail terrain skirt & rolling woodland foothill bowl extending beyond the
 * village ([-360, +360], Z: [-290, +310]) shifted to rich muted woodland moss-green
 * (#4A663E–#395232) to prepare seamless forest-floor ground cover for Stage 5.
 */
function buildOuterHorizonTerrain() {
  const segX = 128;
  const segZ = 128;
  const cols = segX + 1;
  const rows = segZ + 1;
  const xMin = -360;
  const xMax = 360;
  const zMin = -290;
  const zMax = 310;

  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const colors = new Float32Array(cols * rows * 3);
  const indices = [];

  const cEarthTransition = new THREE.Color('#7B785A');
  const cWoodlandLight = new THREE.Color('#4A663E');
  const cWoodlandDeep = new THREE.Color('#395232');
  const cForestMist = new THREE.Color('#3F5944');
  const tmpColor = new THREE.Color();

  for (let iz = 0; iz <= segZ; iz++) {
    const fz = iz / segZ;
    const z = lerp(zMin, zMax, fz);
    for (let ix = 0; ix <= segX; ix++) {
      const fx = ix / segX;
      const x = lerp(xMin, xMax, fx);

      // Distance outside the inner high-detail village strips (X: [-142, 142], Z: [-53, 96])
      const dx = Math.max(0, Math.abs(x) - 139.0);
      const dz = z < -52.0 ? -52.0 - z : z > 93.0 ? z - 93.0 : 0.0;
      const outDist = Math.hypot(dx, dz);

      // Match exact perimeter elevation of the inner village ground so ZERO gap or trench ever appears
      const cx = clamp(x, -141.5, 141.5);
      let cz = clamp(z, -52.5, 95.5);
      if (cz >= 43.9 && cz <= 62.1) {
        cz = z < 53.0 ? 43.8 : 62.2;
      }
      const perimeterY = getTerrainHeight(cx, cz);

      // Inside the inner village rectangle, tuck slightly underneath (zero z-fighting);
      // right across the perimeter (outDist 0 -> 4m), rise flush to perimeterY with zero trench!
      const flushOffset = lerp(-0.22, 0.0, smoothstep(0.0, 4.0, outDist));
      const hillRise = smoothstep(10.0, 165.0, outDist);

      // Natural curving & narrowing earthen channel continuing east/west behind valley foothills
      const canalProf = getOuterCanalProfile(x);
      const inCanalBand = smoothBox(
        z,
        canalProf.centerZ - canalProf.halfWidth + 0.55,
        canalProf.centerZ + canalProf.halfWidth - 0.55,
        2.3
      );
      const canalOuterFade = 1.0 - smoothstep(232.0, 272.0, Math.abs(x));
      const canalMask = inCanalBand * canalOuterFade;

      // Soft rolling outer woodland hills rising gently into the horizon forest
      const roll =
        (0.45 + 0.55 * fbm2D(x * 0.0095 + 5.2, z * 0.0095 - 3.4, 3)) * 22.0 +
        fbm2D(x * 0.026, z * 0.026, 2) * 3.8;

      let y = perimeterY + flushOffset + hillRise * roll * (1.0 - canalMask);
      if (canalMask > 0.001) {
        const troughY = Math.abs(x) <= 142.0 ? -2.2 : lerp(-1.65, -0.95, canalProf.bendT);
        y = lerp(y, troughY, canalMask);
      }

      const vi = iz * cols + ix;
      positions[vi * 3] = x;
      positions[vi * 3 + 1] = y;
      positions[vi * 3 + 2] = z;
      uvs[vi * 2] = fx * 54;
      uvs[vi * 2 + 1] = fz * 54;

      const patch = clamp(0.5 + 0.5 * fbm2D(x * 0.036 + 4.1, z * 0.036 - 2.3, 3), 0, 1);
      tmpColor.copy(cEarthTransition).lerp(cWoodlandLight, clamp(smoothstep(0.0, 14.0, outDist) * 0.85 + patch * 0.35, 0, 1));
      tmpColor.lerp(cWoodlandDeep, clamp(smoothstep(18.0, 95.0, outDist) * (0.55 + patch * 0.45), 0, 0.9));
      tmpColor.lerp(cForestMist, smoothstep(120.0, 210.0, outDist) * 0.45);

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
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  ensureUV1(geo);

  const mat = createPBRMaterial('ground_soil', {
    vertexColors: true,
    roughness: 0.95,
    metalness: 0.0,
    repeat: [1, 1], // UVs already scaled 54x54
    normalScale: 0.66,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'OuterHorizonTerrain';
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Generates an upward-facing terraced terrain strip sampled directly from getTerrainHeight(x, z),
 * blending warm central village earth into rich woodland moss-green (#4A663E–#395232) around
 * the outskirts/cliff base, with subtle dirt/moss darkening along cobblestone road edges.
 */
function buildGroundStrip(name, xMin, xMax, zMin, zMax, segX, segZ, uvRepeatX = 36, uvRepeatZ = 24) {
  const cols = segX + 1;
  const rows = segZ + 1;
  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const colors = new Float32Array(cols * rows * 3);
  const indices = [];

  const cEarth = new THREE.Color('#95856D');
  const cWarmEarth = new THREE.Color('#A2927A');
  const cWoodlandLight = new THREE.Color('#4A663E');
  const cWoodlandDeep = new THREE.Color('#395232');
  const cRoadEdgeDirt = new THREE.Color('#574D3C');
  const cBankStone = new THREE.Color('#8E8A82');
  const tmpColor = new THREE.Color();

  for (let iz = 0; iz <= segZ; iz++) {
    const fz = iz / segZ;
    const z = lerp(zMin, zMax, fz);
    for (let ix = 0; ix <= segX; ix++) {
      const fx = ix / segX;
      const x = lerp(xMin, xMax, fx);
      const y = getTerrainHeight(x, z);

      const vi = iz * cols + ix;
      positions[vi * 3] = x;
      positions[vi * 3 + 1] = y;
      positions[vi * 3 + 2] = z;
      uvs[vi * 2] = fx * uvRepeatX;
      uvs[vi * 2 + 1] = fz * uvRepeatZ;

      const patch = clamp(0.5 + 0.5 * fbm2D(x * 0.045 + 4.1, z * 0.045 - 2.3, 3), 0, 1);
      const finePatch = clamp(0.5 + 0.5 * fbm2D(x * 0.14 - 1.7, z * 0.14 + 3.2, 2), 0, 1);
      tmpColor.copy(cEarth).lerp(cWarmEarth, patch * 0.55);

      const onRoad = isRoadOrPlaza(x, z);
      const grassPatch = smoothstep(0.46, 0.74, patch) * (onRoad ? 0.0 : 1.0);
      const cliffSkirtMoss = smoothstep(-38, -51, z) * 0.72;
      const outerMeadowX = smoothstep(92, 138, Math.abs(x)) * 0.85;
      const southBankMeadow = smoothstep(66, 86, z) * (1.0 - smoothstep(4.5, 9.5, Math.abs(x)) * 0.0) * 0.55;
      const woodlandFactor = clamp(grassPatch * 0.62 + cliffSkirtMoss + outerMeadowX + (onRoad ? 0 : southBankMeadow), 0, 0.92);

      tmpColor.lerp(cWoodlandLight, woodlandFactor);
      tmpColor.lerp(cWoodlandDeep, clamp((outerMeadowX * 0.7 + cliffSkirtMoss * 0.65) * finePatch, 0, 0.72));

      // Organic dirt/moss edge darkening along cobblestone avenue borders (stopping cleanly at south bridgehead apron)
      const aveEdgeDist = Math.abs(Math.abs(x) - 4.55);
      const onAveZ = (z >= -8.0 && z <= 43.5) || (z >= 62.5 && z <= 71.8);
      if (onAveZ && !onRoad && aveEdgeDist < 2.6) {
        const edgeJitter = (finePatch - 0.5) * 0.85;
        const borderMask = (1.0 - smoothstep(0.0, 2.2, Math.max(0, aveEdgeDist + edgeJitter))) * 0.56;
        tmpColor.lerp(cRoadEdgeDirt, borderMask);
      }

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
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  ensureUV1(geo);

  const mat = createPBRMaterial('ground_soil', {
    vertexColors: true,
    roughness: 0.94,
    metalness: 0.0,
    repeat: [1, 1], // UVs already scaled by uvRepeatX x uvRepeatZ above
    normalScale: 0.74,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  return mesh;
}

/**
 * Builds a terrain-conforming cobblestone road ribbon BufferGeometry (merged by caller into 1 draw call).
 */
function buildRoadRibbonGeometry(xMin, xMax, zMin, zMax, segX, segZ, repeatX, repeatY) {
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
  return geo;
}

/**
 * Generates an organic edge- and tail-feathered alpha map for winding packed-dirt
 * woodland footpaths so edges blend softly into grass/earth and far ends vanish
 * naturally into flanking trees and shrubs (zero harsh rectangle cut-offs).
 */
function makeFootpathAlphaMap(width = 128, height = 256) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(width, height);
  const d = img.data;

  for (let iy = 0; iy < height; iy++) {
    const v = iy / (height - 1); // 0 = bridgehead cobblestone overlap, 1 = wooded trail fade-out
    // Gentle feather-in over first 10% (blending smoothly over cobblestone apron end)
    // and gradual organic fade-out from 58% -> 100% into woodland grass
    const startFade = smoothstep(0.0, 0.11, v);
    const endFade = 1.0 - smoothstep(0.56, 1.0, v);

    for (let ix = 0; ix < width; ix++) {
      const u = ix / (width - 1);
      const edgeDist = Math.abs(u - 0.5) * 2.0; // 0 at center, 1 at side edge
      const wobble = (fbm2D(u * 6.5 + 1.3, v * 14.0 - 2.1, 3) - 0.5) * 0.24;
      const sideFade = 1.0 - smoothstep(0.56 + wobble, 0.96 + wobble * 0.35, edgeDist);
      const grain = 0.88 + 0.12 * noise2D(u * 18.0, v * 28.0);
      const a = clamp(startFade * endFade * sideFade * grain, 0, 1);

      const idx = (iy * width + ix) * 4;
      const val = Math.round(a * 255);
      d[idx] = val;
      d[idx + 1] = val;
      d[idx + 2] = val;
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds a gently winding, tapering terrain-hugging packed-dirt woodland footpath
 * BufferGeometry with [0..1] UVs for the organic feathered alphaMap.
 */
function buildWindingFootpathGeometry(opts) {
  const {
    startX,
    startZ,
    endZ,
    startHalfW,
    endHalfW,
    curveAmp,
    curveFreq,
    curveDrift,
    segX = 6,
    segZ = 34,
  } = opts;

  const cols = segX + 1;
  const rows = segZ + 1;
  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const indices = [];

  for (let iz = 0; iz <= segZ; iz++) {
    const v = iz / segZ;
    const z = lerp(startZ, endZ, v);
    // Start aligned cleanly with the bridgehead apron, then meander organically into the woods
    const meanderEnv = smoothstep(0.08, 0.42, v);
    const centerX = startX + (Math.sin(v * Math.PI * curveFreq) * curveAmp + v * v * curveDrift) * meanderEnv;
    const halfW = lerp(startHalfW, endHalfW, smoothstep(0.0, 0.95, v));

    for (let ix = 0; ix <= segX; ix++) {
      const u = ix / segX;
      const x = centerX + (u - 0.5) * 2.0 * halfW;
      const y = getTerrainHeight(x, z) + 0.055;
      const vi = iz * cols + ix;
      positions[vi * 3] = x;
      positions[vi * 3 + 1] = y;
      positions[vi * 3 + 2] = z;
      uvs[vi * 2] = u;
      uvs[vi * 2 + 1] = v;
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
  return geo;
}

function buildRoadsAndPlaza() {
  const group = new THREE.Group();
  group.name = 'RoadsAndPlaza';

  // Central Plaza (radius 18m at (0, 3.6, -24)) keeping concentric radial paving + procedural cobblestone normals
  const plazaTex = makePlazaRadialTexture(512);
  const plazaMat = createPBRMaterial('cobblestone_01', {
    map: plazaTex,
    roughness: 0.86,
    metalness: 0.02,
    repeat: [6, 6],
    normalScale: 0.55,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const plazaGeo = new THREE.CircleGeometry(18.0, 64);
  ensureUV1(plazaGeo);
  const plazaDisc = new THREE.Mesh(plazaGeo, plazaMat);
  plazaDisc.rotation.x = -Math.PI / 2;
  plazaDisc.position.set(0, 3.65, -24);
  plazaDisc.receiveShadow = true;
  plazaDisc.name = 'CentralPlaza';
  group.add(plazaDisc);

  // Merge all 9 cobblestone road ribbons into 1 single draw call backed by Stage 4A/5B `cobblestone_01` PBR maps.
  // Stage 5C: Keep south-bank paved aprons tidy (~8-10m past each bridgehead) so no abrupt pale rectangles cut into grass.
  const roadMat = createPBRMaterial('cobblestone_01', {
    color: '#A9A093',
    roughness: 0.88,
    metalness: 0.02,
    repeat: [1, 1], // Baked ribbon UVs handle world-scale tiling directly (~2x finer Walk Mode stones)
    normalScale: 0.72,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  roadMat.name = 'CobblestoneRoads';

  const batcher = new GeometryBatcher();
  const ribbons = [
    [-4.5, 4.5, -8.0, 44.0, 4, 48, 5.0, 26.0],        // MainAvenueNorth (~2x denser stones)
    [-4.5, 4.5, 62.0, 71.8, 4, 8, 5.0, 4.9],          // MainAvenueSouth (~9.8m bridgehead apron)
    [-96.0, 96.0, 10.0, 16.0, 64, 3, 96.0, 3.2],      // CrossStreet
    [-60.75, -55.25, -14.0, 44.0, 2, 36, 3.2, 29.0],  // WestConnectorNorth
    [-60.75, -55.25, 62.0, 70.2, 2, 6, 3.2, 4.1],     // WestConnectorSouth (~8.2m bridgehead apron)
    [59.25, 64.75, -14.0, 44.0, 2, 36, 3.2, 29.0],    // EastConnectorNorth
    [59.25, 64.75, 62.0, 70.2, 2, 6, 3.2, 4.1],       // EastConnectorSouth (~8.2m bridgehead apron)
    [-115, 115, 41.4, 44.0, 40, 2, 112.0, 1.6],       // CanalPromenadeNorth
    [-115, 115, 62.0, 64.6, 40, 2, 112.0, 1.6],       // CanalPromenadeSouth
  ];

  for (const [xMin, xMax, zMin, zMax, segX, segZ, repX, repY] of ribbons) {
    const rGeo = buildRoadRibbonGeometry(xMin, xMax, zMin, zMax, segX, segZ, repX, repY);
    batcher.add(rGeo, roadMat, { castShadow: false, receiveShadow: true, name: 'CobblestoneRoads' });
    rGeo.dispose();
  }

  group.add(batcher.buildGroup('MergedRoads'));

  // Stage 5C: 3 winding packed-dirt woodland footpaths (1 merged draw call) tapering smoothly
  // from each south bridgehead apron into flanking woodland trees and shrubs.
  const footpathAlpha = makeFootpathAlphaMap(128, 256);
  const footpathMat = createPBRMaterial('ground_soil', {
    color: '#887A62',
    alphaMap: footpathAlpha,
    transparent: true,
    opacity: 0.94,
    depthWrite: false,
    roughness: 0.95,
    metalness: 0.0,
    repeat: [2, 8],
    normalScale: 0.62,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  footpathMat.name = 'WoodlandFootpathsMat';

  const footpathBatcher = new GeometryBatcher();
  const footpathSpecs = [
    // Main avenue continuation: meanders gently southward & narrows into the central approach corridor
    { startX: 0.0, startZ: 69.6, endZ: 104.0, startHalfW: 4.5, endHalfW: 1.5, curveAmp: 2.2, curveFreq: 1.35, curveDrift: -1.6 },
    // West side-bridge continuation: curves organically southwest into the dense western forest
    { startX: -58.0, startZ: 68.2, endZ: 96.5, startHalfW: 2.75, endHalfW: 0.95, curveAmp: -3.2, curveFreq: 1.15, curveDrift: -6.2 },
    // East side-bridge continuation: curves organically southeast into the dense eastern forest
    { startX: 62.0, startZ: 68.2, endZ: 96.5, startHalfW: 2.75, endHalfW: 0.95, curveAmp: 3.1, curveFreq: 1.2, curveDrift: 6.0 },
  ];

  for (const spec of footpathSpecs) {
    const fGeo = buildWindingFootpathGeometry(spec);
    footpathBatcher.add(fGeo, footpathMat, { castShadow: false, receiveShadow: true, name: 'WoodlandFootpaths' });
    fGeo.dispose();
  }
  group.add(footpathBatcher.buildGroup('MergedWoodlandFootpaths'));

  return group;
}

/**
 * Builds vertical stone embankment walls, coping cap stones, and deep canal bed floor.
 * (Animated dual-layer water & shoreline foam live in src/water.js; docks & bridges in src/bridge.js.)
 */
function buildCanalStructure() {
  const canalGroup = new THREE.Group();
  canalGroup.name = 'CanalEmbankmentGroup';

  const length = 280;
  const wallHeight = 3.4; // Y: -1.4m bed to +2.0m bank top
  const wallTex = makeStoneWallTexture(512, 256);

  const wallMat = createPBRMaterial('cobblestone_01', {
    map: wallTex,
    roughness: 0.9,
    metalness: 0.03,
    repeat: [16, 1],
    normalScale: 0.85,
  });
  wallMat.name = 'CanalWalls';

  const copingMat = createPBRMaterial('cobblestone_01', {
    color: '#9A968F',
    roughness: 0.85,
    metalness: 0.02,
    repeat: [42, 1],
    normalScale: 0.6,
  });
  copingMat.name = 'CanalCoping';

  const batcher = new GeometryBatcher();
  const wallGeo = new THREE.BoxGeometry(length, wallHeight, 0.8);
  batcher.add(wallGeo, wallMat, { x: 0, y: 0.3, z: 43.6, name: 'CanalWalls' });
  batcher.add(wallGeo, wallMat, { x: 0, y: 0.3, z: 62.4, name: 'CanalWalls' });
  wallGeo.dispose();

  const copingGeo = new THREE.BoxGeometry(length, 0.16, 0.72);
  batcher.add(copingGeo, copingMat, { x: 0, y: 2.08, z: 43.82, name: 'CanalCoping' });
  batcher.add(copingGeo, copingMat, { x: 0, y: 2.08, z: 62.18, name: 'CanalCoping' });
  copingGeo.dispose();

  canalGroup.add(batcher.buildGroup('CanalEmbankments'));

  // Deep canal bed floor at Y = -1.4m (#264744) following the gentle outer curve beyond |x| > 148
  const bedMat = new THREE.MeshStandardMaterial({
    color: '#264744',
    roughness: 0.96,
    metalness: 0.0,
  });
  const bedGeo = new THREE.PlaneGeometry(516, 19.0, 84, 4);
  const bedPos = bedGeo.attributes.position;
  for (let i = 0; i < bedPos.count; i++) {
    const vx = bedPos.getX(i);
    const vy = bedPos.getY(i);
    const prof = getOuterCanalProfile(vx);
    const widthScale = prof.halfWidth / 9.0;
    const zOffset = prof.centerZ - 53.0;
    bedPos.setY(i, vy * widthScale - zOffset);
  }
  bedGeo.computeVertexNormals();
  const bed = new THREE.Mesh(bedGeo, bedMat);
  bed.rotation.x = -Math.PI / 2;
  bed.position.set(0, STAGE_ANCHORS.canal.bedY, 53);
  canalGroup.add(bed);

  return canalGroup;
}

// ---------------------------------------------------------------------------
// Main exported terrain assembly
// ---------------------------------------------------------------------------

/**
 * Builds and attaches all terrain, craggy sandstone cliff, seamless distant mountains,
 * outer rolling foothill skirt, roads, plaza, and canal embankments to the scene.
 *
 * @param {THREE.Scene} scene
 * @returns {{ terrainGroup: THREE.Group, updateTerrain: (elapsed: number) => void }}
 */
export function createTerrain(scene) {
  const terrainGroup = new THREE.Group();
  terrainGroup.name = 'TerrainRoot';

  terrainGroup.add(buildSandstoneCliff());
  const { ridge, mountainMat } = buildDistantMountainRidge();
  terrainGroup.add(ridge);
  terrainGroup.add(buildOuterHorizonTerrain());

  terrainGroup.add(buildGroundStrip('VillageGroundNorth', -142, 142, -53, 44, 160, 88, 36, 24));
  terrainGroup.add(buildGroundStrip('VillageGroundSouth', -142, 142, 62, 96, 160, 32, 36, 14));

  terrainGroup.add(buildRoadsAndPlaza());
  terrainGroup.add(buildCanalStructure());

  scene.add(terrainGroup);

  return {
    terrainGroup,
    syncTerrainLighting(lighting) {
      if (lighting?.liveState?.mountainTint) {
        mountainMat.color.copy(lighting.liveState.mountainTint);
      }
    },
    updateTerrain() {
      // Water ripple animation runs in src/water.js
    },
  };
}
