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

/**
 * Computes the cliff crest elevation at a given X.
 * Main cliff spans X: [-125, +125] at Y: 66–76m, then smoothly tapers down into
 * flanking mountainside slopes across |x| ∈ [125, 175] with zero hard vertical cutoffs.
 */
function cliffCrestHeight(x) {
  const broad = fbm2D(x * 0.018, 1.7, 4) * 4.6;
  const crag = noise2D(x * 0.068, 3.1) * 1.8;
  const mainCrest = clamp(71.0 + broad + crag, 66.0, 76.0);

  const outerTaper = smoothstep(118, 174, Math.abs(x));
  const flankSlope = lerp(mainCrest, 16.0 + fbm2D(x * 0.03, 5.2, 3) * 4.0, outerTaper * outerTaper);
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

  // Smoothly curve outer ends (|x| > 108) back into the rear mountainside (eliminates hard cliff ends)
  const outerCurve = smoothstep(106, 174, Math.abs(x));
  const curvedBackZ = -outerCurve * outerCurve * 56.0;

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
  let faceZ = baseZ + curvedBackZ + bedding + overhangShelf + erosionZ;

  // Anchor cliff foot cleanly into ground level at Y=4.5m
  const footEase = smoothstep(0.0, 0.1, f);
  faceZ = lerp(-51.6 + curvedBackZ, faceZ, footEase);

  // Clean carved recessed monument strip along X: [-60, +60], Y: 36–58m, Z ≈ -56m
  // Back wall sits at Z = -58.0m so 4m-deep slabs centered at Z = -56.0m mount flush.
  const recessMask = smoothBox(x, -61.5, 61.5, 3.2) * smoothBox(y, 35.2, 58.8, 2.5);
  const subtleFlatGrain = fbm2D(x * 0.09, y * 0.09, 2) * 0.16;
  const recessWallZ = -58.0 + subtleFlatGrain;
  faceZ = lerp(faceZ, recessWallZ, recessMask);

  // Subtle architectural rock ledge below Y=35.5m and brow overhang above Y=59m
  const lowerLedge = smoothBox(x, -63, 63, 4.0) * smoothBox(y, 32.0, 35.2, 1.4);
  const upperBrow = smoothBox(x, -64, 64, 4.5) * smoothBox(y, 58.8, 62.5, 1.6);
  faceZ += (lowerLedge * 1.25 + upperBrow * 1.75) * (1 - recessMask);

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
 * High-resolution parametric sandstone cliff (X: [-174, +174]) with natural fractured
 * rock strata, vertical fissure crevices, subtle overhangs, calibrated sandstone vertex colors,
 * and smoothly curved/tapered outer wings that blend into the mountainside (zero grey end slabs).
 */
function buildSandstoneCliff() {
  const segX = 280;
  const segV = 120;
  const cols = segX + 1;
  const rows = segV + 1;
  const vertCount = cols * rows;

  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const colors = new Float32Array(vertCount * 3);
  const indices = [];

  // Calibrated sandstone vertex palette (softened crevices for natural weathered sandstone)
  const cLit = new THREE.Color('#C8B08E');
  const cRidge = new THREE.Color('#D8C3A5');
  const cCrevice = new THREE.Color('#7F6D5A');
  const cDeep = new THREE.Color('#655547');
  const cRecess = new THREE.Color('#B59F81');
  const cRimMoss = new THREE.Color('#677358');
  const cBackHill = new THREE.Color('#5A6B5C');
  const tmpColor = new THREE.Color();

  for (let iv = 0; iv <= segV; iv++) {
    const v = iv / segV;
    for (let ix = 0; ix <= segX; ix++) {
      const u = ix / segX;
      const x = lerp(-174, 174, u);
      const crest = cliffCrestHeight(x);
      const outerCurve = smoothstep(106, 174, Math.abs(x));
      const curvedBackZ = -outerCurve * outerCurve * 56.0;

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
        // Rolling layered sandstone crags behind the rim transitioning into back-sloping terrain
        const p = (v - 0.66) / 0.34;
        plateauMask = smoothstep(0.0, 0.16, p);
        backSlopeMask = smoothstep(0.32, 0.92, p);
        const startZ = -61.5 + curvedBackZ;
        z = lerp(startZ, -175.0, p);

        // Stepped rolling crag humps near the upper crest (breaks up flat top shelf)
        const cragArch = Math.sin(clamp(p / 0.45, 0, 1) * Math.PI);
        const cragNoise =
          Math.abs(fbm2D(x * 0.026 + 1.4, z * 0.028 - 0.8, 4)) * 11.5 +
          fbm2D(x * 0.062, z * 0.055, 3) * 4.4;
        const layeredCrags = cragArch * (3.5 + cragNoise) * (1 - outerCurve * 0.65);

        // Graceful back-slope descending behind the crags into the rear wooded valley
        const backDrop = Math.pow(smoothstep(0.28, 1.0, p), 1.35) * lerp(36.0, 10.0, outerCurve);
        const rollingUndulation = fbm2D(x * 0.02, z * 0.022, 3) * 6.5 * smoothstep(0.05, 0.35, p);

        y = Math.max(3.5, crest + layeredCrags + rollingUndulation - backDrop);
        creviceFactor = clamp((-rollingUndulation) / 5.5, 0, 0.42);
        ridgeFactor = clamp(layeredCrags / 12.0, 0, 0.7);
      }

      const vi = iv * cols + ix;
      positions[vi * 3] = x;
      positions[vi * 3 + 1] = y;
      positions[vi * 3 + 2] = z;

      uvs[vi * 2] = u * 10.0;
      uvs[vi * 2 + 1] = v * 5.0;

      const rockMottle = clamp(0.5 + 0.5 * fbm2D(x * 0.045 + 1.2, y * 0.055 - 0.8, 3), 0, 1);
      tmpColor.copy(cLit).lerp(cRidge, clamp(ridgeFactor * 0.82 + rockMottle * 0.24, 0, 1));
      tmpColor.lerp(cCrevice, creviceFactor * 0.52);
      tmpColor.lerp(cDeep, deepFissureFactor * 0.45);
      tmpColor.lerp(cRecess, recessMask * 0.78);
      tmpColor.lerp(cRimMoss, clamp(plateauMask * 0.58 + outerCurve * 0.3, 0, 0.68));
      tmpColor.lerp(cBackHill, backSlopeMask * 0.68);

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
    repeat: [1, 1], // UVs already scaled 10x5 above
    normalScale: 0.56,
  });

  const cliffMesh = new THREE.Mesh(geo, mat);
  cliffMesh.name = 'SandstoneCliff';
  cliffMesh.castShadow = true;
  cliffMesh.receiveShadow = true;
  return cliffMesh;
}

/**
 * Distant misty mountain range blended smoothly into the village outskirts and outer
 * foothill skirt with soft aerial-perspective tones (zero hard cone base seam).
 */
function buildDistantMountainRidge() {
  const segX = 116;
  const segZ = 78;
  const cols = segX + 1;
  const rows = segZ + 1;
  const xMin = -320;
  const xMax = 350;
  const zMin = -260;
  const zMax = 115;

  const positions = new Float32Array(cols * rows * 3);
  const colors = new Float32Array(cols * rows * 3);
  const indices = [];

  // Softened aerial-perspective mountain palette blending seamlessly into afternoon & sunset haze
  const cFoot = new THREE.Color('#74857F');
  const cMid = new THREE.Color('#92A2A6');
  const cPeak = new THREE.Color('#B3C0C4');
  const tmpColor = new THREE.Color();

  for (let iz = 0; iz <= segZ; iz++) {
    const z = lerp(zMin, zMax, iz / segZ);
    for (let ix = 0; ix <= segX; ix++) {
      const x = lerp(xMin, xMax, ix / segX);

      // Softly feathered right/rear mountain range (broad foothill transition, zero sharp cone edge)
      const rightEnvX = smoothstep(102, 185, x) * (1 - smoothstep(268, 345, x));
      const rightEnvZ = smoothstep(-252, -165, z) * (1 - smoothstep(24, 108, z));
      const rightEnv = Math.pow(rightEnvX * rightEnvZ, 1.45);

      // Gently feathered left/rear mountain wing
      const leftEnvX = smoothstep(-315, -220, x) * (1 - smoothstep(-152, -98, x));
      const leftEnvZ = smoothstep(-252, -165, z) * (1 - smoothstep(-15, 52, z));
      const leftEnv = Math.pow(leftEnvX * leftEnvZ, 1.45) * 0.82;

      // Distant rear mountain skyline receding behind the back-sloping Hokage cliff
      const rearEnvX = smoothstep(-280, -155, x) * (1 - smoothstep(155, 280, x));
      const rearEnvZ = smoothstep(-255, -185, z) * (1 - smoothstep(-135, -96, z));
      const rearEnv = Math.pow(rearEnvX * rearEnvZ, 1.35) * 0.84;

      const envelope = clamp(Math.max(rightEnv, leftEnv, rearEnv), 0, 1);

      const ridgeNoise =
        0.52 +
        0.42 * Math.abs(fbm2D(x * 0.0095 + 2.3, z * 0.0085 - 1.1, 4)) +
        0.2 * fbm2D(x * 0.022, z * 0.02, 3);
      const y = envelope * clamp(82 + ridgeNoise * 44, 0, 126);

      const vi = iz * cols + ix;
      positions[vi * 3] = x;
      positions[vi * 3 + 1] = y - 1.8;
      positions[vi * 3 + 2] = z;

      const ht = clamp(y / 112, 0, 1);
      if (ht < 0.45) {
        tmpColor.copy(cFoot).lerp(cMid, ht / 0.45);
      } else {
        tmpColor.copy(cMid).lerp(cPeak, (ht - 0.45) / 0.55);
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
 * Outer low-detail terrain skirt & soft rolling foothill rim extending well beyond the
 * village ([-280, +280], Z: [-240, +260]) so high/top-down views fade seamlessly into
 * horizon fog with zero abrupt rectangular terrain edges.
 */
function buildOuterHorizonTerrain() {
  const segX = 120;
  const segZ = 120;
  const cols = segX + 1;
  const rows = segZ + 1;
  const xMin = -310;
  const xMax = 310;
  const zMin = -250;
  const zMax = 270;

  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const colors = new Float32Array(cols * rows * 3);
  const indices = [];

  const cEarth = new THREE.Color('#9B8B73');
  const cMeadow = new THREE.Color('#6D7B58');
  const cHill = new THREE.Color('#5B6E64');
  const cMist = new THREE.Color('#7C8E8B');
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

      // Inside the inner village rectangle, tuck 0.18m underneath (zero z-fighting);
      // right across the perimeter (outDist 0 -> 4m), rise flush to perimeterY with zero trench!
      const flushOffset = lerp(-0.22, 0.0, smoothstep(0.0, 4.0, outDist));
      const hillRise = smoothstep(8.0, 140.0, outDist);

      // Natural earthen channel for the horizontal canal continuing smoothly east/west (Z: 44..62)
      const inCanalBand = smoothBox(z, 44.6, 61.4, 2.2);
      const canalOuterFade = 1.0 - smoothstep(195.0, 255.0, Math.abs(x));
      const canalMask = inCanalBand * canalOuterFade;

      // Soft rolling outer foothills rising organically into horizon fog
      const roll =
        (0.48 + 0.52 * fbm2D(x * 0.01 + 5.2, z * 0.01 - 3.4, 3)) * 28.0 +
        fbm2D(x * 0.026, z * 0.026, 2) * 4.2;

      let y = perimeterY + flushOffset + hillRise * roll * (1.0 - canalMask);
      if (canalMask > 0.001) {
        const troughY = Math.abs(x) <= 142.0 ? -2.2 : -1.65;
        y = lerp(y, troughY, canalMask);
      }

      const vi = iz * cols + ix;
      positions[vi * 3] = x;
      positions[vi * 3 + 1] = y;
      positions[vi * 3 + 2] = z;
      uvs[vi * 2] = fx * 48;
      uvs[vi * 2 + 1] = fz * 48;

      const patch = clamp(0.5 + 0.5 * fbm2D(x * 0.032 + 4.1, z * 0.032 - 2.3, 3), 0, 1);
      tmpColor.copy(cEarth).lerp(cMeadow, clamp(smoothstep(0.0, 24.0, outDist) * (0.4 + patch * 0.5) + patch * 0.25, 0, 0.85));
      tmpColor.lerp(cHill, smoothstep(28.0, 105.0, outDist) * 0.7);
      tmpColor.lerp(cMist, smoothstep(105.0, 175.0, outDist) * 0.55);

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
    repeat: [1, 1], // UVs already scaled 48x48
    normalScale: 0.62,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'OuterHorizonTerrain';
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Generates an upward-facing terraced terrain strip sampled directly from getTerrainHeight(x, z),
 * textured with high-frequency `ground_soil` procedural PBR maps so foreground dirt/grass stays crisp.
 */
function buildGroundStrip(name, xMin, xMax, zMin, zMax, segX, segZ, uvRepeatX = 36, uvRepeatZ = 24) {
  const cols = segX + 1;
  const rows = segZ + 1;
  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const colors = new Float32Array(cols * rows * 3);
  const indices = [];

  const cEarth = new THREE.Color('#9B8B73');
  const cWarmEarth = new THREE.Color('#A89880');
  const cMoss = new THREE.Color('#6D7B58');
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

      const patch = clamp(0.5 + 0.5 * fbm2D(x * 0.042 + 4.1, z * 0.042 - 2.3, 3), 0, 1);
      tmpColor.copy(cEarth).lerp(cWarmEarth, patch * 0.65);

      const grassPatch = smoothstep(0.5, 0.76, patch) * (isRoadOrPlaza(x, z) ? 0.0 : 1.0);
      const cliffSkirtMoss = smoothstep(-40, -51, z) * 0.38;
      const outerMeadow = smoothstep(105, 142, Math.abs(x)) * 0.45;
      tmpColor.lerp(cMoss, clamp(grassPatch * 0.58 + cliffSkirtMoss + outerMeadow, 0, 0.72));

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
    normalScale: 0.72,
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

  // Merge all 9 cobblestone road ribbons into 1 single draw call backed by Stage 4A `cobblestone_01` PBR maps
  const roadMat = createPBRMaterial('cobblestone_01', {
    color: '#A9A093',
    roughness: 0.88,
    metalness: 0.02,
    repeat: [1, 1], // Baked ribbon UVs handle world-scale tiling directly
    normalScale: 0.9,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  roadMat.name = 'CobblestoneRoads';

  const batcher = new GeometryBatcher();
  const ribbons = [
    [-4.5, 4.5, -8.0, 44.0, 4, 48, 2.5, 13.0],        // MainAvenueNorth
    [-4.5, 4.5, 62.0, 95.0, 4, 24, 2.5, 8.2],         // MainAvenueSouth
    [-96.0, 96.0, 10.0, 16.0, 64, 3, 48.0, 1.6],      // CrossStreet
    [-60.75, -55.25, -14.0, 44.0, 2, 36, 1.6, 14.5],  // WestConnectorNorth
    [-60.75, -55.25, 62.0, 90.0, 2, 16, 1.6, 7.0],    // WestConnectorSouth
    [59.25, 64.75, -14.0, 44.0, 2, 36, 1.6, 14.5],    // EastConnectorNorth
    [59.25, 64.75, 62.0, 90.0, 2, 16, 1.6, 7.0],      // EastConnectorSouth
    [-115, 115, 41.4, 44.0, 40, 2, 56.0, 0.8],        // CanalPromenadeNorth
    [-115, 115, 62.0, 64.6, 40, 2, 56.0, 0.8],        // CanalPromenadeSouth
  ];

  for (const [xMin, xMax, zMin, zMax, segX, segZ, repX, repY] of ribbons) {
    const rGeo = buildRoadRibbonGeometry(xMin, xMax, zMin, zMax, segX, segZ, repX, repY);
    batcher.add(rGeo, roadMat, { castShadow: false, receiveShadow: true, name: 'CobblestoneRoads' });
    rGeo.dispose();
  }

  group.add(batcher.buildGroup('MergedRoads'));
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

  // Deep canal bed floor at Y = -1.4m (#264744) extending across outer valley
  const bedMat = new THREE.MeshStandardMaterial({
    color: '#264744',
    roughness: 0.96,
    metalness: 0.0,
  });
  const bed = new THREE.Mesh(new THREE.PlaneGeometry(490, 19.0), bedMat);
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
  terrainGroup.add(buildDistantMountainRidge());
  terrainGroup.add(buildOuterHorizonTerrain());

  terrainGroup.add(buildGroundStrip('VillageGroundNorth', -142, 142, -53, 44, 160, 88, 36, 24));
  terrainGroup.add(buildGroundStrip('VillageGroundSouth', -142, 142, 62, 96, 160, 32, 36, 14));

  terrainGroup.add(buildRoadsAndPlaza());
  terrainGroup.add(buildCanalStructure());

  scene.add(terrainGroup);

  return {
    terrainGroup,
    updateTerrain() {
      // Water ripple animation now runs in src/water.js
    },
  };
}
