import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ensureUV1 } from './assets.js';
import {
  STAGE_ANCHORS,
  getTerrainHeight,
  getCliffSurfaceZ,
  isCanal,
  isRoadOrPlaza,
} from './terrain.js';

/**
 * Stage 5: High-efficiency instanced Konoha foliage & mossy woodland boulders.
 * - 7 InstancedMesh draw calls total (Cedar trunks/canopies, Broadleaf trunks/canopies,
 *   Woodland shrubs, Shoreline reeds, Mossy boulders) with ZERO external asset fetches.
 * - GPU vertex-shader wind sway via material.onBeforeCompile (zero CPU matrix updates/frame).
 * - Deterministic mulberry32 placement snapped cleanly to inner terrain, outer rolling
 *   woodland horizon, sandstone cliff plateau spires, and outer canal bank ramps.
 * - Dynamic runtime quality scaling (low ~450, medium ~850, high ~1300 foliage instances)
 *   with zone-interleaved instance ordering so every zone remains balanced at all tiers.
 */

// ---------------------------------------------------------------------------
// Deterministic PRNG & exact terrain/cliff surface evaluators (matching terrain.js)
// ---------------------------------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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

function hash2(ix, iy) {
  const s = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453123;
  return s - Math.floor(s);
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

function cliffCrestHeight(x) {
  const broad = fbm2D(x * 0.017 + 0.6, 1.7, 4) * 5.2;
  const jaggedSpire = ridgedFbm2D(x * 0.036 + 2.4, 3.1, 4) * 12.2;
  const sharpNotch = (ridgedFbm2D(x * 0.082 - 1.1, 7.4, 3) - 0.42) * 5.2;
  const shoulderBoost =
    smoothstep(32, 78, Math.abs(x)) * (1.0 - smoothstep(105, 134, Math.abs(x))) * 4.8;
  const mainCrest = clamp(63.2 + broad + jaggedSpire + sharpNotch + shoulderBoost, 63.5, 82.0);

  const outerTaper = smoothstep(126, 192, Math.abs(x));
  const flankCrags = ridgedFbm2D(x * 0.03, 5.2, 3) * 8.5;
  return lerp(mainCrest, 11.5 + flankCrags, Math.pow(outerTaper, 1.65));
}

function getAmphitheaterOffsetZ(x) {
  const flankCurve = smoothstep(120, 192, Math.abs(x));
  return flankCurve * flankCurve * 34.0;
}

/**
 * Exact surface evaluator for the upper sandstone cliff plateau/crags (v > 0.66 in terrain.js).
 */
function evaluateCliffPlateau(x, z) {
  if (Math.abs(x) > 191.5) return null;
  const crest = cliffCrestHeight(x);
  const flankCurve = smoothstep(120, 192, Math.abs(x));
  const amphitheaterZ = flankCurve * flankCurve * 34.0;
  const startZ = -61.5 + amphitheaterZ;

  if (z > startZ || z < -181.5) return null;

  const p = clamp((startZ - z) / (startZ + 182.0), 0, 1);
  const spireEnv = Math.sin(clamp(p / 0.42, 0, 1) * Math.PI);
  const spireRidges =
    ridgedFbm2D(x * 0.032 + 1.8, z * 0.03 - 0.7, 4) * 14.0 +
    ridgedFbm2D(x * 0.075 - 0.5, z * 0.065 + 1.2, 3) * 5.2;
  const layeredSpires = spireEnv * (2.5 + spireRidges) * (1.0 - flankCurve * 0.55);

  const backDrop = Math.pow(smoothstep(0.3, 1.0, p), 1.32) * lerp(38.0, 10.0, flankCurve);
  const cragUndulation = fbm2D(x * 0.022, z * 0.024, 3) * 6.5 * smoothstep(0.05, 0.35, p);

  const y = Math.max(3.5, crest + layeredSpires + cragUndulation - backDrop);
  return { y, startZ, p, crest, flankCurve };
}

/**
 * Exact surface evaluator for OuterHorizonTerrain (matching buildOuterHorizonTerrain in terrain.js).
 */
function getOuterTerrainHeight(x, z) {
  const dx = Math.max(0, Math.abs(x) - 139.0);
  const dz = z < -52.0 ? -52.0 - z : z > 93.0 ? z - 93.0 : 0.0;
  const outDist = Math.hypot(dx, dz);

  const cx = clamp(x, -141.5, 141.5);
  let cz = clamp(z, -52.5, 95.5);
  if (cz >= 43.9 && cz <= 62.1) {
    cz = z < 53.0 ? 43.8 : 62.2;
  }
  const perimeterY = getTerrainHeight(cx, cz);

  const flushOffset = lerp(-0.22, 0.0, smoothstep(0.0, 4.0, outDist));
  const hillRise = smoothstep(10.0, 165.0, outDist);

  const inCanalBand = smoothBox(z, 44.6, 61.4, 2.2);
  const canalOuterFade = 1.0 - smoothstep(205.0, 265.0, Math.abs(x));
  const canalMask = inCanalBand * canalOuterFade;

  const roll =
    (0.45 + 0.55 * fbm2D(x * 0.0095 + 5.2, z * 0.0095 - 3.4, 3)) * 22.0 +
    fbm2D(x * 0.026, z * 0.026, 2) * 3.8;

  let y = perimeterY + flushOffset + hillRise * roll * (1.0 - canalMask);
  if (canalMask > 0.001) {
    const troughY = Math.abs(x) <= 142.0 ? -2.2 : -1.65;
    y = lerp(y, troughY, canalMask);
  }
  return y;
}

/**
 * Unified ground height evaluator across inner terraced village strips and outer rolling woodland hills.
 */
function getGroundSurfaceHeight(x, z) {
  const inInnerX = Math.abs(x) <= 141.5;
  const inNorthStrip = z >= -52.5 && z <= 43.9;
  const inSouthStrip = z >= 62.1 && z <= 95.5;
  if (inInnerX && (inNorthStrip || inSouthStrip)) {
    return getTerrainHeight(x, z);
  }
  return getOuterTerrainHeight(x, z);
}

/**
 * Evaluates conservative anchor Y and slope on a height sampler so trunks/boulders embed firmly.
 */
function sampleSurfaceWithSlope(x, z, sampler, probe = 1.25) {
  const y0 = sampler(x, z);
  if (y0 === null || Number.isNaN(y0)) return null;
  const yL = sampler(x - probe, z);
  const yR = sampler(x + probe, z);
  const yB = sampler(x, z - probe);
  const yF = sampler(x, z + probe);
  if (yL === null || yR === null || yB === null || yF === null) return null;

  const slopeX = Math.abs(yR - yL) / (2 * probe);
  const slopeZ = Math.abs(yF - yB) / (2 * probe);
  const slope = Math.hypot(slopeX, slopeZ);
  const minY = Math.min(y0, yL, yR, yB, yF);
  return { y: y0, minY, slope };
}

// ---------------------------------------------------------------------------
// Geometry normalization & baked vertex-shading utilities
// ---------------------------------------------------------------------------

/**
 * Converts any BufferGeometry into non-indexed form with uniform position, normal, uv, uv1, color
 * attributes so mergeGeometries succeeds cleanly with faceted organic shading.
 */
function normalizeOrganicPart(sourceGeo, opts = {}) {
  const {
    matrix = null,
    faceted = true,
    colorFn = null,
  } = opts;

  const g = sourceGeo.index ? sourceGeo.toNonIndexed() : sourceGeo.clone();
  if (matrix) g.applyMatrix4(matrix);

  // Strip extra attributes before rebuilding normals/colors
  for (const attrName of Object.keys(g.attributes)) {
    if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
      g.deleteAttribute(attrName);
    }
  }

  if (faceted || !g.attributes.normal) {
    g.computeVertexNormals();
  }
  ensureUV1(g);

  const pos = g.attributes.position;
  const norm = g.attributes.normal;
  const count = pos.count;
  const colors = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const nx = norm.getX(i);
    const ny = norm.getY(i);
    const nz = norm.getZ(i);

    if (colorFn) {
      const [r, gr, b] = colorFn(vx, vy, vz, nx, ny, nz);
      colors[i * 3] = r;
      colors[i * 3 + 1] = gr;
      colors[i * 3 + 2] = b;
    } else {
      colors[i * 3] = 1;
      colors[i * 3 + 1] = 1;
      colors[i * 3 + 2] = 1;
    }
  }

  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

function finalizeMergedOrganic(parts) {
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  ensureUV1(merged);
  merged.computeBoundingSphere();
  merged.computeBoundingBox();
  return merged;
}

// ---------------------------------------------------------------------------
// 1. Konoha Cedar / Pine Geometries (Trunk + 5-Tier Jagged Drooping Canopy)
// ---------------------------------------------------------------------------

function buildCedarTrunkGeometry() {
  const parts = [];
  const mat4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const posV = new THREE.Vector3();
  const sclV = new THREE.Vector3();

  // Slightly curved tapered trunk with flared root skirt extending -1.2m below y=0
  const totalH = 8.4;
  const yMin = -1.2;
  const cyl = new THREE.CylinderGeometry(0.11, 0.44, totalH, 7, 7, false);
  cyl.translate(0, yMin + totalH * 0.5, 0);

  const p = cyl.attributes.position;
  for (let i = 0; i < p.count; i++) {
    let vx = p.getX(i);
    let vy = p.getY(i);
    let vz = p.getZ(i);
    const t = clamp((vy - yMin) / totalH, 0, 1);
    const ang = Math.atan2(vz, vx);

    // Flared buttress roots near base + organic trunk irregularity
    const rootFlare = Math.pow(1 - clamp((vy + 0.6) / 1.9, 0, 1), 2) * (0.26 + 0.14 * Math.sin(ang * 3.0 + 0.5));
    const barkWobble = 1.0 + 0.08 * Math.sin(ang * 2.0 + vy * 1.1) + rootFlare;
    vx *= barkWobble;
    vz *= barkWobble;

    // Gentle organic bow
    vx += Math.sin(t * Math.PI) * 0.12;
    vz += Math.sin(t * Math.PI * 1.4 + 0.6) * 0.07;

    p.setXYZ(i, vx, vy, vz);
  }

  parts.push(
    normalizeOrganicPart(cyl, {
      faceted: true,
      colorFn: (_x, y) => {
        const baseShade = lerp(0.68, 1.02, smoothstep(-0.6, 1.8, y));
        const canopyAO = lerp(1.0, 0.56, smoothstep(2.6, 6.2, y));
        const v = baseShade * canopyAO;
        return [v, v * 0.97, v * 0.94];
      },
    })
  );
  cyl.dispose();

  // 3 short woody lower branch stubs below the lowest bough tier
  const stubs = [
    { y: 2.15, ry: 0.4, rz: 1.05, len: 0.95, r: 0.085 },
    { y: 2.65, ry: 2.5, rz: 1.12, len: 0.88, r: 0.075 },
    { y: 3.1, ry: 4.5, rz: 1.02, len: 0.82, r: 0.07 },
  ];
  for (const s of stubs) {
    const stubGeo = new THREE.CylinderGeometry(s.r * 0.45, s.r, s.len, 5, 1);
    stubGeo.translate(0, s.len * 0.45, 0);
    quat.setFromEuler(new THREE.Euler(0, s.ry, s.rz));
    posV.set(0, s.y, 0);
    sclV.set(1, 1, 1);
    mat4.compose(posV, quat, sclV);
    parts.push(
      normalizeOrganicPart(stubGeo, {
        matrix: mat4,
        faceted: true,
        colorFn: () => [0.76, 0.73, 0.70],
      })
    );
    stubGeo.dispose();
  }

  return finalizeMergedOrganic(parts);
}

function buildCedarCanopyGeometry() {
  const parts = [];
  const mat4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const posV = new THREE.Vector3();
  const sclV = new THREE.Vector3();

  // 5 stacked offset jagged drooping bough tiers (authentic Japanese cedar/pine silhouette)
  const tiers = [
    { y: 2.75, r: 2.78, h: 2.45, segs: 11, ox: 0.06, oz: -0.05, rotY: 0.12, tiltX: 0.03, tiltZ: -0.02, seed: 1.3 },
    { y: 4.35, r: 2.38, h: 2.35, segs: 10, ox: -0.10, oz: 0.08, rotY: 0.78, tiltX: -0.03, tiltZ: 0.04, seed: 2.9 },
    { y: 5.95, r: 1.92, h: 2.25, segs: 9, ox: 0.11, oz: 0.06, rotY: 1.48, tiltX: 0.02, tiltZ: 0.03, seed: 4.7 },
    { y: 7.45, r: 1.42, h: 2.05, segs: 8, ox: -0.07, oz: -0.09, rotY: 2.25, tiltX: -0.02, tiltZ: -0.03, seed: 6.4 },
    { y: 8.85, r: 0.90, h: 1.85, segs: 7, ox: 0.04, oz: 0.04, rotY: 3.10, tiltX: 0.02, tiltZ: 0.01, seed: 8.2 },
  ];

  for (let ti = 0; ti < tiers.length; ti++) {
    const t = tiers[ti];
    const cone = new THREE.ConeGeometry(t.r, t.h, t.segs, 3, false);
    cone.translate(0, t.h * 0.5, 0);

    const pos = cone.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      let vx = pos.getX(i);
      let vy = pos.getY(i);
      let vz = pos.getZ(i);

      const rad = Math.hypot(vx, vz);
      const hFrac = clamp(vy / t.h, 0, 1);

      if (rad > 0.001) {
        const ang = Math.atan2(vz, vx);
        // Alternating jagged bough fronds & notches
        const frondWave = Math.sin(ang * Math.floor(t.segs * 0.5) + t.seed);
        const fineJag = Math.cos(ang * (t.segs - 2) - t.seed * 1.7);
        const asym = Math.sin(ang * 2.0 + t.seed * 0.8);

        const rScale = 1.0 + (0.20 * frondWave + 0.11 * fineJag + 0.09 * asym) * (1.0 - hFrac * 0.65);
        // Subtle convex cedar droop curve along mid-boughs
        const bellCurve = 1.0 + Math.sin(hFrac * Math.PI) * 0.14;
        vx *= rScale * bellCurve;
        vz *= rScale * bellCurve;

        // Protruding bough tips droop downward organically
        const droop = (1.0 - hFrac) * (0.28 + 0.24 * Math.max(0, frondWave)) * (rad / t.r);
        vy -= droop;
      } else if (hFrac < 0.1) {
        // Tuck bottom center slightly up to avoid flat disk underside
        vy += 0.22;
      }

      pos.setXYZ(i, vx, vy, vz);
    }

    quat.setFromEuler(new THREE.Euler(t.tiltX, t.rotY, t.tiltZ));
    posV.set(t.ox, t.y, t.oz);
    sclV.set(1, 1, 1);
    mat4.compose(posV, quat, sclV);

    const tierProgress = ti / (tiers.length - 1);
    parts.push(
      normalizeOrganicPart(cone, {
        matrix: mat4,
        faceted: true,
        colorFn: (_x, y, _z, _nx, ny) => {
          const sunLift = clamp(ny * 0.5 + 0.5, 0, 1);
          const heightLift = lerp(0.84, 1.08, tierProgress);
          const v = lerp(0.60, 1.12, sunLift) * heightLift;
          const warm = lerp(0.95, 1.04, sunLift);
          return [v * warm, v, v * 0.92];
        },
      })
    );
    cone.dispose();
  }

  return finalizeMergedOrganic(parts);
}

// ---------------------------------------------------------------------------
// 2. Broadleaf Village / Courtyard Tree Geometries (Forked Trunk + 7-Puff Canopy)
// ---------------------------------------------------------------------------

function buildBroadleafTrunkGeometry() {
  const parts = [];
  const mat4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const posV = new THREE.Vector3();
  const sclV = new THREE.Vector3();

  // Tapered main trunk with buried root skirt (-0.95m to 2.55m)
  const trunkH = 3.5;
  const yMin = -0.95;
  const mainCyl = new THREE.CylinderGeometry(0.21, 0.37, trunkH, 7, 5, false);
  mainCyl.translate(0, yMin + trunkH * 0.5, 0);

  const mp = mainCyl.attributes.position;
  for (let i = 0; i < mp.count; i++) {
    let vx = mp.getX(i);
    let vy = mp.getY(i);
    let vz = mp.getZ(i);
    const t = clamp((vy - yMin) / trunkH, 0, 1);
    const ang = Math.atan2(vz, vx);
    const flare = Math.pow(1 - clamp((vy + 0.45) / 1.5, 0, 1), 2) * (0.28 + 0.12 * Math.sin(ang * 3.0));
    vx *= 1.0 + flare;
    vz *= 1.0 + flare;
    vx += Math.sin(t * Math.PI) * 0.10;
    vz -= Math.sin(t * Math.PI) * 0.06;
    mp.setXYZ(i, vx, vy, vz);
  }

  parts.push(
    normalizeOrganicPart(mainCyl, {
      faceted: true,
      colorFn: (_x, y) => {
        const v = lerp(0.72, 1.04, smoothstep(-0.4, 1.9, y));
        return [v, v * 0.97, v * 0.93];
      },
    })
  );
  mainCyl.dispose();

  // 3 primary forked limbs + 1 secondary branch reaching into the multi-puff crown
  const branches = [
    { bx: 0.04, by: 2.05, bz: 0.0, rx: 0.44, ry: 0.35, rz: -0.42, rTop: 0.09, rBot: 0.17, len: 2.15 },
    { bx: -0.05, by: 2.18, bz: 0.04, rx: -0.38, ry: 2.35, rz: 0.46, rTop: 0.085, rBot: 0.16, len: 2.05 },
    { bx: 0.02, by: 2.26, bz: -0.04, rx: 0.28, ry: 4.35, rz: 0.36, rTop: 0.08, rBot: 0.15, len: 1.95 },
    { bx: 0.45, by: 2.95, bz: 0.38, rx: 0.25, ry: 1.2, rz: -0.55, rTop: 0.055, rBot: 0.10, len: 1.25 },
  ];

  for (const b of branches) {
    const bGeo = new THREE.CylinderGeometry(b.rTop, b.rBot, b.len, 6, 2, false);
    bGeo.translate(0, b.len * 0.5, 0);
    quat.setFromEuler(new THREE.Euler(b.rx, b.ry, b.rz));
    posV.set(b.bx, b.by, b.bz);
    sclV.set(1, 1, 1);
    mat4.compose(posV, quat, sclV);
    parts.push(
      normalizeOrganicPart(bGeo, {
        matrix: mat4,
        faceted: true,
        colorFn: (_x, y) => {
          const ao = lerp(0.95, 0.64, smoothstep(2.4, 4.2, y));
          return [ao, ao * 0.96, ao * 0.92];
        },
      })
    );
    bGeo.dispose();
  }

  return finalizeMergedOrganic(parts);
}

function displaceOrganicPuff(geo, seed, squashY = 0.82, amp = 0.20) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const len = Math.hypot(vx, vy, vz) || 1;
    const nx = vx / len;
    const ny = vy / len;
    const nz = vz / len;

    const lobe =
      Math.sin(nx * 3.1 + seed) * Math.cos(nz * 2.9 - seed * 0.7) * 0.62 +
      Math.sin(ny * 3.8 + nx * 2.4 + seed * 1.4) * 0.38;
    const scale = 1.0 + lobe * amp;
    // Slight flatter bottom shelf on each leaf cluster
    const flatBottom = ny < -0.2 ? 1.0 + ny * 0.16 : 1.0;

    pos.setXYZ(i, vx * scale, vy * scale * squashY * flatBottom, vz * scale);
  }
  return geo;
}

function buildBroadleafCanopyGeometry() {
  const parts = [];
  const mat4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const posV = new THREE.Vector3();
  const sclV = new THREE.Vector3();

  // 7 overlapping sculpted faceted dodecahedron/icosahedron foliage puffs
  const puffs = [
    { x: 0.0, y: 5.05, z: 0.0, r: 1.62, squashY: 0.78, seed: 1.1, dodeca: false },
    { x: 1.24, y: 4.32, z: 0.56, r: 1.38, squashY: 0.76, seed: 2.4, dodeca: true },
    { x: -1.18, y: 4.42, z: 0.62, r: 1.42, squashY: 0.80, seed: 3.7, dodeca: false },
    { x: -0.68, y: 4.18, z: -1.16, r: 1.34, squashY: 0.77, seed: 5.2, dodeca: true },
    { x: 0.94, y: 4.02, z: -1.04, r: 1.24, squashY: 0.75, seed: 6.8, dodeca: false },
    { x: -1.48, y: 3.55, z: -0.28, r: 1.04, squashY: 0.72, seed: 8.1, dodeca: true },
    { x: 1.42, y: 3.48, z: -0.18, r: 1.02, squashY: 0.74, seed: 9.5, dodeca: false },
  ];

  for (const pf of puffs) {
    const raw = pf.dodeca
      ? new THREE.DodecahedronGeometry(pf.r, 1)
      : new THREE.IcosahedronGeometry(pf.r, 1);
    displaceOrganicPuff(raw, pf.seed, pf.squashY, 0.19);

    quat.setFromEuler(new THREE.Euler(pf.seed * 0.17, pf.seed * 0.9, pf.seed * 0.11));
    posV.set(pf.x, pf.y, pf.z);
    sclV.set(1, 1, 1);
    mat4.compose(posV, quat, sclV);

    parts.push(
      normalizeOrganicPart(raw, {
        matrix: mat4,
        faceted: true,
        colorFn: (x, y, z, _nx, ny) => {
          const heightFactor = smoothstep(2.8, 6.1, y);
          const normalFactor = clamp(ny * 0.5 + 0.5, 0, 1);
          const radialAO = smoothstep(0.6, 2.3, Math.hypot(x, y - 4.2, z));
          const shade = lerp(0.62, 1.14, clamp(heightFactor * 0.45 + normalFactor * 0.42 + radialAO * 0.18, 0, 1));
          const sunWarm = lerp(0.94, 1.05, normalFactor * heightFactor);
          return [shade * sunWarm, shade * 1.01, shade * 0.91];
        },
      })
    );
    raw.dispose();
  }

  return finalizeMergedOrganic(parts);
}

// ---------------------------------------------------------------------------
// 3. Low Woodland Shrub / Bush Geometry (4 Irregular Low Faceted Mounds)
// ---------------------------------------------------------------------------

function buildWoodlandShrubGeometry() {
  const parts = [];
  const mat4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const posV = new THREE.Vector3();
  const sclV = new THREE.Vector3();

  const mounds = [
    { x: 0.0, y: 0.42, z: 0.0, r: 0.86, squashY: 0.72, seed: 1.7 },
    { x: 0.68, y: 0.30, z: 0.24, r: 0.66, squashY: 0.66, seed: 3.1 },
    { x: -0.62, y: 0.32, z: 0.28, r: 0.64, squashY: 0.68, seed: 4.9 },
    { x: -0.10, y: 0.28, z: -0.56, r: 0.62, squashY: 0.64, seed: 6.3 },
  ];

  for (const m of mounds) {
    const raw = new THREE.IcosahedronGeometry(m.r, 1);
    displaceOrganicPuff(raw, m.seed, m.squashY, 0.22);

    // Pull lowest vertices slightly downward to embed cleanly on slopes
    const pos = raw.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vy = pos.getY(i);
      if (vy < -m.r * m.squashY * 0.45) {
        pos.setY(i, vy - 0.18);
      }
    }

    quat.setFromEuler(new THREE.Euler(0, m.seed * 0.8, 0));
    posV.set(m.x, m.y, m.z);
    sclV.set(1, 1, 1);
    mat4.compose(posV, quat, sclV);

    parts.push(
      normalizeOrganicPart(raw, {
        matrix: mat4,
        faceted: true,
        colorFn: (_x, y, _z, _nx, ny) => {
          const h = smoothstep(-0.1, 1.05, y);
          const up = clamp(ny * 0.5 + 0.5, 0, 1);
          const v = lerp(0.58, 1.12, h * 0.55 + up * 0.45);
          return [v * 0.99, v * 1.02, v * 0.91];
        },
      })
    );
    raw.dispose();
  }

  return finalizeMergedOrganic(parts);
}

// ---------------------------------------------------------------------------
// 4. Shoreline Reeds Geometry (8 Tapered Slightly Arched Blade Quads)
// ---------------------------------------------------------------------------

function buildShorelineReedsGeometry() {
  const parts = [];
  const bladeCount = 8;
  const segs = 4;

  for (let b = 0; b < bladeCount; b++) {
    const angle = (b / bladeCount) * Math.PI * 2 + (b % 2) * 0.26;
    const baseRadius = 0.08 + (b % 3) * 0.085;
    const height = 1.25 + ((b * 37) % 10) * 0.075;
    const archOut = 0.32 + ((b * 19) % 7) * 0.065;
    const baseW = 0.095 + (b % 2) * 0.02;

    const dirX = Math.cos(angle);
    const dirZ = Math.sin(angle);
    // Tangent perpendicular to arch plane
    const tanX = -dirZ;
    const tanZ = dirX;
    const bx = dirX * baseRadius;
    const bz = dirZ * baseRadius;

    const positions = [];
    const uvs = [];
    const colors = [];

    const ringPts = [];
    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const w = lerp(baseW, 0.008, Math.pow(t, 0.85));
      const y = lerp(-0.26, height, t) - t * t * archOut * 0.22;
      const out = t * t * archOut;
      const cx = bx + dirX * out;
      const cz = bz + dirZ * out;

      ringPts.push({
        lx: cx - tanX * w * 0.5,
        ly: y,
        lz: cz - tanZ * w * 0.5,
        rx: cx + tanX * w * 0.5,
        ry: y,
        rz: cz + tanZ * w * 0.5,
        t,
      });
    }

    const pushVert = (x, y, z, u, v, t) => {
      positions.push(x, y, z);
      uvs.push(u, v);
      // Wet darker olive base -> warm sunlit reed tips
      const shade = lerp(0.56, 1.16, Math.pow(t, 0.78));
      colors.push(shade * lerp(0.88, 1.06, t), shade, shade * lerp(0.86, 0.82, t));
    };

    for (let s = 0; s < segs; s++) {
      const r0 = ringPts[s];
      const r1 = ringPts[s + 1];
      // Two triangles per quad segment
      pushVert(r0.lx, r0.ly, r0.lz, 0, r0.t, r0.t);
      pushVert(r0.rx, r0.ry, r0.rz, 1, r0.t, r0.t);
      pushVert(r1.rx, r1.ry, r1.rz, 1, r1.t, r1.t);

      pushVert(r0.lx, r0.ly, r0.lz, 0, r0.t, r0.t);
      pushVert(r1.rx, r1.ry, r1.rz, 1, r1.t, r1.t);
      pushVert(r1.lx, r1.ly, r1.lz, 0, r1.t, r1.t);
    }

    const bladeGeo = new THREE.BufferGeometry();
    bladeGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    bladeGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    bladeGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    bladeGeo.computeVertexNormals();
    ensureUV1(bladeGeo);
    parts.push(bladeGeo);
  }

  return finalizeMergedOrganic(parts);
}

// ---------------------------------------------------------------------------
// 5. Mossy Boulder Cluster Geometry (Faceted Sculpted 3-Rock Outcrop)
// ---------------------------------------------------------------------------

function sculptBoulderRock(radius, detail, seed, scaleX, scaleY, scaleZ) {
  const geo = new THREE.DodecahedronGeometry(radius, detail);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let vx = pos.getX(i);
    let vy = pos.getY(i);
    let vz = pos.getZ(i);
    const len = Math.hypot(vx, vy, vz) || 1;
    const nx = vx / len;
    const ny = vy / len;
    const nz = vz / len;

    // Angular rock cleavage planes
    const chisel =
      Math.sin(nx * 2.7 + seed) * Math.cos(nz * 2.3 - seed) * 0.16 +
      Math.sin((nx - nz) * 4.2 + ny * 3.1 + seed * 1.6) * 0.08;
    const rMod = 1.0 + chisel;
    vx *= rMod * scaleX;
    vy *= rMod * scaleY;
    vz *= rMod * scaleZ;

    // Flatten/extend underside slightly for clean ground embedding
    if (vy < -radius * scaleY * 0.35) {
      vy = vy * 0.72 - 0.18;
    }

    pos.setXYZ(i, vx, vy, vz);
  }
  return geo;
}

function buildMossyBoulderGeometry() {
  const parts = [];
  const mat4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const posV = new THREE.Vector3();
  const sclV = new THREE.Vector3();

  const rocks = [
    { x: 0.0, y: 0.28, z: 0.0, r: 0.88, detail: 1, sx: 1.22, sy: 0.76, sz: 0.96, ry: 0.3, seed: 1.5 },
    { x: 0.74, y: 0.16, z: 0.32, r: 0.56, detail: 0, sx: 1.12, sy: 0.74, sz: 0.92, ry: 1.7, seed: 4.2 },
    { x: -0.66, y: 0.12, z: -0.28, r: 0.44, detail: 0, sx: 1.08, sy: 0.68, sz: 1.05, ry: 2.8, seed: 7.4 },
  ];

  for (const rk of rocks) {
    const raw = sculptBoulderRock(rk.r, rk.detail, rk.seed, rk.sx, rk.sy, rk.sz);
    quat.setFromEuler(new THREE.Euler(0.08, rk.ry, -0.06));
    posV.set(rk.x, rk.y, rk.z);
    sclV.set(1, 1, 1);
    mat4.compose(posV, quat, sclV);

    parts.push(
      normalizeOrganicPart(raw, {
        matrix: mat4,
        faceted: true,
        colorFn: (_x, y, _z, _nx, ny) => {
          const baseLight = lerp(0.68, 1.06, clamp(ny * 0.5 + 0.5, 0, 1)) * lerp(0.86, 1.04, smoothstep(-0.2, 0.8, y));
          // Subtle moss green glaze on upward-facing top stone facets
          const moss = smoothstep(0.52, 0.88, ny) * 0.28;
          const r = lerp(baseLight, baseLight * 0.84, moss);
          const g = lerp(baseLight, baseLight * 1.08, moss);
          const b = lerp(baseLight, baseLight * 0.76, moss);
          return [r, g, b];
        },
      })
    );
    raw.dispose();
  }

  return finalizeMergedOrganic(parts);
}

// ---------------------------------------------------------------------------
// GPU Vertex-Shader Wind Sway (Three.js r170 safe #include <common> / <begin_vertex>)
// ---------------------------------------------------------------------------

function applyWindSway(material, windTimeUniform, opts = {}) {
  const {
    ampX = 0.085,
    ampZ = 0.06,
    freq = 1.4,
    heightStart = 1.0,
    heightScale = 0.16,
    gustAmp = 0.04,
  } = opts;

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = windTimeUniform;

    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      `#include <common>
      uniform float uWindTime;`
    );

    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      {
        float windMask = clamp((position.y - ${heightStart.toFixed(3)}) * ${heightScale.toFixed(3)}, 0.0, 1.0);
        windMask = windMask * windMask;
        vec2 windWorldXZ = vec2(0.0);
        #ifdef USE_INSTANCING
          windWorldXZ = instanceMatrix[3].xz;
        #endif
        float windPhase = uWindTime * ${freq.toFixed(3)} + windWorldXZ.x * 0.13 + windWorldXZ.y * 0.17;
        float windGust = sin(uWindTime * ${(freq * 0.51).toFixed(3)} + windWorldXZ.x * 0.055 - windWorldXZ.y * 0.068);
        transformed.x += (sin(windPhase) * ${ampX.toFixed(4)} + windGust * ${gustAmp.toFixed(4)}) * windMask;
        transformed.z += (cos(windPhase * 0.87 + 1.15) * ${ampZ.toFixed(4)} + windGust * ${(gustAmp * 0.72).toFixed(4)}) * windMask;
      }`
    );
  };

  material.customProgramCacheKey = () =>
    `konoha_foliage_wind_${ampX}_${ampZ}_${freq}_${heightStart}_${heightScale}`;
}

// ---------------------------------------------------------------------------
// Fast spatial hash grid for non-overlapping foliage spacing
// ---------------------------------------------------------------------------

class SpatialGrid {
  constructor(cellSize = 6.0) {
    this.cellSize = cellSize;
    this.cells = new Map();
  }

  _key(cx, cz) {
    return `${cx},${cz}`;
  }

  isTooClose(x, z, minDist) {
    const rCells = Math.ceil(minDist / this.cellSize);
    const cx = Math.floor(x / this.cellSize);
    const cz = Math.floor(z / this.cellSize);
    const minDistSq = minDist * minDist;

    for (let dx = -rCells; dx <= rCells; dx++) {
      for (let dz = -rCells; dz <= rCells; dz++) {
        const list = this.cells.get(this._key(cx + dx, cz + dz));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          const ddx = x - item.x;
          const ddz = z - item.z;
          const req = Math.max(minDist, item.r);
          if (ddx * ddx + ddz * ddz < Math.max(minDistSq, req * req)) {
            return true;
          }
        }
      }
    }
    return false;
  }

  insert(x, z, r = 0) {
    const cx = Math.floor(x / this.cellSize);
    const cz = Math.floor(z / this.cellSize);
    const key = this._key(cx, cz);
    let list = this.cells.get(key);
    if (!list) {
      list = [];
      this.cells.set(key, list);
    }
    list.push({ x, z, r });
  }
}

// ---------------------------------------------------------------------------
// Strict clearance validators (Hokage slots, Hero corridor, roads, canal, buildings)
// ---------------------------------------------------------------------------

function isInBridgeStreetClearance(x, z) {
  return x >= -16.5 && x <= 18.5 && z >= 62.0 && z <= 80.5;
}

function isInSouthCentralCorridor(x, z, halfWidth) {
  return z >= 62.0 && Math.abs(x) < halfWidth;
}

function isNearRoadOrCanalOrPlaza(x, z, radius = 1.6) {
  const offsets = [
    [0, 0],
    [radius, 0],
    [-radius, 0],
    [0, radius],
    [0, -radius],
  ];

  for (const [ox, oz] of offsets) {
    const px = x + ox;
    const pz = z + oz;
    if (isCanal(px, pz) || isRoadOrPlaza(px, pz)) return true;
    // Extra central plaza apron around Hokage Tower
    if (Math.hypot(px - STAGE_ANCHORS.plaza.x, pz - STAGE_ANCHORS.plaza.z) <= 19.8 + radius * 0.5) {
      return true;
    }
    // Keep main & side bridge approaches clear
    if (pz >= 40.5 && pz <= 65.5) {
      if (Math.abs(px) <= 7.2) return true;
      if (Math.abs(px + 58.0) <= 5.5) return true;
      if (Math.abs(px - 62.0) <= 5.5) return true;
    }
    // Keep Ichiraku Ramen front counter & avenue frontage clear
    if (px >= 4.2 && px <= 15.8 && pz >= 15.2 && pz <= 23.2) return true;
  }
  return false;
}

function isClearOfHouses(x, z, houseFootprints, margin) {
  for (let i = 0; i < houseFootprints.length; i++) {
    const h = houseFootprints[i];
    const hw = (h.width ?? 8.0) * 0.5 + margin;
    const hd = (h.depth ?? 6.5) * 0.5 + margin;
    if (Math.abs(x - h.x) < hw && Math.abs(z - h.z) < hd) {
      return false;
    }
  }
  return true;
}

/**
 * Interleaves items from multiple zone buckets proportionally so slicing the resulting array
 * at any fraction (e.g. 35% low, 65% medium, 100% high) preserves balanced coverage across all zones.
 */
function interleaveByZone(buckets) {
  const active = buckets
    .filter((b) => b.items.length > 0)
    .map((b) => ({
      zone: b.zone,
      items: b.items,
      index: 0,
      total: b.items.length,
    }));

  const out = [];
  const totalCount = active.reduce((sum, b) => sum + b.total, 0);

  for (let step = 0; step < totalCount; step++) {
    let best = null;
    let bestScore = Infinity;
    for (let i = 0; i < active.length; i++) {
      const b = active[i];
      if (b.index >= b.total) continue;
      // Next normalized completion fraction keeps every zone evenly represented at every slice
      const score = (b.index + 0.5) / b.total;
      if (score < bestScore) {
        bestScore = score;
        best = b;
      }
    }
    if (!best) break;
    out.push(best.items[best.index++]);
  }

  return out;
}

function pickPaletteColor(palette, rng, jitter = 0.04) {
  const base = new THREE.Color(palette[Math.floor(rng() * palette.length)]);
  const hsl = { h: 0, s: 0, l: 0 };
  base.getHSL(hsl);
  hsl.h = (hsl.h + (rng() - 0.5) * jitter * 0.5 + 1) % 1;
  hsl.s = clamp(hsl.s + (rng() - 0.5) * jitter * 1.4, 0.05, 0.9);
  hsl.l = clamp(hsl.l + (rng() - 0.5) * jitter * 1.2, 0.08, 0.85);
  base.setHSL(hsl.h, hsl.s, hsl.l);
  return base;
}

// ---------------------------------------------------------------------------
// Main exported Stage 5 foliage builder
// ---------------------------------------------------------------------------

const QUALITY_FRACTIONS = Object.freeze({
  low: 450 / 1300,
  medium: 850 / 1300,
  high: 1.0,
});

/**
 * Builds instanced Konoha forest, cliff crest pines, inner courtyard trees/shrubs,
 * and outer canal bank reeds/bushes/mossy boulders.
 *
 * @param {THREE.Scene} scene
 * @param {{ houseFootprints?: Array<Object>, quality?: 'low' | 'medium' | 'high' }} [options]
 */
export function createFoliage(scene, options = {}) {
  const { houseFootprints = [], quality = 'high' } = options;
  const rng = mulberry32(20260515);

  const foliageGroup = new THREE.Group();
  foliageGroup.name = 'KonohaFoliageRoot';

  // Shared GPU wind uniform (zero CPU matrix updates per frame)
  const uWindTime = { value: 0 };

  // Build 7 rich multi-part organic geometries
  const cedarTrunkGeo = buildCedarTrunkGeometry();
  const cedarCanopyGeo = buildCedarCanopyGeometry();
  const broadleafTrunkGeo = buildBroadleafTrunkGeometry();
  const broadleafCanopyGeo = buildBroadleafCanopyGeometry();
  const shrubGeo = buildWoodlandShrubGeometry();
  const reedGeo = buildShorelineReedsGeometry();
  const boulderGeo = buildMossyBoulderGeometry();

  // Materials (base color white so per-instance setColorAt + vertex AO multiply cleanly without over-darkening)
  const cedarTrunkMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.94,
    metalness: 0.0,
  });
  cedarTrunkMat.name = 'CedarTrunkMat';

  const cedarCanopyMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.9,
    metalness: 0.0,
  });
  cedarCanopyMat.name = 'CedarCanopyMat';
  applyWindSway(cedarCanopyMat, uWindTime, {
    ampX: 0.095,
    ampZ: 0.068,
    freq: 1.25,
    heightStart: 2.2,
    heightScale: 0.125,
    gustAmp: 0.048,
  });

  const broadleafTrunkMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.92,
    metalness: 0.0,
  });
  broadleafTrunkMat.name = 'BroadleafTrunkMat';

  const broadleafCanopyMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.88,
    metalness: 0.0,
  });
  broadleafCanopyMat.name = 'BroadleafCanopyMat';
  applyWindSway(broadleafCanopyMat, uWindTime, {
    ampX: 0.088,
    ampZ: 0.064,
    freq: 1.48,
    heightStart: 2.3,
    heightScale: 0.25,
    gustAmp: 0.042,
  });

  const shrubMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.91,
    metalness: 0.0,
  });
  shrubMat.name = 'WoodlandShrubMat';
  applyWindSway(shrubMat, uWindTime, {
    ampX: 0.045,
    ampZ: 0.036,
    freq: 1.75,
    heightStart: 0.12,
    heightScale: 0.82,
    gustAmp: 0.022,
  });

  const reedMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.86,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  reedMat.name = 'ShorelineReedMat';
  applyWindSway(reedMat, uWindTime, {
    ampX: 0.135,
    ampZ: 0.095,
    freq: 2.15,
    heightStart: 0.0,
    heightScale: 0.56,
    gustAmp: 0.065,
  });

  const boulderMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.95,
    metalness: 0.02,
  });
  boulderMat.name = 'MossyBoulderMat';

  // Calibrated natural palettes
  const PALETTES = {
    cedarTrunk: ['#4A382B', '#443327', '#513E30'],
    cedarCanopy: ['#2D4C32', '#325335', '#385B39', '#3E623D', '#2F5034'],
    broadleafTrunk: ['#584231', '#513D2D', '#604836'],
    broadleafCanopy: ['#4E773C', '#56803E', '#5E8641', '#668D45', '#52793E'],
    shrub: ['#3F6335', '#466B38', '#4F733B', '#587A40'],
    reed: ['#4F703E', '#5A7941', '#668245', '#728A48'],
    boulder: ['#5B6059', '#555C54', '#61675D', '#586255', '#656A61'],
  };

  // Spatial occupancy grids
  const treeGrid = new SpatialGrid(6.0);
  const shrubGrid = new SpatialGrid(3.5);
  const boulderGrid = new SpatialGrid(3.5);
  const reedGrid = new SpatialGrid(2.2);

  // Per-species, per-zone placement buckets (high target = 1,300 total logical foliage placements)
  const buckets = {
    cedars: { cliff: [], perimeter: [], courtyard: [], canal: [] },
    broadleaves: { cliff: [], perimeter: [], courtyard: [], canal: [] },
    shrubs: { cliff: [], perimeter: [], courtyard: [], canal: [] },
    reeds: { canal: [] },
    boulders: { cliff: [], perimeter: [], courtyard: [], canal: [] },
  };

  const makeEntry = (zone, x, y, z, sx, sy, sz, rx, ry, rz, color, trunkColor = null) => ({
    zone,
    x,
    y,
    z,
    sx,
    sy,
    sz,
    rx,
    ry,
    rz,
    color,
    trunkColor,
  });

  // =========================================================================
  // ZONE 1: Cliff Crest, Outer Amphitheater Flanks & Outer Cliff/Catwalk Bases
  // Targets: 130 cedars, 12 flank broadleaves, 75 shrubs, 45 mossy boulders
  // =========================================================================

  const cliffSampler = (x, z) => {
    const info = evaluateCliffPlateau(x, z);
    if (!info) return null;
    const outerY = getOuterTerrainHeight(x, z);
    return Math.max(info.y, outerY);
  };

  // 1A. Cliff Crest & Outer Flank Cedars (staying strictly behind Z=-71 across Hokage slots X:[-66,+66])
  let attempts = 0;
  while (buckets.cedars.cliff.length < 104 && attempts < 2200) {
    attempts++;
    const x = lerp(-186, 186, rng());
    const absX = Math.abs(x);
    const amphZ = getAmphitheaterOffsetZ(x);
    const startZ = -61.5 + amphZ;

    // Keep Hokage monument front face (|X| <= 66, Z > -65) 100% clear including crown radius
    const zMax = absX <= 66 ? -71.5 : startZ - 3.2;
    const zMin = absX <= 120 ? -146.0 : -154.0;
    if (zMax <= zMin + 4.0) continue;

    // Bias slightly toward visible cliff skyline crest (first ~45m behind rim)
    const u = Math.pow(rng(), 1.35);
    const z = lerp(zMax, zMin, u);

    const surf = sampleSurfaceWithSlope(x, z, cliffSampler, 1.5);
    if (!surf || surf.slope > 1.35) continue;
    if (treeGrid.isTooClose(x, z, 5.2)) continue;

    const sc = lerp(0.82, 1.32, rng());
    const sy = sc * lerp(0.92, 1.22, rng());
    // Embed firmly -0.75m to -1.15m below lowest neighbor rock point so zero trunks float
    const anchorY = surf.minY - lerp(0.65, 1.05, rng());

    buckets.cedars.cliff.push(
      makeEntry(
        'cliff',
        x,
        anchorY,
        z,
        sc,
        sy,
        sc * lerp(0.92, 1.08, rng()),
        (rng() - 0.5) * 0.08,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.08,
        pickPaletteColor(PALETTES.cedarCanopy, rng, 0.045),
        pickPaletteColor(PALETTES.cedarTrunk, rng, 0.03)
      )
    );
    treeGrid.insert(x, z, 4.6);
  }

  // 1B. Outer Cliff Base & Catwalk Footing Cedars (|X| in [68, 184], hugging getCliffSurfaceZ(x, 5.5))
  attempts = 0;
  while (buckets.cedars.cliff.length < 130 && attempts < 700) {
    attempts++;
    const side = rng() < 0.5 ? -1 : 1;
    const absX = lerp(68, 184, rng());
    const x = side * absX;
    const cliffToeZ = getCliffSurfaceZ(x, 5.5);
    const z = cliffToeZ + lerp(2.2, 6.2, rng());

    if (z > 35.0) continue;
    if (isNearRoadOrCanalOrPlaza(x, z, 2.8)) continue;
    if (!isClearOfHouses(x, z, houseFootprints, 3.3)) continue;
    if (treeGrid.isTooClose(x, z, 4.4)) continue;

    const y = getGroundSurfaceHeight(x, z);
    const sc = lerp(0.88, 1.26, rng());
    buckets.cedars.cliff.push(
      makeEntry(
        'cliff',
        x,
        y - 0.35,
        z,
        sc,
        sc * lerp(0.95, 1.18, rng()),
        sc,
        (rng() - 0.5) * 0.06,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.06,
        pickPaletteColor(PALETTES.cedarCanopy, rng, 0.04),
        pickPaletteColor(PALETTES.cedarTrunk, rng, 0.03)
      )
    );
    treeGrid.insert(x, z, 4.0);
  }

  // 1C. Lower Outer Flank Broadleaf Trees (tucked on tapering wooded amphitheater foothills |X| in [132, 186])
  attempts = 0;
  while (buckets.broadleaves.cliff.length < 12 && attempts < 450) {
    attempts++;
    const side = rng() < 0.5 ? -1 : 1;
    const x = side * lerp(132, 186, rng());
    const amphZ = getAmphitheaterOffsetZ(x);
    const startZ = -61.5 + amphZ;
    const z = lerp(startZ - 3.5, startZ - 36.0, rng());

    const surf = sampleSurfaceWithSlope(x, z, cliffSampler, 1.4);
    if (!surf || surf.slope > 1.05 || surf.y > 42.0) continue;
    if (treeGrid.isTooClose(x, z, 5.4)) continue;

    const sc = lerp(0.88, 1.2, rng());
    buckets.broadleaves.cliff.push(
      makeEntry(
        'cliff',
        x,
        surf.minY - 0.65,
        z,
        sc,
        sc * lerp(0.92, 1.1, rng()),
        sc,
        (rng() - 0.5) * 0.06,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.06,
        pickPaletteColor(PALETTES.broadleafCanopy, rng, 0.05),
        pickPaletteColor(PALETTES.broadleafTrunk, rng, 0.03)
      )
    );
    treeGrid.insert(x, z, 4.5);
  }

  // 1D. Hardy Cliff Crest, Flank & Catwalk-Base Shrubs (75)
  attempts = 0;
  while (buckets.shrubs.cliff.length < 75 && attempts < 1600) {
    attempts++;
    const onBase = buckets.shrubs.cliff.length >= 52;
    let x;
    let z;
    let anchorY;

    if (onBase) {
      const side = rng() < 0.5 ? -1 : 1;
      x = side * lerp(66, 182, rng());
      z = getCliffSurfaceZ(x, 5.2) + lerp(1.4, 5.2, rng());
      if (z > 36.0 || isNearRoadOrCanalOrPlaza(x, z, 1.8) || !isClearOfHouses(x, z, houseFootprints, 1.7)) {
        continue;
      }
      anchorY = getGroundSurfaceHeight(x, z) - 0.14;
    } else {
      x = lerp(-184, 184, rng());
      const absX = Math.abs(x);
      const startZ = -61.5 + getAmphitheaterOffsetZ(x);
      const zMax = absX <= 66 ? -68.0 : startZ - 2.0;
      const zMin = -135.0;
      if (zMax <= zMin + 3.0) continue;
      z = lerp(zMax, zMin, Math.pow(rng(), 1.5));
      const surf = sampleSurfaceWithSlope(x, z, cliffSampler, 1.0);
      if (!surf || surf.slope > 1.45) continue;
      anchorY = surf.minY - 0.35;
    }

    if (shrubGrid.isTooClose(x, z, 2.4)) continue;
    const sc = lerp(0.85, 1.55, rng());
    buckets.shrubs.cliff.push(
      makeEntry(
        'cliff',
        x,
        anchorY,
        z,
        sc,
        sc * lerp(0.8, 1.15, rng()),
        sc * lerp(0.85, 1.15, rng()),
        (rng() - 0.5) * 0.16,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.16,
        pickPaletteColor(PALETTES.shrub, rng, 0.05)
      )
    );
    shrubGrid.insert(x, z, 2.0);
  }

  // 1E. Cliff Base & Flank Mossy Boulders (45)
  attempts = 0;
  while (buckets.boulders.cliff.length < 45 && attempts < 1100) {
    attempts++;
    const onPlateau = buckets.boulders.cliff.length < 22;
    let x;
    let z;
    let anchorY;

    if (onPlateau) {
      x = lerp(-184, 184, rng());
      const absX = Math.abs(x);
      const startZ = -61.5 + getAmphitheaterOffsetZ(x);
      const zMax = absX <= 66 ? -67.5 : startZ - 2.0;
      z = lerp(zMax, -125.0, Math.pow(rng(), 1.5));
      const surf = sampleSurfaceWithSlope(x, z, cliffSampler, 1.0);
      if (!surf || surf.slope > 1.5) continue;
      anchorY = surf.minY - 0.28;
    } else {
      const side = rng() < 0.5 ? -1 : 1;
      x = side * lerp(65, 180, rng());
      z = getCliffSurfaceZ(x, 5.0) + lerp(1.0, 4.4, rng());
      if (z > 36.0 || isNearRoadOrCanalOrPlaza(x, z, 1.5) || !isClearOfHouses(x, z, houseFootprints, 1.6)) {
        continue;
      }
      anchorY = getGroundSurfaceHeight(x, z) - 0.18;
    }

    if (boulderGrid.isTooClose(x, z, 2.6)) continue;
    const sc = lerp(0.85, 1.85, rng());
    buckets.boulders.cliff.push(
      makeEntry(
        'cliff',
        x,
        anchorY,
        z,
        sc,
        sc * lerp(0.78, 1.12, rng()),
        sc * lerp(0.85, 1.15, rng()),
        (rng() - 0.5) * 0.18,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.18,
        pickPaletteColor(PALETTES.boulder, rng, 0.04)
      )
    );
    boulderGrid.insert(x, z, 2.1);
  }

  // =========================================================================
  // ZONE 2: Village Perimeter Forest (East/West/Rear) & South Bank Framing
  // Targets: 230 cedars, 82 broadleaves, 105 shrubs, 35 mossy boulders
  // =========================================================================

  const samplePerimeterSpot = (preferSouth = false, isShrubOrBoulder = false) => {
    const r = rng();
    let x;
    let z;

    if (preferSouth || r < 0.34) {
      // South-bank foreground framing lawn (Z: [66, 148], strictly preserving X: [-12.5, +12.5] corridor!)
      const side = rng() < 0.5 ? -1 : 1;
      const minAbsX = isShrubOrBoulder ? 14.0 : 16.8;
      x = side * lerp(minAbsX, 145.0, Math.pow(rng(), 0.9));
      z = lerp(66.5, 148.0, Math.pow(rng(), 0.92));
    } else if (r < 0.67) {
      // East forest belt (X: [110, 225])
      x = lerp(110.0, 225.0, Math.pow(rng(), 0.95));
      z = lerp(-46.0, 148.0, rng());
    } else {
      // West forest belt (X: [-225, -110])
      x = -lerp(110.0, 225.0, Math.pow(rng(), 0.95));
      z = lerp(-46.0, 148.0, rng());
    }

    // Stay clear of canal band (handled by Zone 4 bank vegetation)
    if (z >= 40.5 && z <= 65.5) return null;
    // Stay in front of forward-curving amphitheater cliff foot on outer flanks
    if (Math.abs(x) <= 194.0) {
      const flankFootZ = -51.6 + getAmphitheaterOffsetZ(x);
      if (z < flankFootZ + 3.8) return null;
    }
    // Strictly preserve Bridge Street foreground clearance & south central sightline corridor
    if (isInBridgeStreetClearance(x, z)) return null;
    if (isInSouthCentralCorridor(x, z, isShrubOrBoulder ? 13.6 : 16.4)) return null;
    if (isNearRoadOrCanalOrPlaza(x, z, isShrubOrBoulder ? 1.8 : 3.2)) return null;
    if (!isClearOfHouses(x, z, houseFootprints, isShrubOrBoulder ? 1.9 : 3.4)) return null;

    const surf = sampleSurfaceWithSlope(x, z, getGroundSurfaceHeight, 1.3);
    if (!surf || surf.y < 0.6 || surf.slope > 0.95) return null;
    return { x, z, y: surf.minY };
  };

  // 2A. Perimeter Cedars (230)
  attempts = 0;
  while (buckets.cedars.perimeter.length < 230 && attempts < 4500) {
    attempts++;
    const spot = samplePerimeterSpot(buckets.cedars.perimeter.length < 68, false);
    if (!spot) continue;
    const minSpace = Math.abs(spot.x) > 155 || spot.z > 115 ? 5.6 : 4.5;
    if (treeGrid.isTooClose(spot.x, spot.z, minSpace)) continue;

    // Taller stately forest cedars in outer belts, slightly tidier framing trees near south foreground
    const isNearSouth = spot.z >= 66 && spot.z <= 96 && Math.abs(spot.x) < 42;
    const sc = isNearSouth ? lerp(0.78, 1.05, rng()) : lerp(0.88, 1.42, rng());
    const sy = sc * lerp(0.95, 1.24, rng());

    buckets.cedars.perimeter.push(
      makeEntry(
        'perimeter',
        spot.x,
        spot.y - 0.35,
        spot.z,
        sc,
        sy,
        sc * lerp(0.92, 1.08, rng()),
        (rng() - 0.5) * 0.055,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.055,
        pickPaletteColor(PALETTES.cedarCanopy, rng, 0.045),
        pickPaletteColor(PALETTES.cedarTrunk, rng, 0.03)
      )
    );
    treeGrid.insert(spot.x, spot.z, minSpace * 0.85);
  }

  // 2B. Perimeter & South-Bank Framing Broadleaf Trees (82)
  attempts = 0;
  while (buckets.broadleaves.perimeter.length < 82 && attempts < 2200) {
    attempts++;
    const spot = samplePerimeterSpot(buckets.broadleaves.perimeter.length < 36, false);
    if (!spot) continue;
    if (treeGrid.isTooClose(spot.x, spot.z, 4.8)) continue;

    const sc = lerp(0.82, 1.24, rng());
    buckets.broadleaves.perimeter.push(
      makeEntry(
        'perimeter',
        spot.x,
        spot.y - 0.28,
        spot.z,
        sc,
        sc * lerp(0.9, 1.12, rng()),
        sc * lerp(0.92, 1.08, rng()),
        (rng() - 0.5) * 0.05,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.05,
        pickPaletteColor(PALETTES.broadleafCanopy, rng, 0.055),
        pickPaletteColor(PALETTES.broadleafTrunk, rng, 0.03)
      )
    );
    treeGrid.insert(spot.x, spot.z, 4.2);
  }

  // 2C. Perimeter Understory & South-Lawn Framing Shrubs (105)
  attempts = 0;
  while (buckets.shrubs.perimeter.length < 105 && attempts < 2400) {
    attempts++;
    const spot = samplePerimeterSpot(buckets.shrubs.perimeter.length < 44, true);
    if (!spot) continue;
    if (shrubGrid.isTooClose(spot.x, spot.z, 2.3)) continue;

    const sc = lerp(0.8, 1.55, rng());
    buckets.shrubs.perimeter.push(
      makeEntry(
        'perimeter',
        spot.x,
        spot.y - 0.12,
        spot.z,
        sc,
        sc * lerp(0.76, 1.14, rng()),
        sc * lerp(0.86, 1.14, rng()),
        (rng() - 0.5) * 0.1,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.1,
        pickPaletteColor(PALETTES.shrub, rng, 0.05)
      )
    );
    shrubGrid.insert(spot.x, spot.z, 1.9);
  }

  // 2D. Perimeter Forest Mossy Boulders (35)
  attempts = 0;
  while (buckets.boulders.perimeter.length < 35 && attempts < 1000) {
    attempts++;
    const spot = samplePerimeterSpot(buckets.boulders.perimeter.length < 14, true);
    if (!spot) continue;
    if (boulderGrid.isTooClose(spot.x, spot.z, 3.2)) continue;

    const sc = lerp(0.75, 1.55, rng());
    buckets.boulders.perimeter.push(
      makeEntry(
        'perimeter',
        spot.x,
        spot.y - 0.16,
        spot.z,
        sc,
        sc * lerp(0.72, 1.05, rng()),
        sc * lerp(0.85, 1.15, rng()),
        (rng() - 0.5) * 0.14,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.14,
        pickPaletteColor(PALETTES.boulder, rng, 0.04)
      )
    );
    boulderGrid.insert(spot.x, spot.z, 2.4);
  }

  // =========================================================================
  // ZONE 3: Inner Village Greenery (Courtyard Broadleaf Trees, Shrubs, Accent Cedars)
  // Targets: 64 broadleaves, 12 accent cedars, 60 shrubs, 10 garden boulders
  // =========================================================================

  const sampleCourtyardSpot = (isSmall) => {
    const x = lerp(-112.0, 112.0, rng());
    // Sample either north village (Z: [-47, 40]) or south village pockets (Z: [66, 90])
    const z = rng() < 0.78 ? lerp(-47.5, 40.2, rng()) : lerp(66.0, 90.0, rng());

    if (isInBridgeStreetClearance(x, z)) return null;
    if (isInSouthCentralCorridor(x, z, isSmall ? 13.8 : 16.5)) return null;
    if (isNearRoadOrCanalOrPlaza(x, z, isSmall ? 1.5 : 2.55)) return null;
    if (!isClearOfHouses(x, z, houseFootprints, isSmall ? 1.55 : 3.05)) return null;

    const y = getTerrainHeight(x, z);
    if (y < 1.5) return null;
    return { x, y, z };
  };

  // 3A. Courtyard Broadleaf Village Trees (64)
  attempts = 0;
  while (buckets.broadleaves.courtyard.length < 64 && attempts < 3600) {
    attempts++;
    const spot = sampleCourtyardSpot(false);
    if (!spot) continue;
    if (treeGrid.isTooClose(spot.x, spot.z, 4.4)) continue;

    // Compact picturesque courtyard proportions (fits neatly between roofs without swallowing streets)
    const sc = lerp(0.62, 0.94, rng());
    buckets.broadleaves.courtyard.push(
      makeEntry(
        'courtyard',
        spot.x,
        spot.y - 0.22,
        spot.z,
        sc,
        sc * lerp(0.88, 1.08, rng()),
        sc * lerp(0.92, 1.08, rng()),
        (rng() - 0.5) * 0.04,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.04,
        pickPaletteColor(PALETTES.broadleafCanopy, rng, 0.06),
        pickPaletteColor(PALETTES.broadleafTrunk, rng, 0.03)
      )
    );
    treeGrid.insert(spot.x, spot.z, 3.8);
  }

  // 3B. Inner-Outskirts Accent Cedars (12, tucked in wider edge pockets away from central avenue)
  attempts = 0;
  while (buckets.cedars.courtyard.length < 12 && attempts < 1400) {
    attempts++;
    const spot = sampleCourtyardSpot(false);
    if (!spot) continue;
    // Keep accent cedars outside central avenue sightline so roofs & Hokage Tower stay iconic
    if (Math.abs(spot.x) < 26.0 && spot.z > -25.0) continue;
    if (!isClearOfHouses(spot.x, spot.z, houseFootprints, 3.5)) continue;
    if (treeGrid.isTooClose(spot.x, spot.z, 5.2)) continue;

    const sc = lerp(0.72, 0.98, rng());
    buckets.cedars.courtyard.push(
      makeEntry(
        'courtyard',
        spot.x,
        spot.y - 0.28,
        spot.z,
        sc,
        sc * lerp(0.92, 1.12, rng()),
        sc,
        (rng() - 0.5) * 0.04,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.04,
        pickPaletteColor(PALETTES.cedarCanopy, rng, 0.04),
        pickPaletteColor(PALETTES.cedarTrunk, rng, 0.03)
      )
    );
    treeGrid.insert(spot.x, spot.z, 4.4);
  }

  // 3C. Inner Village Courtyard Shrubs / Bushes (60)
  attempts = 0;
  while (buckets.shrubs.courtyard.length < 60 && attempts < 2600) {
    attempts++;
    const spot = sampleCourtyardSpot(true);
    if (!spot) continue;
    if (shrubGrid.isTooClose(spot.x, spot.z, 2.0)) continue;

    const sc = lerp(0.62, 1.12, rng());
    buckets.shrubs.courtyard.push(
      makeEntry(
        'courtyard',
        spot.x,
        spot.y - 0.1,
        spot.z,
        sc,
        sc * lerp(0.75, 1.08, rng()),
        sc * lerp(0.88, 1.12, rng()),
        (rng() - 0.5) * 0.08,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.08,
        pickPaletteColor(PALETTES.shrub, rng, 0.05)
      )
    );
    shrubGrid.insert(spot.x, spot.z, 1.6);
  }

  // 3D. Small Courtyard Garden Mossy Boulders (10)
  attempts = 0;
  while (buckets.boulders.courtyard.length < 10 && attempts < 900) {
    attempts++;
    const spot = sampleCourtyardSpot(true);
    if (!spot) continue;
    if (boulderGrid.isTooClose(spot.x, spot.z, 3.0)) continue;

    const sc = lerp(0.55, 0.92, rng());
    buckets.boulders.courtyard.push(
      makeEntry(
        'courtyard',
        spot.x,
        spot.y - 0.14,
        spot.z,
        sc,
        sc * lerp(0.72, 0.98, rng()),
        sc,
        (rng() - 0.5) * 0.1,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.1,
        pickPaletteColor(PALETTES.boulder, rng, 0.04)
      )
    );
    boulderGrid.insert(spot.x, spot.z, 2.2);
  }

  // =========================================================================
  // ZONE 4: Mask Bare Outer Canal Grass Ramps & Stone Wall Ends (|X| in [132, 238])
  // Targets: 280 reeds, 70 mossy boulders, 60 bushes, 22 overhanging broadleaves, 8 cedars
  // =========================================================================

  // Helper: deterministic x distribution that front-loads stone wall ends (|X| ≈ 132–154)
  // before filling the full outer canal banks out to |X| = 238, ensuring even Low quality masks wall ends!
  const sampleCanalBankX = (index, wallEndQuota, maxAbsX = 238.0) => {
    const side = index % 2 === 0 ? 1 : -1;
    if (index < wallEndQuota) {
      return side * lerp(132.5, 154.0, rng());
    }
    return side * lerp(133.5, maxAbsX, rng());
  };

  // 4A. Shoreline Reeds (280 clumps hugging BOTH north Z≈43.4–45.6 & south Z≈60.4–62.6 waterlines)
  attempts = 0;
  while (buckets.reeds.canal.length < 280 && attempts < 2200) {
    attempts++;
    const idx = buckets.reeds.canal.length;
    const x = sampleCanalBankX(idx, 96, 238.0);
    const northBank = (idx >> 1) % 2 === 0;
    const absX = Math.abs(x);

    // Inside stone wall ends (132..140.2), hug water edge right in front of masonry wall;
    // outside stone walls (140.2..238), carpet the sloping shoreline waterline ramp!
    let z;
    let y;
    if (absX <= 140.4) {
      z = northBank ? lerp(44.2, 45.5, rng()) : lerp(60.5, 61.8, rng());
      y = lerp(-0.18, 0.04, rng());
    } else {
      z = northBank ? lerp(43.2, 45.6, rng()) : lerp(60.4, 62.8, rng());
      const rawY = getOuterTerrainHeight(x, z);
      y = clamp(rawY, -0.22, 1.35) - 0.08;
    }

    if (reedGrid.isTooClose(x, z, 0.95)) continue;

    const sc = lerp(0.78, 1.42, rng());
    buckets.reeds.canal.push(
      makeEntry(
        'canal',
        x,
        y,
        z,
        sc,
        sc * lerp(0.85, 1.28, rng()),
        sc,
        (rng() - 0.5) * 0.14,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.14,
        pickPaletteColor(PALETTES.reed, rng, 0.055)
      )
    );
    reedGrid.insert(x, z, 0.85);
  }

  // 4B. Canal Bank & Stone Wall-End Mossy Boulders (70)
  attempts = 0;
  while (buckets.boulders.canal.length < 70 && attempts < 1400) {
    attempts++;
    const idx = buckets.boulders.canal.length;
    const x = sampleCanalBankX(idx, 28, 236.0);
    const northBank = (idx >> 1) % 2 === 0;
    const absX = Math.abs(x);

    // Cluster boulders around stone wall ends (135..144) and along bare grass slopes
    const z = northBank
      ? absX <= 140.5
        ? lerp(42.2, 43.3, rng())
        : lerp(42.6, 44.8, rng())
      : absX <= 140.5
        ? lerp(62.7, 63.8, rng())
        : lerp(61.2, 63.4, rng());

    if (boulderGrid.isTooClose(x, z, 1.8)) continue;
    const y = absX <= 141.0 ? getTerrainHeight(x, northBank ? 43.0 : 63.0) : getOuterTerrainHeight(x, z);
    const sc = lerp(0.75, 1.65, rng());

    buckets.boulders.canal.push(
      makeEntry(
        'canal',
        x,
        y - 0.24,
        z,
        sc * lerp(0.95, 1.25, rng()),
        sc * lerp(0.72, 1.05, rng()),
        sc * lerp(0.9, 1.18, rng()),
        (rng() - 0.5) * 0.2,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.2,
        pickPaletteColor(PALETTES.boulder, rng, 0.05)
      )
    );
    boulderGrid.insert(x, z, 1.55);
  }

  // 4C. Canal Bank Low Bushes / Shrubs (60, draping over bare outer grass ramps & wall ends)
  attempts = 0;
  while (buckets.shrubs.canal.length < 60 && attempts < 1400) {
    attempts++;
    const idx = buckets.shrubs.canal.length;
    const x = sampleCanalBankX(idx, 24, 236.0);
    const northBank = (idx >> 1) % 2 === 0;
    const absX = Math.abs(x);

    const z = northBank
      ? absX <= 140.5
        ? lerp(41.2, 43.0, rng())
        : lerp(41.4, 44.2, rng())
      : absX <= 140.5
        ? lerp(63.0, 64.8, rng())
        : lerp(61.8, 64.6, rng());

    if (shrubGrid.isTooClose(x, z, 2.0)) continue;
    const y = absX <= 141.0 ? getTerrainHeight(x, northBank ? 42.6 : 63.4) : getOuterTerrainHeight(x, z);
    const sc = lerp(0.9, 1.62, rng());

    buckets.shrubs.canal.push(
      makeEntry(
        'canal',
        x,
        y - 0.2,
        z,
        sc,
        sc * lerp(0.78, 1.12, rng()),
        sc * lerp(0.9, 1.15, rng()),
        northBank ? 0.14 : -0.14, // Tilt subtly toward the water
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.12,
        pickPaletteColor(PALETTES.shrub, rng, 0.05)
      )
    );
    shrubGrid.insert(x, z, 1.75);
  }

  // 4D. Overhanging Bankside Broadleaf Trees (22, leaning softly over the outer canal edges)
  attempts = 0;
  while (buckets.broadleaves.canal.length < 22 && attempts < 800) {
    attempts++;
    const idx = buckets.broadleaves.canal.length;
    const x = sampleCanalBankX(idx, 10, 232.0);
    const northBank = (idx >> 1) % 2 === 0;
    const z = northBank ? lerp(39.4, 42.4, rng()) : lerp(63.6, 66.6, rng());

    if (treeGrid.isTooClose(x, z, 5.2)) continue;
    const y = getGroundSurfaceHeight(x, z);
    if (y < 0.8) continue;

    const sc = lerp(0.84, 1.24, rng());
    // Gentle natural lean toward the canal water (+Z for north bank, -Z for south bank)
    const leanX = northBank ? lerp(0.08, 0.17, rng()) : -lerp(0.08, 0.17, rng());

    buckets.broadleaves.canal.push(
      makeEntry(
        'canal',
        x,
        y - 0.36,
        z,
        sc,
        sc * lerp(0.9, 1.1, rng()),
        sc,
        leanX,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.06,
        pickPaletteColor(PALETTES.broadleafCanopy, rng, 0.055),
        pickPaletteColor(PALETTES.broadleafTrunk, rng, 0.03)
      )
    );
    treeGrid.insert(x, z, 4.4);
  }

  // 4E. Riverside Framing Cedars near outer canal banks (8)
  attempts = 0;
  while (buckets.cedars.canal.length < 8 && attempts < 400) {
    attempts++;
    const idx = buckets.cedars.canal.length;
    const x = sampleCanalBankX(idx, 4, 230.0);
    const northBank = (idx >> 1) % 2 === 0;
    const z = northBank ? lerp(37.5, 40.6, rng()) : lerp(65.4, 68.5, rng());

    if (treeGrid.isTooClose(x, z, 5.4)) continue;
    const y = getGroundSurfaceHeight(x, z);
    if (y < 1.2) continue;

    const sc = lerp(0.92, 1.28, rng());
    buckets.cedars.canal.push(
      makeEntry(
        'canal',
        x,
        y - 0.38,
        z,
        sc,
        sc * lerp(0.95, 1.18, rng()),
        sc,
        (rng() - 0.5) * 0.06,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.06,
        pickPaletteColor(PALETTES.cedarCanopy, rng, 0.04),
        pickPaletteColor(PALETTES.cedarTrunk, rng, 0.03)
      )
    );
    treeGrid.insert(x, z, 4.6);
  }

  // ---------------------------------------------------------------------------
  // Proportionally interleave every species across all 4 zones for balanced quality slicing
  // ---------------------------------------------------------------------------

  const ordered = {
    cedars: interleaveByZone([
      { zone: 'cliff', items: buckets.cedars.cliff },
      { zone: 'perimeter', items: buckets.cedars.perimeter },
      { zone: 'courtyard', items: buckets.cedars.courtyard },
      { zone: 'canal', items: buckets.cedars.canal },
    ]),
    broadleaves: interleaveByZone([
      { zone: 'cliff', items: buckets.broadleaves.cliff },
      { zone: 'perimeter', items: buckets.broadleaves.perimeter },
      { zone: 'courtyard', items: buckets.broadleaves.courtyard },
      { zone: 'canal', items: buckets.broadleaves.canal },
    ]),
    shrubs: interleaveByZone([
      { zone: 'cliff', items: buckets.shrubs.cliff },
      { zone: 'perimeter', items: buckets.shrubs.perimeter },
      { zone: 'courtyard', items: buckets.shrubs.courtyard },
      { zone: 'canal', items: buckets.shrubs.canal },
    ]),
    reeds: buckets.reeds.canal,
    boulders: interleaveByZone([
      { zone: 'cliff', items: buckets.boulders.cliff },
      { zone: 'perimeter', items: buckets.boulders.perimeter },
      { zone: 'courtyard', items: buckets.boulders.courtyard },
      { zone: 'canal', items: buckets.boulders.canal },
    ]),
  };

  // ---------------------------------------------------------------------------
  // Populate all 7 InstancedMeshes (7 draw calls total!)
  // ---------------------------------------------------------------------------

  const dummy = new THREE.Object3D();

  function populateInstancedMesh(name, geometry, material, items, opts = {}) {
    const { castShadow = true, receiveShadow = true, useTrunkColor = false } = opts;
    const capacity = Math.max(1, items.length);
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.name = name;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.frustumCulled = false; // Spans entire valley; avoids stale base-geometry frustum culling

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      dummy.position.set(it.x, it.y, it.z);
      dummy.rotation.set(it.rx, it.ry, it.rz);
      dummy.scale.set(it.sx, it.sy, it.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, useTrunkColor && it.trunkColor ? it.trunkColor : it.color);
    }

    mesh.count = items.length;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    foliageGroup.add(mesh);
    return mesh;
  }

  const meshes = {
    cedarTrunks: populateInstancedMesh('KonohaCedarTrunks', cedarTrunkGeo, cedarTrunkMat, ordered.cedars, {
      castShadow: true,
      receiveShadow: true,
      useTrunkColor: true,
    }),
    cedarCanopies: populateInstancedMesh('KonohaCedarCanopies', cedarCanopyGeo, cedarCanopyMat, ordered.cedars, {
      castShadow: true,
      receiveShadow: true,
    }),
    broadleafTrunks: populateInstancedMesh(
      'BroadleafTrunks',
      broadleafTrunkGeo,
      broadleafTrunkMat,
      ordered.broadleaves,
      {
        castShadow: true,
        receiveShadow: true,
        useTrunkColor: true,
      }
    ),
    broadleafCanopies: populateInstancedMesh(
      'BroadleafCanopies',
      broadleafCanopyGeo,
      broadleafCanopyMat,
      ordered.broadleaves,
      {
        castShadow: true,
        receiveShadow: true,
      }
    ),
    shrubs: populateInstancedMesh('WoodlandShrubs', shrubGeo, shrubMat, ordered.shrubs, {
      castShadow: true,
      receiveShadow: true,
    }),
    reeds: populateInstancedMesh('ShorelineReeds', reedGeo, reedMat, ordered.reeds, {
      castShadow: false,
      receiveShadow: true,
    }),
    boulders: populateInstancedMesh('MossyBoulders', boulderGeo, boulderMat, ordered.boulders, {
      castShadow: true,
      receiveShadow: true,
    }),
  };

  scene.add(foliageGroup);

  // ---------------------------------------------------------------------------
  // Runtime quality scaling & telemetry
  // ---------------------------------------------------------------------------

  let currentQuality = 'high';
  let activeCounts = {
    cedars: ordered.cedars.length,
    broadleaves: ordered.broadleaves.length,
    shrubs: ordered.shrubs.length,
    reeds: ordered.reeds.length,
    boulders: ordered.boulders.length,
  };

  function computeCountsForLevel(level) {
    const key = typeof level === 'string' ? level.toLowerCase() : 'high';
    const frac = QUALITY_FRACTIONS[key] ?? 1.0;
    const scaleCount = (len) => (len === 0 ? 0 : Math.max(1, Math.min(len, Math.round(len * frac))));
    return {
      level: QUALITY_FRACTIONS[key] ? key : 'high',
      cedars: scaleCount(ordered.cedars.length),
      broadleaves: scaleCount(ordered.broadleaves.length),
      shrubs: scaleCount(ordered.shrubs.length),
      reeds: scaleCount(ordered.reeds.length),
      boulders: scaleCount(ordered.boulders.length),
    };
  }

  function setQuality(level) {
    const next = computeCountsForLevel(level);
    currentQuality = next.level;
    activeCounts = {
      cedars: next.cedars,
      broadleaves: next.broadleaves,
      shrubs: next.shrubs,
      reeds: next.reeds,
      boulders: next.boulders,
    };

    meshes.cedarTrunks.count = next.cedars;
    meshes.cedarCanopies.count = next.cedars;
    meshes.broadleafTrunks.count = next.broadleaves;
    meshes.broadleafCanopies.count = next.broadleaves;
    meshes.shrubs.count = next.shrubs;
    meshes.reeds.count = next.reeds;
    meshes.boulders.count = next.boulders;
  }

  setQuality(quality);

  function updateFoliage(elapsed) {
    uWindTime.value = elapsed;
  }

  function countZoneDistribution(counts) {
    const zones = { cliff: 0, perimeter: 0, courtyard: 0, canal: 0 };
    const tally = (arr, limit) => {
      for (let i = 0; i < limit && i < arr.length; i++) {
        const z = arr[i].zone;
        if (zones[z] !== undefined) zones[z] += 1;
      }
    };
    tally(ordered.cedars, counts.cedars);
    tally(ordered.broadleaves, counts.broadleaves);
    tally(ordered.shrubs, counts.shrubs);
    tally(ordered.reeds, counts.reeds);
    tally(ordered.boulders, counts.boulders);
    return zones;
  }

  function getStats() {
    const sumCounts = (c) => c.cedars + c.broadleaves + c.shrubs + c.reeds + c.boulders;
    const lowC = computeCountsForLevel('low');
    const medC = computeCountsForLevel('medium');
    const highC = computeCountsForLevel('high');
    const totalInstances = sumCounts(activeCounts);
    const totalMeshInstances =
      activeCounts.cedars * 2 +
      activeCounts.broadleaves * 2 +
      activeCounts.shrubs +
      activeCounts.reeds +
      activeCounts.boulders;

    return {
      quality: currentQuality,
      drawCalls: 7,
      totalInstances,
      totalMeshInstances,
      species: { ...activeCounts },
      zones: countZoneDistribution(activeCounts),
      tiers: {
        low: { totalInstances: sumCounts(lowC), species: { cedars: lowC.cedars, broadleaves: lowC.broadleaves, shrubs: lowC.shrubs, reeds: lowC.reeds, boulders: lowC.boulders } },
        medium: { totalInstances: sumCounts(medC), species: { cedars: medC.cedars, broadleaves: medC.broadleaves, shrubs: medC.shrubs, reeds: medC.reeds, boulders: medC.boulders } },
        high: { totalInstances: sumCounts(highC), species: { cedars: highC.cedars, broadleaves: highC.broadleaves, shrubs: highC.shrubs, reeds: highC.reeds, boulders: highC.boulders } },
      },
    };
  }

  return {
    foliageGroup,
    setQuality,
    updateFoliage,
    getStats,
  };
}
