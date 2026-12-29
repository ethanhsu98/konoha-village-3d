import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ensureUV1 } from './assets.js';
import { getFoliageCardTextures } from './proceduralTextures.js';
import { getDockPostPositions } from './bridge.js';
import {
  STAGE_ANCHORS,
  getTerrainHeight,
  getCliffSurfaceZ,
  getOuterCanalProfile,
  isCanal,
  isRoadOrPlaza,
} from './terrain.js';

/**
 * Stage 5B: Soft-realism instanced Konoha woodland, alpha-cutout leaf-card canopies,
 * denser south-bank & hillside forest belts, and 1-draw-call grounded Contact AO.
 * - 8 InstancedMesh draw calls total (Cedar trunks/leaf-card canopies, Broadleaf trunks/
 *   leaf-card canopies, Leafy woodland shrubs, Shoreline reeds, Mossy boulders, Contact AO)
 *   with ZERO external asset fetches.
 * - GPU vertex-shader wind sway via material.onBeforeCompile (zero CPU matrix updates/frame).
 * - Deterministic mulberry32 placement snapped cleanly to inner terrain, outer rolling
 *   woodland horizon, sandstone cliff plateau spires, and outer canal bank ramps.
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

  const canalProf = getOuterCanalProfile(x);
  const inCanalBand = smoothBox(
    z,
    canalProf.centerZ - canalProf.halfWidth + 0.55,
    canalProf.centerZ + canalProf.halfWidth - 0.55,
    2.3
  );
  const canalOuterFade = 1.0 - smoothstep(232.0, 272.0, Math.abs(x));
  const canalMask = inCanalBand * canalOuterFade;

  const roll =
    (0.45 + 0.55 * fbm2D(x * 0.0095 + 5.2, z * 0.0095 - 3.4, 3)) * 22.0 +
    fbm2D(x * 0.026, z * 0.026, 2) * 3.8;

  let y = perimeterY + flushOffset + hillRise * roll * (1.0 - canalMask);
  if (canalMask > 0.001) {
    const troughY = Math.abs(x) <= 142.0 ? -2.2 : lerp(-1.65, -0.95, canalProf.bendT);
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
// 1. Konoha Cedar / Pine Geometries (Trunk + 19 Drooping Alpha-Leaf Branch Cards)
// ---------------------------------------------------------------------------

/**
 * Builds a subtly cambered 2x2 subdivided leaf card (8 triangles) so alpha foliage
 * boughs and leaf clusters have organic 3D curvature from every viewing angle.
 * Anchor is at bottom-center (0, 0, 0) when pivotBottom=true, else centered (0, 0, 0).
 */
function buildCurvedLeafCard(width, height, droopZ = 0.0, archY = 0.0, pivotBottom = false) {
  const geo = new THREE.PlaneGeometry(width, height, 2, 2);
  if (pivotBottom) {
    geo.translate(0, height * 0.5, 0);
  }
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const nx = x / Math.max(0.001, width * 0.5); // -1..1
    const ny = pivotBottom ? y / Math.max(0.001, height) : (y / Math.max(0.001, height * 0.5)); // 0..1 or -1..1

    // Gentle V-fold / cup camber across width + longitudinal arch/droop along length
    const foldZ = (1.0 - nx * nx) * archY - (pivotBottom ? ny * ny * droopZ : (1.0 - ny * ny) * droopZ);
    pos.setXYZ(i, x, y, foldZ);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Normalizes a leaf-card BufferGeometry, transforms it into tree-local space, blends
 * its vertex normals smoothly toward a spherical crown normal (soft sunlit foliage
 * shading without harsh card seams), and bakes per-vertex crown AO + sun lift.
 */
function buildCrownLeafCardPart(cardGeo, matrix, crownCenter, colorFn) {
  const g = cardGeo.index ? cardGeo.toNonIndexed() : cardGeo.clone();
  g.applyMatrix4(matrix);

  for (const attrName of Object.keys(g.attributes)) {
    if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
      g.deleteAttribute(attrName);
    }
  }
  g.computeVertexNormals();
  ensureUV1(g);

  const pos = g.attributes.position;
  const norm = g.attributes.normal;
  const count = pos.count;
  const colors = new Float32Array(count * 3);
  const tmpSphere = new THREE.Vector3();
  const tmpFace = new THREE.Vector3();

  for (let i = 0; i < count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);

    tmpSphere.set(vx - crownCenter.x, (vy - crownCenter.y) * 0.85 + 0.55, vz - crownCenter.z).normalize();
    tmpFace.set(norm.getX(i), norm.getY(i), norm.getZ(i)).normalize();
    // Flip face normal to agree with outward hemisphere before blending
    if (tmpFace.dot(tmpSphere) < 0) tmpFace.negate();
    tmpFace.lerp(tmpSphere, 0.78).normalize();
    norm.setXYZ(i, tmpFace.x, tmpFace.y, tmpFace.z);

    const [r, gr, b] = colorFn(vx, vy, vz, tmpFace.x, tmpFace.y, tmpFace.z);
    colors[i * 3] = r;
    colors[i * 3 + 1] = gr;
    colors[i * 3 + 2] = b;
  }

  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

function buildCedarTrunkGeometry() {
  const parts = [];
  const mat4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const posV = new THREE.Vector3();
  const sclV = new THREE.Vector3();

  // Slightly curved tapered trunk with flared root skirt extending -1.2m below y=0 up to y=8.2m
  const totalH = 9.4;
  const yMin = -1.2;
  const cyl = new THREE.CylinderGeometry(0.085, 0.44, totalH, 7, 8, false);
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
    vx += Math.sin(t * Math.PI) * 0.11;
    vz += Math.sin(t * Math.PI * 1.4 + 0.6) * 0.07;

    p.setXYZ(i, vx, vy, vz);
  }

  parts.push(
    normalizeOrganicPart(cyl, {
      faceted: true,
      colorFn: (_x, y) => {
        const baseShade = lerp(0.68, 1.02, smoothstep(-0.6, 1.8, y));
        const canopyAO = lerp(1.0, 0.58, smoothstep(2.6, 7.2, y));
        const v = baseShade * canopyAO;
        return [v, v * 0.97, v * 0.94];
      },
    })
  );
  cyl.dispose();

  // 4 short woody lower branch stubs peeking authentically under the lowest pine boughs
  const stubs = [
    { y: 2.1, ry: 0.4, rz: 1.08, len: 1.0, r: 0.085 },
    { y: 2.6, ry: 2.35, rz: 1.14, len: 0.92, r: 0.075 },
    { y: 3.15, ry: 4.35, rz: 1.05, len: 0.85, r: 0.07 },
    { y: 4.2, ry: 1.25, rz: 1.12, len: 0.78, r: 0.06 },
  ];
  for (const s of stubs) {
    const stubGeo = new THREE.CylinderGeometry(s.r * 0.42, s.r, s.len, 5, 1);
    stubGeo.translate(0, s.len * 0.45, 0);
    quat.setFromEuler(new THREE.Euler(0, s.ry, s.rz));
    posV.set(0, s.y, 0);
    sclV.set(1, 1, 1);
    mat4.compose(posV, quat, sclV);
    parts.push(
      normalizeOrganicPart(stubGeo, {
        matrix: mat4,
        faceted: true,
        colorFn: () => [0.74, 0.71, 0.68],
      })
    );
    stubGeo.dispose();
  }

  return finalizeMergedOrganic(parts);
}

/**
 * Builds an organic tiered Konoha cedar/pine canopy from 19 drooping crossed alpha-leaf
 * branch cards (zero solid cones), allowing soft sky & sunlight to filter through boughs.
 */
function buildCedarCanopyGeometry() {
  const parts = [];
  const mat4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const posV = new THREE.Vector3();
  const sclV = new THREE.Vector3(1, 1, 1);
  const crownCenter = new THREE.Vector3(0, 5.4, 0);

  // 4 radiating drooping bough tiers (5 + 5 + 4 + 3 = 17 cards)
  const tiers = [
    { y: 2.95, count: 5, cardW: 3.35, cardL: 3.35, pitch: 1.18, droop: 0.44, arch: 0.28, yOffset: 0.25, rotOff: 0.15 },
    { y: 4.65, count: 5, cardW: 2.95, cardL: 2.95, pitch: 1.12, droop: 0.38, arch: 0.25, yOffset: 0.22, rotOff: 0.78 },
    { y: 6.30, count: 4, cardW: 2.50, cardL: 2.55, pitch: 1.02, droop: 0.32, arch: 0.22, yOffset: 0.18, rotOff: 0.42 },
    { y: 7.75, count: 3, cardW: 1.98, cardL: 2.15, pitch: 0.86, droop: 0.24, arch: 0.18, yOffset: 0.15, rotOff: 1.10 },
  ];

  const colorFn = (x, y, z, _nx, ny) => {
    const heightLift = lerp(0.76, 1.12, smoothstep(2.0, 9.8, y));
    const radialOut = smoothstep(0.3, 2.5, Math.hypot(x, z));
    const sunLift = clamp(ny * 0.5 + 0.5, 0, 1);
    const v = lerp(0.68, 1.12, sunLift * 0.55 + radialOut * 0.45) * heightLift;
    return [v * lerp(0.96, 1.03, sunLift), v * 1.01, v * 0.94];
  };

  for (let ti = 0; ti < tiers.length; ti++) {
    const t = tiers[ti];
    for (let bi = 0; bi < t.count; bi++) {
      const yaw = t.rotOff + (bi / t.count) * Math.PI * 2 + (((ti * 7 + bi * 13) % 11) - 5) * 0.045;
      const pitchJitter = (((ti * 5 + bi * 17) % 9) - 4) * 0.032;
      const rollJitter = (((ti * 11 + bi * 7) % 7) - 3) * 0.055;
      const yJitter = (((bi * 19 + ti * 3) % 7) - 3) * 0.08;

      const cardGeo = buildCurvedLeafCard(t.cardW, t.cardL, t.droop, t.arch, true);
      // Orient card outward from trunk (+Z local after pitch around X) and slightly drooping
      euler.set(t.pitch + pitchJitter, yaw, rollJitter, 'YXZ');
      quat.setFromEuler(euler);
      posV.set(Math.sin(yaw) * 0.14, t.y + yJitter, Math.cos(yaw) * 0.14);
      mat4.compose(posV, quat, sclV);

      parts.push(buildCrownLeafCardPart(cardGeo, mat4, crownCenter, colorFn));
      cardGeo.dispose();
    }
  }

  // Top crown leader spire: 2 crossed angled vertical pine-bough cards (total 19 cards)
  for (let ci = 0; ci < 2; ci++) {
    const cardGeo = buildCurvedLeafCard(1.75, 2.55, 0.12, 0.16, true);
    euler.set(0.08 * (ci === 0 ? 1 : -1), ci * Math.PI * 0.5 + 0.35, 0.06 * (ci === 0 ? -1 : 1), 'YXZ');
    quat.setFromEuler(euler);
    posV.set(0, 8.2, 0);
    mat4.compose(posV, quat, sclV);
    parts.push(buildCrownLeafCardPart(cardGeo, mat4, crownCenter, colorFn));
    cardGeo.dispose();
  }

  return finalizeMergedOrganic(parts);
}

// ---------------------------------------------------------------------------
// 2. Broadleaf Village / Courtyard Tree Geometries (Forked Trunk + 16 Leaf Cards)
// ---------------------------------------------------------------------------

function buildBroadleafTrunkGeometry() {
  const parts = [];
  const mat4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const posV = new THREE.Vector3();
  const sclV = new THREE.Vector3();

  // Tapered main trunk with buried root skirt (-0.95m to 2.65m)
  const trunkH = 3.6;
  const yMin = -0.95;
  const mainCyl = new THREE.CylinderGeometry(0.21, 0.38, trunkH, 7, 5, false);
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
    vx += Math.sin(t * Math.PI) * 0.11;
    vz -= Math.sin(t * Math.PI) * 0.07;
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

  // 4 primary/secondary forked limbs reaching cleanly into the airy leafy crown
  const branches = [
    { bx: 0.04, by: 2.1, bz: 0.0, rx: 0.46, ry: 0.35, rz: -0.44, rTop: 0.085, rBot: 0.17, len: 2.25 },
    { bx: -0.05, by: 2.2, bz: 0.04, rx: -0.40, ry: 2.35, rz: 0.48, rTop: 0.08, rBot: 0.16, len: 2.15 },
    { bx: 0.02, by: 2.28, bz: -0.04, rx: 0.30, ry: 4.35, rz: 0.38, rTop: 0.075, rBot: 0.15, len: 2.05 },
    { bx: 0.45, by: 2.95, bz: 0.38, rx: 0.25, ry: 1.2, rz: -0.58, rTop: 0.05, rBot: 0.10, len: 1.35 },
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
          const ao = lerp(0.95, 0.64, smoothstep(2.4, 4.3, y));
          return [ao, ao * 0.96, ao * 0.92];
        },
      })
    );
    bGeo.dispose();
  }

  return finalizeMergedOrganic(parts);
}

/**
 * Builds a soft billowing broadleaf canopy from 16 angled, gently cupped alpha leaf-cluster
 * cards (no solid spheres/balls), with outward-biased spherical normals so light filters softly.
 */
function buildBroadleafCanopyGeometry() {
  const parts = [];
  const mat4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const posV = new THREE.Vector3();
  const sclV = new THREE.Vector3(1, 1, 1);
  const crownCenter = new THREE.Vector3(0, 4.35, 0);

  // 16 organically distributed leaf-cluster cards covering lower skirt, mid ring, crossed core, and crown cap
  const cards = [
    // Lower billowing outer skirt (6 cards angled slightly outward/downward)
    { x: 1.55, y: 3.72, z: 0.52, w: 2.55, h: 2.35, rx: 0.58, ry: 1.22, rz: 0.22 },
    { x: -1.48, y: 3.78, z: 0.66, w: 2.58, h: 2.38, rx: 0.55, ry: -1.16, rz: -0.18 },
    { x: 0.35, y: 3.68, z: 1.58, w: 2.50, h: 2.28, rx: 0.62, ry: 0.22, rz: 0.14 },
    { x: -0.45, y: 3.65, z: -1.52, w: 2.48, h: 2.30, rx: 0.60, ry: 2.86, rz: -0.16 },
    { x: 1.32, y: 3.74, z: -1.10, w: 2.42, h: 2.24, rx: 0.56, ry: 2.22, rz: 0.20 },
    { x: -1.36, y: 3.70, z: -0.96, w: 2.45, h: 2.26, rx: 0.58, ry: -2.18, rz: -0.22 },
    // Mid-crown puff ring (5 cards angled upward to catch afternoon & sunset light)
    { x: 1.15, y: 4.78, z: 0.82, w: 2.52, h: 2.40, rx: -0.42, ry: 0.92, rz: 0.16 },
    { x: -1.18, y: 4.86, z: 0.72, w: 2.56, h: 2.42, rx: -0.40, ry: -0.98, rz: -0.14 },
    { x: 0.08, y: 4.72, z: -1.28, w: 2.46, h: 2.36, rx: -0.44, ry: 3.06, rz: 0.12 },
    { x: 1.12, y: 4.68, z: -0.78, w: 2.38, h: 2.28, rx: -0.38, ry: 2.14, rz: -0.18 },
    { x: -1.04, y: 4.74, z: -0.84, w: 2.42, h: 2.30, rx: -0.42, ry: -2.24, rz: 0.15 },
    // Crossed vertical volume core cards (3 cards filling silhouette cleanly from low Walk Mode angles)
    { x: 0.0, y: 4.42, z: 0.0, w: 3.10, h: 2.75, rx: 0.12, ry: 0.25, rz: 0.08 },
    { x: 0.05, y: 4.48, z: -0.04, w: 3.05, h: 2.70, rx: -0.10, ry: 1.30, rz: -0.06 },
    { x: -0.06, y: 4.45, z: 0.06, w: 2.95, h: 2.65, rx: 0.08, ry: 2.35, rz: 0.10 },
    // Sunlit crown dome cap cards (2 gently domed near-horizontal top canopies for Hero Aerial views)
    { x: 0.22, y: 5.56, z: 0.16, w: 2.85, h: 2.75, rx: -1.28, ry: 0.55, rz: 0.12 },
    { x: -0.26, y: 5.44, z: -0.22, w: 2.75, h: 2.65, rx: -1.32, ry: 2.15, rz: -0.14 },
  ];

  const colorFn = (x, y, z, _nx, ny) => {
    const heightFactor = smoothstep(2.8, 6.2, y);
    const normalFactor = clamp(ny * 0.5 + 0.5, 0, 1);
    const radialAO = smoothstep(0.45, 2.25, Math.hypot(x, y - 4.3, z));
    const shade = lerp(0.68, 1.14, clamp(heightFactor * 0.44 + normalFactor * 0.40 + radialAO * 0.22, 0, 1));
    const sunWarm = lerp(0.95, 1.05, normalFactor * heightFactor);
    return [shade * sunWarm, shade * 1.01, shade * 0.92];
  };

  for (const c of cards) {
    const cardGeo = buildCurvedLeafCard(c.w, c.h, 0.26, 0.22, false);
    euler.set(c.rx, c.ry, c.rz, 'YXZ');
    quat.setFromEuler(euler);
    posV.set(c.x, c.y, c.z);
    mat4.compose(posV, quat, sclV);
    parts.push(buildCrownLeafCardPart(cardGeo, mat4, crownCenter, colorFn));
    cardGeo.dispose();
  }

  return finalizeMergedOrganic(parts);
}

// ---------------------------------------------------------------------------
// 3. Low Woodland Shrub / Bush Geometry (7 Crossed Alpha Leaf-Cluster Cards)
// ---------------------------------------------------------------------------

function buildWoodlandShrubGeometry() {
  const parts = [];
  const mat4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const posV = new THREE.Vector3();
  const sclV = new THREE.Vector3(1, 1, 1);
  const crownCenter = new THREE.Vector3(0, 0.45, 0);

  const cards = [
    { x: 0.0, y: 0.52, z: 0.0, w: 1.75, h: 1.38, rx: 0.14, ry: 0.15, rz: 0.06 },
    { x: 0.04, y: 0.50, z: -0.02, w: 1.72, h: 1.35, rx: -0.12, ry: 1.22, rz: -0.08 },
    { x: -0.04, y: 0.48, z: 0.04, w: 1.68, h: 1.32, rx: 0.10, ry: 2.28, rz: 0.05 },
    { x: 0.48, y: 0.42, z: 0.26, w: 1.38, h: 1.12, rx: 0.48, ry: 0.85, rz: 0.12 },
    { x: -0.46, y: 0.44, z: 0.24, w: 1.36, h: 1.10, rx: 0.46, ry: -0.92, rz: -0.12 },
    { x: 0.04, y: 0.40, z: -0.46, w: 1.34, h: 1.08, rx: 0.50, ry: 3.05, rz: 0.08 },
    { x: 0.0, y: 0.78, z: 0.0, w: 1.65, h: 1.55, rx: -1.36, ry: 0.65, rz: 0.08 },
  ];

  const colorFn = (_x, y, _z, _nx, ny) => {
    const h = smoothstep(-0.05, 1.15, y);
    const up = clamp(ny * 0.5 + 0.5, 0, 1);
    const v = lerp(0.64, 1.12, h * 0.55 + up * 0.45);
    return [v * 0.99, v * 1.02, v * 0.92];
  };

  for (const c of cards) {
    const cardGeo = buildCurvedLeafCard(c.w, c.h, 0.18, 0.14, false);
    euler.set(c.rx, c.ry, c.rz, 'YXZ');
    quat.setFromEuler(euler);
    posV.set(c.x, c.y, c.z);
    mat4.compose(posV, quat, sclV);
    parts.push(buildCrownLeafCardPart(cardGeo, mat4, crownCenter, colorFn));
    cardGeo.dispose();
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

function isInOuterCurvedCanal(x, z, margin = 2.6) {
  if (Math.abs(x) > 266.0) return false;
  const prof = getOuterCanalProfile(x);
  return Math.abs(z - prof.centerZ) <= prof.halfWidth + margin;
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
    if (isCanal(px, pz) || isInOuterCurvedCanal(px, pz, 1.8)) return true;

    // On the south bank beyond z > 72, side connector strips have transitioned into narrow winding dirt footpaths,
    // so only block the paved bridgehead aprons & a narrow winding footpath center (allowing woodland to hug the trails!)
    if (pz > 72.2 && Math.abs(px) > 12.0) {
      // Keep narrow winding footpaths themselves passable while letting flanking trees & shrubs close in
      const t = clamp((pz - 68.2) / 28.3, 0, 1);
      const env = smoothstep(0.08, 0.42, t);
      const westPathX = -58.0 + (Math.sin(t * Math.PI * 1.15) * -3.2 + t * t * -6.2) * env;
      const eastPathX = 62.0 + (Math.sin(t * Math.PI * 1.2) * 3.1 + t * t * 6.0) * env;
      const trailClear = lerp(2.2, 0.9, t);
      if (pz <= 95.0 && (Math.abs(px - westPathX) < trailClear || Math.abs(px - eastPathX) < trailClear)) {
        return true;
      }
      continue;
    }

    if (isRoadOrPlaza(px, pz)) return true;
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
  low: 0.44,
  medium: 0.72,
  high: 1.0,
});

/**
 * Builds instanced Konoha forest with alpha-cutout leaf-card canopies, cliff crest pines,
 * denser south-bank & hillside woodland belts, inner courtyard greenery, outer canal bank
 * reeds/bushes/boulders, and 1-draw-call grounded Contact AO decals.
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

  // Procedural 512x512 alpha-cutout foliage textures + 256x256 radial Contact AO decal
  const { pineMap, broadleafMap, contactAOMap } = getFoliageCardTextures();

  // Build 7 rich multi-part organic geometries (alpha leaf-card canopies, trunks, reeds, boulders)
  const cedarTrunkGeo = buildCedarTrunkGeometry();
  const cedarCanopyGeo = buildCedarCanopyGeometry();
  const broadleafTrunkGeo = buildBroadleafTrunkGeometry();
  const broadleafCanopyGeo = buildBroadleafCanopyGeometry();
  const shrubGeo = buildWoodlandShrubGeometry();
  const reedGeo = buildShorelineReedsGeometry();
  const boulderGeo = buildMossyBoulderGeometry();

  // Materials (base color white so per-instance setColorAt + vertex AO + leaf texture multiply cleanly)
  const cedarTrunkMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.94,
    metalness: 0.0,
  });
  cedarTrunkMat.name = 'CedarTrunkMat';

  const cedarCanopyMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    map: pineMap,
    alphaTest: 0.42,
    side: THREE.DoubleSide,
    vertexColors: true,
    roughness: 0.85,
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
    map: broadleafMap,
    alphaTest: 0.42,
    side: THREE.DoubleSide,
    vertexColors: true,
    roughness: 0.85,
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
    map: broadleafMap,
    alphaTest: 0.42,
    side: THREE.DoubleSide,
    vertexColors: true,
    roughness: 0.86,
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

  // Calibrated natural palettes (Stage 5C softer, brighter sunlit olive/sage Konoha woodland balance)
  const PALETTES = {
    cedarTrunk: ['#4A382B', '#443327', '#513E30'],
    cedarCanopy: ['#35583A', '#3C6240', '#446B45', '#4C734B', '#395E3E'],
    broadleafTrunk: ['#584231', '#513D2D', '#604836'],
    broadleafCanopy: ['#4C753B', '#557E40', '#5E8744', '#6A9149', '#5A8147', '#668C4B', '#527B41'],
    shrub: ['#4C753B', '#547D40', '#5D8645', '#678E49', '#577E46'],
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
  // ZONE 2: Lush Mixed Woodland Forest Bowl (South-Bank Lawns, Outer Flanks & Hillsides)
  // Stage 5C: +70-85% denser mixed woodland with higher olive/sage broadleaf & mid-height
  // shrub ratio so bare flat grass fills into a bright, soft Konoha forest bowl.
  // Targets: 430 broadleaves, 450 cedars, 440 shrubs, 55 boulders (keeping X:[-12,+12] & SLOT 1-5 clear).
  // =========================================================================

  const samplePerimeterSpot = (preferSouth = false, isShrubOrBoulder = false) => {
    const r = rng();
    let x;
    let z;

    if (preferSouth || r < 0.48) {
      // Dense left/right south-bank framing lawns (|X| > 15, Z: [64.8, 178], strictly clear of X:[-12,+12])
      const side = rng() < 0.5 ? -1 : 1;
      const minAbsX = isShrubOrBoulder ? 13.5 : 15.2;
      x = side * lerp(minAbsX, 185.0, Math.pow(rng(), 1.12));
      z = lerp(64.8, 176.0, Math.pow(rng(), 1.06));
    } else if (r < 0.74) {
      // East village outskirts & rolling lower hillside skirt (X: [98, 255], Z: [-50, 176])
      x = lerp(98.0, 255.0, Math.pow(rng(), 0.90));
      z = lerp(-50.0, 176.0, rng());
    } else {
      // West village outskirts & rolling lower hillside skirt (X: [-255, -98], Z: [-50, 176])
      x = -lerp(98.0, 255.0, Math.pow(rng(), 0.90));
      z = lerp(-50.0, 176.0, rng());
    }

    // Stay clear of curved outer canal channel & inner stone promenades (handled by Zone 4 bank vegetation)
    if (isInOuterCurvedCanal(x, z, isShrubOrBoulder ? 2.2 : 3.2)) return null;
    if (Math.abs(x) <= 146.0 && z >= 40.5 && z <= 65.0) return null;
    // Stay in front of forward-curving amphitheater cliff foot on outer flanks
    if (Math.abs(x) <= 194.0) {
      const flankFootZ = -51.6 + getAmphitheaterOffsetZ(x);
      if (z < flankFootZ + 3.6) return null;
    }
    // Strictly preserve Bridge Street foreground clearance & south central sightline corridor (X: [-12, +12])
    if (isInBridgeStreetClearance(x, z)) return null;
    if (isInSouthCentralCorridor(x, z, isShrubOrBoulder ? 13.2 : 15.0)) return null;
    if (isNearRoadOrCanalOrPlaza(x, z, isShrubOrBoulder ? 1.65 : 2.75)) return null;
    if (!isClearOfHouses(x, z, houseFootprints, isShrubOrBoulder ? 1.7 : 3.0)) return null;

    const surf = sampleSurfaceWithSlope(x, z, getGroundSurfaceHeight, 1.3);
    if (!surf || surf.y < 0.6 || surf.slope > 1.02) return null;
    return { x, z, y: surf.minY };
  };

  // 2A. Dense Sunlit Olive/Sage Broadleaf Trees placed FIRST so they dominate south-bank & flank canopies (430)
  attempts = 0;
  while (buckets.broadleaves.perimeter.length < 430 && attempts < 11000) {
    attempts++;
    const spot = samplePerimeterSpot(buckets.broadleaves.perimeter.length < 235, false);
    if (!spot) continue;
    const minSpace = Math.abs(spot.x) > 165 || spot.z > 130 ? 4.1 : 3.35;
    if (treeGrid.isTooClose(spot.x, spot.z, minSpace)) continue;

    // Rich billowing canopy heights (6-13m) filling south-bank lawns & outer village flanks softly
    const isNearSouthAvenue = spot.z >= 64 && spot.z <= 102 && Math.abs(spot.x) < 42;
    const sc = isNearSouthAvenue ? lerp(0.86, 1.34, rng()) : lerp(0.92, 1.54, rng());
    buckets.broadleaves.perimeter.push(
      makeEntry(
        'perimeter',
        spot.x,
        spot.y - 0.28,
        spot.z,
        sc,
        sc * lerp(0.92, 1.22, rng()),
        sc * lerp(0.92, 1.08, rng()),
        (rng() - 0.5) * 0.055,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.055,
        pickPaletteColor(PALETTES.broadleafCanopy, rng, 0.065),
        pickPaletteColor(PALETTES.broadleafTrunk, rng, 0.03)
      )
    );
    treeGrid.insert(spot.x, spot.z, minSpace * 0.82);
  }

  // 2B. Mixed Perimeter & Hillside Cedars weaving vertical accents among broadleaves (450)
  attempts = 0;
  while (buckets.cedars.perimeter.length < 450 && attempts < 11000) {
    attempts++;
    const spot = samplePerimeterSpot(buckets.cedars.perimeter.length < 155, false);
    if (!spot) continue;
    const minSpace = Math.abs(spot.x) > 165 || spot.z > 130 ? 4.3 : 3.45;
    if (treeGrid.isTooClose(spot.x, spot.z, minSpace)) continue;

    // Varied natural woodland heights (6-16m on ~10.4m base cedar: sy ~0.60..1.54)
    const isNearSouthAvenue = spot.z >= 64 && spot.z <= 98 && Math.abs(spot.x) < 38;
    const sc = isNearSouthAvenue ? lerp(0.66, 1.08, rng()) : lerp(0.76, 1.44, rng());
    const sy = clamp(sc * lerp(0.88, 1.24, rng()), 0.60, 1.54);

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
        pickPaletteColor(PALETTES.cedarCanopy, rng, 0.05),
        pickPaletteColor(PALETTES.cedarTrunk, rng, 0.03)
      )
    );
    treeGrid.insert(spot.x, spot.z, minSpace * 0.82);
  }

  // 2C. Lush Mid-Height Understory & Footpath-Flanking Shrubs (440, filling open grass patches)
  attempts = 0;
  while (buckets.shrubs.perimeter.length < 440 && attempts < 9500) {
    attempts++;
    const spot = samplePerimeterSpot(buckets.shrubs.perimeter.length < 235, true);
    if (!spot) continue;
    if (shrubGrid.isTooClose(spot.x, spot.z, 1.75)) continue;

    const sc = lerp(0.95, 1.95, rng());
    buckets.shrubs.perimeter.push(
      makeEntry(
        'perimeter',
        spot.x,
        spot.y - 0.14,
        spot.z,
        sc,
        sc * lerp(0.82, 1.26, rng()),
        sc * lerp(0.88, 1.18, rng()),
        (rng() - 0.5) * 0.1,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.1,
        pickPaletteColor(PALETTES.shrub, rng, 0.06)
      )
    );
    shrubGrid.insert(spot.x, spot.z, 1.55);
  }

  // 2D. Perimeter Forest Mossy Boulders (55)
  attempts = 0;
  while (buckets.boulders.perimeter.length < 55 && attempts < 1400) {
    attempts++;
    const spot = samplePerimeterSpot(buckets.boulders.perimeter.length < 26, true);
    if (!spot) continue;
    if (boulderGrid.isTooClose(spot.x, spot.z, 3.0)) continue;

    const sc = lerp(0.75, 1.62, rng());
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
    boulderGrid.insert(spot.x, spot.z, 2.3);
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
  // ZONE 4: Curved Outer Canal Banks, Wall Ends & Far Canal Bend Disguise (|X| in [132, 260])
  // Stage 5C: Follows getOuterCanalProfile(x) as the canal gently curves & narrows behind
  // rocky boulders, shoreline reeds, bushes, overhanging broadleaves, and misty pines.
  // Targets: 360 reeds, 120 mossy boulders, 110 bushes, 52 overhanging broadleaves, 38 misty cedars
  // =========================================================================

  // Helper: front-loads both stone wall ends (132..154) AND far canal bends (202..258)
  // so every quality tier masks both transitions cleanly.
  const sampleCanalBankX = (index, wallEndQuota, bendQuota, maxAbsX = 258.0) => {
    const side = index % 2 === 0 ? 1 : -1;
    if (index < wallEndQuota) {
      return side * lerp(132.5, 154.0, rng());
    }
    if (index < wallEndQuota + bendQuota) {
      return side * lerp(196.0, maxAbsX, rng());
    }
    return side * lerp(134.0, maxAbsX, rng());
  };

  // 4A. Shoreline Reeds (360 clumps hugging the straight wall ends AND curved narrowing far banks)
  attempts = 0;
  while (buckets.reeds.canal.length < 360 && attempts < 3000) {
    attempts++;
    const idx = buckets.reeds.canal.length;
    const x = sampleCanalBankX(idx, 96, 110, 256.0);
    const northBank = (idx >> 1) % 2 === 0;
    const absX = Math.abs(x);
    const prof = getOuterCanalProfile(x);
    const northEdge = prof.centerZ - prof.halfWidth;
    const southEdge = prof.centerZ + prof.halfWidth;

    let z;
    let y;
    if (absX <= 140.4) {
      z = northBank ? lerp(44.2, 45.5, rng()) : lerp(60.5, 61.8, rng());
      y = lerp(-0.18, 0.04, rng());
    } else if (absX >= 232.0 && rng() < 0.45) {
      // Extra reed clusters right across the narrowing bend exit to break up any straight waterline
      z = lerp(northEdge - 0.6, southEdge + 0.6, rng());
      const rawY = getOuterTerrainHeight(x, z);
      y = clamp(rawY, -0.22, 0.9) - 0.08;
    } else {
      z = northBank ? lerp(northEdge - 0.8, northEdge + 1.5, rng()) : lerp(southEdge - 1.5, southEdge + 0.8, rng());
      const rawY = getOuterTerrainHeight(x, z);
      y = clamp(rawY, -0.22, 1.35) - 0.08;
    }

    if (reedGrid.isTooClose(x, z, 0.9)) continue;

    const sc = lerp(0.82, 1.48, rng());
    buckets.reeds.canal.push(
      makeEntry(
        'canal',
        x,
        y,
        z,
        sc,
        sc * lerp(0.88, 1.32, rng()),
        sc,
        (rng() - 0.5) * 0.14,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.14,
        pickPaletteColor(PALETTES.reed, rng, 0.055)
      )
    );
    reedGrid.insert(x, z, 0.82);
  }

  // 4B. Canal Bank, Wall-End & Far-Canal-Bend Mossy Boulders (120)
  attempts = 0;
  while (buckets.boulders.canal.length < 120 && attempts < 2400) {
    attempts++;
    const idx = buckets.boulders.canal.length;
    const x = sampleCanalBankX(idx, 28, 52, 258.0);
    const northBank = (idx >> 1) % 2 === 0;
    const absX = Math.abs(x);
    const prof = getOuterCanalProfile(x);
    const northEdge = prof.centerZ - prof.halfWidth;
    const southEdge = prof.centerZ + prof.halfWidth;

    let z;
    if (absX >= 224.0 && rng() < 0.42) {
      // Rocky boulder outcrops jutting into the far narrowing bend so water appears to curve behind stone
      z = lerp(northEdge - 1.8, southEdge + 1.8, rng());
    } else {
      z = northBank
        ? absX <= 140.5
          ? lerp(42.2, 43.3, rng())
          : lerp(northEdge - 1.6, northEdge + 0.9, rng())
        : absX <= 140.5
          ? lerp(62.7, 63.8, rng())
          : lerp(southEdge - 0.9, southEdge + 1.6, rng());
    }

    if (boulderGrid.isTooClose(x, z, 1.65)) continue;
    const rawY = absX <= 141.0 ? getTerrainHeight(x, northBank ? 43.0 : 63.0) : getOuterTerrainHeight(x, z);
    const y = Math.max(-0.35, rawY);
    const isFarBend = absX >= 205.0;
    const sc = isFarBend ? lerp(1.15, 2.35, rng()) : lerp(0.78, 1.68, rng());

    buckets.boulders.canal.push(
      makeEntry(
        'canal',
        x,
        y - 0.24,
        z,
        sc * lerp(0.95, 1.28, rng()),
        sc * lerp(0.75, 1.12, rng()),
        sc * lerp(0.9, 1.2, rng()),
        (rng() - 0.5) * 0.2,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.2,
        pickPaletteColor(PALETTES.boulder, rng, 0.05)
      )
    );
    boulderGrid.insert(x, z, 1.45);
  }

  // 4C. Canal Bank & Far-Bend Low Bushes / Shrubs (110)
  attempts = 0;
  while (buckets.shrubs.canal.length < 110 && attempts < 2400) {
    attempts++;
    const idx = buckets.shrubs.canal.length;
    const x = sampleCanalBankX(idx, 24, 48, 260.0);
    const northBank = (idx >> 1) % 2 === 0;
    const absX = Math.abs(x);
    const prof = getOuterCanalProfile(x);
    const northEdge = prof.centerZ - prof.halfWidth;
    const southEdge = prof.centerZ + prof.halfWidth;

    let z;
    if (absX >= 234.0 && rng() < 0.45) {
      z = lerp(northEdge - 2.2, southEdge + 2.2, rng());
    } else {
      z = northBank
        ? absX <= 140.5
          ? lerp(41.2, 43.0, rng())
          : lerp(northEdge - 2.8, northEdge + 0.4, rng())
        : absX <= 140.5
          ? lerp(63.0, 64.8, rng())
          : lerp(southEdge - 0.4, southEdge + 2.8, rng());
    }

    if (shrubGrid.isTooClose(x, z, 1.85)) continue;
    const rawY = absX <= 141.0 ? getTerrainHeight(x, northBank ? 42.6 : 63.4) : getOuterTerrainHeight(x, z);
    if (rawY < -0.15) continue;
    const sc = absX >= 205.0 ? lerp(1.15, 2.05, rng()) : lerp(0.95, 1.72, rng());

    buckets.shrubs.canal.push(
      makeEntry(
        'canal',
        x,
        rawY - 0.2,
        z,
        sc,
        sc * lerp(0.8, 1.18, rng()),
        sc * lerp(0.9, 1.16, rng()),
        northBank ? 0.14 : -0.14, // Tilt subtly toward the water
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.12,
        pickPaletteColor(PALETTES.shrub, rng, 0.055)
      )
    );
    shrubGrid.insert(x, z, 1.65);
  }

  // 4D. Overhanging Bankside & Far-Bend Broadleaf Trees (52, leaning softly over curved canal edges)
  attempts = 0;
  while (buckets.broadleaves.canal.length < 52 && attempts < 1600) {
    attempts++;
    const idx = buckets.broadleaves.canal.length;
    const x = sampleCanalBankX(idx, 12, 24, 260.0);
    const northBank = (idx >> 1) % 2 === 0;
    const absX = Math.abs(x);
    const prof = getOuterCanalProfile(x);
    const northEdge = prof.centerZ - prof.halfWidth;
    const southEdge = prof.centerZ + prof.halfWidth;

    const z =
      absX >= 238.0 && rng() < 0.45
        ? lerp(northEdge - 3.5, southEdge + 3.5, rng())
        : northBank
          ? lerp(northEdge - 4.6, northEdge - 1.4, rng())
          : lerp(southEdge + 1.4, southEdge + 4.6, rng());

    if (treeGrid.isTooClose(x, z, 4.2)) continue;
    const y = getGroundSurfaceHeight(x, z);
    if (y < 0.55) continue;

    const sc = absX >= 205.0 ? lerp(1.05, 1.52, rng()) : lerp(0.88, 1.32, rng());
    // Gentle natural lean toward the canal water (+Z for north bank, -Z for south bank)
    const leanX = northBank ? lerp(0.08, 0.17, rng()) : -lerp(0.08, 0.17, rng());

    buckets.broadleaves.canal.push(
      makeEntry(
        'canal',
        x,
        y - 0.36,
        z,
        sc,
        sc * lerp(0.92, 1.15, rng()),
        sc,
        leanX,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.06,
        pickPaletteColor(PALETTES.broadleafCanopy, rng, 0.06),
        pickPaletteColor(PALETTES.broadleafTrunk, rng, 0.03)
      )
    );
    treeGrid.insert(x, z, 3.8);
  }

  // 4E. Misty Riverside & Far-Bend Framing Cedars wrapping the curved canal valley exits (38)
  attempts = 0;
  while (buckets.cedars.canal.length < 38 && attempts < 1400) {
    attempts++;
    const idx = buckets.cedars.canal.length;
    const x = sampleCanalBankX(idx, 6, 24, 264.0);
    const northBank = (idx >> 1) % 2 === 0;
    const absX = Math.abs(x);
    const prof = getOuterCanalProfile(x);
    const northEdge = prof.centerZ - prof.halfWidth;
    const southEdge = prof.centerZ + prof.halfWidth;

    const z =
      absX >= 240.0 && rng() < 0.55
        ? lerp(northEdge - 4.5, southEdge + 4.5, rng())
        : northBank
          ? lerp(northEdge - 6.8, northEdge - 2.6, rng())
          : lerp(southEdge + 2.6, southEdge + 6.8, rng());

    if (treeGrid.isTooClose(x, z, 4.4)) continue;
    const y = getGroundSurfaceHeight(x, z);
    if (y < 0.65) continue;

    const sc = absX >= 205.0 ? lerp(1.02, 1.56, rng()) : lerp(0.92, 1.32, rng());
    buckets.cedars.canal.push(
      makeEntry(
        'canal',
        x,
        y - 0.38,
        z,
        sc,
        sc * lerp(0.96, 1.24, rng()),
        sc,
        (rng() - 0.5) * 0.06,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.06,
        pickPaletteColor(PALETTES.cedarCanopy, rng, 0.045),
        pickPaletteColor(PALETTES.cedarTrunk, rng, 0.03)
      )
    );
    treeGrid.insert(x, z, 4.0);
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

  // ---------------------------------------------------------------------------
  // Stage 5B: 1-draw-call Grounded Contact AO InstancedMesh
  // Soft radial dark decals (opacity 0.30, depthWrite: false, +0.03m offset)
  // beneath buildings, Hokage Tower base, dock mooring posts, and active ground trees.
  // ---------------------------------------------------------------------------

  const staticAOEntries = [];

  // 1. Hokage Tower plinth base AO
  staticAOEntries.push({
    x: STAGE_ANCHORS.hokageTower.x,
    y: STAGE_ANCHORS.plaza.y + 0.06,
    z: STAGE_ANCHORS.hokageTower.z,
    sx: 27.5,
    sz: 27.5,
    ry: 0,
  });

  // 2. All 112 village building footprints
  for (let i = 0; i < houseFootprints.length; i++) {
    const fp = houseFootprints[i];
    const baseY = typeof fp.y === 'number' ? fp.y : getTerrainHeight(fp.x, fp.z);
    staticAOEntries.push({
      x: fp.x,
      y: baseY + 0.035,
      z: fp.z,
      sx: (fp.width || 8.0) * 1.28,
      sz: (fp.depth || 6.5) * 1.28,
      ry: fp.rotY || 0,
    });
  }

  // 3. All wooden canal dock mooring posts (resting on quay platforms at Y = 0.28m)
  const dockPosts = getDockPostPositions();
  for (let i = 0; i < dockPosts.length; i++) {
    const dp = dockPosts[i];
    staticAOEntries.push({
      x: dp.x,
      y: dp.y + 0.03,
      z: dp.z,
      sx: dp.radius * 2.1,
      sz: dp.radius * 2.1,
      ry: 0,
    });
  }

  const maxAOCapacity = staticAOEntries.length + ordered.cedars.length + ordered.broadleaves.length;
  const aoGeo = new THREE.PlaneGeometry(1, 1);
  aoGeo.rotateX(-Math.PI / 2);
  const aoMat = new THREE.MeshBasicMaterial({
    map: contactAOMap,
    color: '#ffffff',
    transparent: true,
    opacity: 0.30,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  aoMat.name = 'GroundedContactAOMat';

  const contactAOMesh = new THREE.InstancedMesh(aoGeo, aoMat, Math.max(1, maxAOCapacity));
  contactAOMesh.name = 'GroundedContactAODecals';
  contactAOMesh.castShadow = false;
  contactAOMesh.receiveShadow = false;
  contactAOMesh.frustumCulled = false;
  contactAOMesh.renderOrder = 2;

  // Write static building/tower/dock-post AO matrices once at the front of the buffer
  for (let i = 0; i < staticAOEntries.length; i++) {
    const e = staticAOEntries[i];
    dummy.position.set(e.x, e.y, e.z);
    dummy.rotation.set(0, e.ry, 0);
    dummy.scale.set(e.sx, 1, e.sz);
    dummy.updateMatrix();
    contactAOMesh.setMatrixAt(i, dummy.matrix);
  }
  foliageGroup.add(contactAOMesh);

  function syncContactAOWithQuality(cedarLimit, broadleafLimit) {
    let cursor = staticAOEntries.length;

    for (let i = 0; i < cedarLimit; i++) {
      const it = ordered.cedars[i];
      // Skip steep cliff-crest rock trees so flat horizontal discs never protrude off rock faces
      if (it.zone === 'cliff') continue;
      const groundY = getGroundSurfaceHeight(it.x, it.z);
      if (groundY < 0.8) continue;
      const rad = it.sx * 5.6;
      dummy.position.set(it.x, groundY + 0.032, it.z);
      dummy.rotation.set(0, it.ry, 0);
      dummy.scale.set(rad, 1, rad);
      dummy.updateMatrix();
      contactAOMesh.setMatrixAt(cursor++, dummy.matrix);
    }

    for (let i = 0; i < broadleafLimit; i++) {
      const it = ordered.broadleaves[i];
      if (it.zone === 'cliff') continue;
      const groundY = getGroundSurfaceHeight(it.x, it.z);
      if (groundY < 0.8) continue;
      const rad = it.sx * 5.4;
      dummy.position.set(it.x, groundY + 0.032, it.z);
      dummy.rotation.set(0, it.ry, 0);
      dummy.scale.set(rad, 1, rad);
      dummy.updateMatrix();
      contactAOMesh.setMatrixAt(cursor++, dummy.matrix);
    }

    contactAOMesh.count = cursor;
    contactAOMesh.instanceMatrix.needsUpdate = true;
  }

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
    syncContactAOWithQuality(next.cedars, next.broadleaves);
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
      drawCalls: 8,
      contactAODecals: contactAOMesh.count,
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
