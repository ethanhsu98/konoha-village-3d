import * as THREE from 'three';
import { GeometryBatcher, createPBRMaterial, ensureUV1 } from './assets.js';
import {
  STAGE_ANCHORS,
  getTerrainHeight,
  isCanal,
  isRoadOrPlaza,
} from './terrain.js';

/**
 * Stage 3: Dense Procedural Japanese Village (~100–115 buildings across 5 archetypes),
 * Ichiraku Ramen east-avenue landmark, and batched street life (utility poles, catenary
 * power lines, instanced chochin lantern strings, shop banners, bunting, and market crates).
 */

// Calibrated Stage 2A/3 roof palette
const ROOF_SPECS = Object.freeze({
  teal: { color: '#3F766B', roughness: 0.62, metalness: 0.25 },
  terracotta: { color: '#9E4738', roughness: 0.8, metalness: 0.0 },
  charcoal: { color: '#3B4248', roughness: 0.75, metalness: 0.1 },
  ochre: { color: '#B89362', roughness: 0.82, metalness: 0.0 },
});
const ROOF_KEYS = ['teal', 'terracotta', 'charcoal', 'ochre'];

// Deterministic seeded PRNG (mulberry32)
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

// ---------------------------------------------------------------------------
// Strict clearance & AABB placement validator
// ---------------------------------------------------------------------------

/**
 * South-bank foreground clearance zone for the Bridge Street preset so no roof
 * intrudes into the lower-right/lower-left foreground of the bridge approach.
 */
function isInBridgeStreetClearance(x, z) {
  return x >= -16.0 && x <= 18.0 && z >= 62.0 && z <= 80.0;
}

function isFootprintValid(x, z, w, d, placedList, opts = {}) {
  const { allowIchirakuZone = false, minGap = 1.05 } = opts;
  const margin = 0.68; // Roof eave clearance
  const hx = w * 0.5 + margin;
  const hz = d * 0.5 + margin;

  // World & cliff-base bounds (keep clear of steep cliff toe at Z ≈ -51.6)
  if (x - hx < -118.0 || x + hx > 118.0 || z - hz < -48.5 || z + hz > 91.5) {
    return false;
  }

  // Sample 9 points (center, 4 corners, 4 edge midpoints) against roads, canal, plaza, and clearance zones
  const samples = [
    [0, 0],
    [-hx, -hz],
    [hx, -hz],
    [hx, hz],
    [-hx, hz],
    [0, -hz],
    [hx, 0],
    [0, hz],
    [-hx, 0],
  ];

  for (const [ox, oz] of samples) {
    const px = x + ox;
    const pz = z + oz;
    if (isCanal(px, pz) || isRoadOrPlaza(px, pz)) return false;
    if (isInBridgeStreetClearance(px, pz)) return false;
    // Extra clearance buffer around Hokage Tower central plaza
    if (Math.hypot(px - STAGE_ANCHORS.plaza.x, pz - STAGE_ANCHORS.plaza.z) <= 19.6) return false;
    // Reserve Ichiraku Ramen landmark slot unless placing Ichiraku itself
    if (!allowIchirakuZone && px >= 6.8 && px <= 15.2 && pz >= 16.0 && pz <= 22.8) return false;
  }

  // AABB non-overlap check against all already-placed footprints
  for (const other of placedList) {
    const overlapX = Math.abs(x - other.x) < (w + other.width) * 0.5 + minGap;
    const overlapZ = Math.abs(z - other.z) < (d + other.depth) * 0.5 + minGap;
    if (overlapX && overlapZ) return false;
  }

  return true;
}

/**
 * Picks a natural street-aligned facing angle (0, PI/2, PI, -PI/2) parallel to the
 * nearest road or canal axis so storefronts face streets authentically.
 */
function pickRoadAlignedRotation(x, z) {
  // Directly lining the central north-south main avenue
  if (Math.abs(x) < 17.5 && z > -6 && z < 41) {
    return x > 0 ? -Math.PI / 2 : Math.PI / 2;
  }
  // Directly lining the canal-front promenades
  if (z >= 30 && z < 42) return 0;        // Face south (+Z) toward north canal bank
  if (z > 64 && z <= 77) return Math.PI;  // Face north (-Z) toward south canal bank
  // Lining the east-west mid-village cross street (Z = 13)
  if (Math.abs(z - 13) < 10.5) {
    return z > 13 ? Math.PI : 0;
  }
  // Lining the west/east bridge connector streets (X = -58, X = +62)
  if (Math.abs(x + 58) < 11.5) return x > -58 ? -Math.PI / 2 : Math.PI / 2;
  if (Math.abs(x - 62) < 11.5) return x > 62 ? -Math.PI / 2 : Math.PI / 2;

  return z < 44 ? 0 : Math.PI;
}

// ---------------------------------------------------------------------------
// Shared building detail helpers (all baked into GeometryBatcher)
// ---------------------------------------------------------------------------

function buildGabledRoofGeo(width, depth, height, overhang = 0.65) {
  const hw = width * 0.5 + overhang;
  const hd = depth * 0.5 + overhang;
  const shape = new THREE.Shape();
  shape.moveTo(-hw, 0);
  shape.lineTo(hw, 0);
  shape.lineTo(0, height);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: hd * 2,
    bevelEnabled: false,
  });
  geo.translate(0, 0, -hd);
  geo.computeVertexNormals();
  return geo;
}

function addFramedWindow(parent, x, y, z, w, h, rotY, mats) {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.rotation.y = rotY;

  const push = (geo, mat, lx, ly, lz) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(lx, ly, lz);
    m.castShadow = false;
    m.receiveShadow = true;
    g.add(m);
  };

  // Recessed glass pane (identical in day/sunset; ~70% seeded rooms glow warm amber-gold at night)
  const glassMat = mats.pickWindowMat ? mats.pickWindowMat() : mats.window;
  push(new THREE.BoxGeometry(w, h, 0.12), glassMat, 0, 0, 0.01);
  // Cream (#DFD5C3) perimeter mullion frame & cross muntins
  push(new THREE.BoxGeometry(w + 0.14, 0.1, 0.18), mats.mullion, 0, h * 0.5 + 0.03, 0.03);
  push(new THREE.BoxGeometry(w + 0.14, 0.1, 0.18), mats.mullion, 0, -h * 0.5 - 0.03, 0.03);
  push(new THREE.BoxGeometry(0.1, h, 0.18), mats.mullion, -w * 0.5 - 0.02, 0, 0.03);
  push(new THREE.BoxGeometry(0.1, h, 0.18), mats.mullion, w * 0.5 + 0.02, 0, 0.03);
  push(new THREE.BoxGeometry(0.08, h, 0.18), mats.mullion, 0, 0, 0.04);
  if (w > 1.7) {
    push(new THREE.BoxGeometry(0.08, h, 0.18), mats.mullion, -w * 0.25, 0, 0.04);
    push(new THREE.BoxGeometry(0.08, h, 0.18), mats.mullion, w * 0.25, 0, 0.04);
  }
  push(new THREE.BoxGeometry(w, 0.08, 0.18), mats.mullion, 0, 0.05, 0.04);
  // Thin dark timber sill
  push(new THREE.BoxGeometry(w + 0.26, 0.1, 0.24), mats.timber, 0, -h * 0.5 - 0.1, 0.05);

  parent.add(g);
}

function addRafterEnds(parent, w, d, eaveY, timberMat) {
  const count = Math.max(4, Math.floor(d / 1.35));
  for (let i = 0; i <= count; i++) {
    const rz = THREE.MathUtils.lerp(-d * 0.46, d * 0.46, i / count);
    const beam = new THREE.Mesh(new THREE.BoxGeometry(w + 1.28, 0.14, 0.14), timberMat);
    beam.position.set(0, eaveY, rz);
    beam.castShadow = false;
    beam.receiveShadow = true;
    parent.add(beam);
  }
}

function addRidgeWithOrnaments(parent, ridgeY, length, timberMat, roofMat) {
  const ridge = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.28, length), timberMat);
  ridge.position.set(0, ridgeY, 0);
  parent.add(ridge);

  // Raised end ornaments (onigawara gable caps)
  for (const ez of [-length * 0.5 + 0.16, length * 0.5 - 0.16]) {
    const orn = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.48, 0.34), roofMat);
    orn.position.set(0, ridgeY + 0.16, ez);
    parent.add(orn);
  }
}

// ---------------------------------------------------------------------------
// 5 Japanese/Konoha Building Archetypes
// ---------------------------------------------------------------------------

function buildArchetypeTree(spec, mats) {
  const { archetype, x, y, z, w, d, rotY, roofKey, wallVariant } = spec;
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.rotation.y = rotY;

  const wallMat = wallVariant === 0 ? mats.wallA : mats.wallB;
  const roofMat = mats.roofs[roofKey];

  const addBox = (bw, bh, bd, mat, px, py, pz, rx = 0, cast = true, receive = true) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), mat);
    m.position.set(px, py, pz);
    m.rotation.x = rx;
    m.castShadow = cast;
    m.receiveShadow = receive;
    g.add(m);
    return m;
  };

  // Solid stone foundation skirt extending 1.0m below terrain Y so terraced slopes never float
  addBox(w + 0.14, 1.12, d + 0.14, mats.stone, 0, -0.42, 0);

  let totalH = 6.0;

  if (archetype === 'A') {
    // Archetype A — 2-Story Machiya Townhouse
    const storyH = 2.9;
    const bodyH = storyH * 2;
    addBox(w, bodyH, d, wallMat, 0, bodyH * 0.5, 0);

    // Dark timber corner posts & mid-floor structural band (#4A372B)
    for (const px of [-w * 0.5, w * 0.5]) {
      for (const pz of [-d * 0.5, d * 0.5]) {
        addBox(0.24, bodyH, 0.24, mats.timber, px, bodyH * 0.5, pz);
      }
    }
    addBox(w + 0.16, 0.22, d + 0.16, mats.timber, 0, storyH, 0);
    addBox(w + 0.16, 0.2, d + 0.16, mats.timber, 0, bodyH - 0.1, 0);

    // Ground-floor sloped awning (hisashi) on front (+Z)
    addBox(w + 0.55, 0.18, 1.25, roofMat, 0, storyH - 0.35, d * 0.5 + 0.48, 0.24);
    addBox(w + 0.55, 0.12, 0.14, mats.timber, 0, storyH - 0.54, d * 0.5 + 1.04);

    // Recessed mullioned windows on front (+Z) & back (-Z)
    const winW = Math.min(2.2, w * 0.32);
    for (const side of [-1, 1]) {
      const fz = side * (d * 0.5 + 0.02);
      const rY = side > 0 ? 0 : Math.PI;
      addFramedWindow(g, -w * 0.23, storyH + 1.48, fz, winW, 1.25, rY, mats);
      addFramedWindow(g, w * 0.23, storyH + 1.48, fz, winW, 1.25, rY, mats);
      addFramedWindow(g, 0, 1.45, fz, Math.min(2.8, w * 0.45), 1.35, rY, mats);
    }

    // Overhanging gabled roof + exposed rafter ends + raised ridge cap with end ornaments
    const roofH = 2.45;
    addRafterEnds(g, w, d, bodyH - 0.16, mats.timber);
    const roofGeo = buildGabledRoofGeo(w, d, roofH, 0.72);
    const roofMesh = new THREE.Mesh(roofGeo, roofMat);
    roofMesh.position.y = bodyH - 0.1;
    roofMesh.castShadow = true;
    roofMesh.receiveShadow = true;
    g.add(roofMesh);
    addRidgeWithOrnaments(g, bodyH + roofH - 0.06, d + 1.56, mats.timber, roofMat);
    totalH = bodyH + roofH;
  } else if (archetype === 'B') {
    // Archetype B — 3-Story Merchant Building with slatted balcony rail & shopfront fascia
    const storyH = 2.85;
    const bodyH = storyH * 3;
    const upperW = w * 0.92;
    const upperD = d * 0.9;

    // Ground & 2nd floor massing
    addBox(w, storyH * 2, d, wallMat, 0, storyH, 0);
    // Stepped 3rd floor
    addBox(upperW, storyH, upperD, wallMat, 0, storyH * 2 + storyH * 0.5, -d * 0.03);

    // Timber corner columns & horizontal story bands
    for (const px of [-w * 0.5, w * 0.5]) {
      for (const pz of [-d * 0.5, d * 0.5]) {
        addBox(0.26, storyH * 2, 0.26, mats.timber, px, storyH, pz);
      }
    }
    for (const px of [-upperW * 0.5, upperW * 0.5]) {
      for (const pz of [-upperD * 0.5, upperD * 0.5]) {
        addBox(0.22, storyH, 0.22, mats.timber, px, storyH * 2.5, pz - d * 0.03);
      }
    }
    addBox(w + 0.18, 0.22, d + 0.18, mats.timber, 0, storyH, 0);
    addBox(w + 0.18, 0.24, d + 0.18, mats.timber, 0, storyH * 2, 0);

    // Ground-floor shopfront fascia signband & sloped awning
    addBox(w * 0.88, 0.56, 0.22, mats.timber, 0, storyH - 0.36, d * 0.5 + 0.1);
    addBox(w + 0.6, 0.18, 1.35, roofMat, 0, storyH - 0.65, d * 0.5 + 0.56, 0.22);

    // Stepped mid-roof eave skirt around 2nd floor
    addBox(w + 0.95, 0.24, d + 0.95, roofMat, 0, storyH * 2 + 0.06, 0);

    // Upper-floor slatted timber balcony rail along front (+Z) at 3rd floor
    const balcZ = upperD * 0.5 + 0.42;
    const balcY = storyH * 2 + 0.16;
    addBox(upperW + 0.2, 0.16, 0.95, mats.timber, 0, balcY, balcZ - 0.32);
    addBox(upperW + 0.24, 0.11, 0.12, mats.timber, 0, balcY + 0.96, balcZ);
    addBox(upperW + 0.24, 0.08, 0.1, mats.timber, 0, balcY + 0.2, balcZ);
    const slatCount = Math.max(6, Math.floor(upperW / 0.72));
    for (let s = 0; s <= slatCount; s++) {
      const sx = THREE.MathUtils.lerp(-upperW * 0.48, upperW * 0.48, s / slatCount);
      addBox(0.08, 0.92, 0.08, mats.timber, sx, balcY + 0.48, balcZ, 0, false, true);
    }

    // Mullioned windows across all 3 stories
    const winW = Math.min(2.4, w * 0.34);
    for (const side of [-1, 1]) {
      const rY = side > 0 ? 0 : Math.PI;
      const fz = side * (d * 0.5 + 0.02);
      addFramedWindow(g, -w * 0.22, storyH + 1.45, fz, winW, 1.2, rY, mats);
      addFramedWindow(g, w * 0.22, storyH + 1.45, fz, winW, 1.2, rY, mats);
      const ufz = side * (upperD * 0.5 + 0.02) - d * 0.03;
      addFramedWindow(g, 0, storyH * 2 + 1.42, ufz, Math.min(3.0, upperW * 0.52), 1.25, rY, mats);
    }
    addFramedWindow(g, 0, 1.32, d * 0.5 + 0.02, Math.min(3.4, w * 0.55), 1.55, 0, mats);

    // Stepped hipped roof crown + ridge cap ornaments
    const roofH = 2.65;
    const hipGeo = new THREE.ConeGeometry(Math.SQRT1_2, roofH, 4);
    hipGeo.rotateY(Math.PI / 4);
    const hipRoof = new THREE.Mesh(hipGeo, roofMat);
    hipRoof.scale.set(upperW + 1.45, 1.0, upperD + 1.45);
    hipRoof.position.set(0, bodyH + roofH * 0.5 - 0.14, -d * 0.03);
    hipRoof.castShadow = true;
    hipRoof.receiveShadow = true;
    g.add(hipRoof);
    addRidgeWithOrnaments(g, bodyH + roofH - 0.18, Math.max(1.4, upperD * 0.35), mats.timber, roofMat);
    totalH = bodyH + roofH;
  } else if (archetype === 'C') {
    // Archetype C — 1-Story Low Workshop / Cottage
    const bodyH = 3.25;
    addBox(w, bodyH, d, wallMat, 0, bodyH * 0.5, 0);

    for (const px of [-w * 0.5, w * 0.5]) {
      for (const pz of [-d * 0.5, d * 0.5]) {
        addBox(0.24, bodyH, 0.24, mats.timber, px, bodyH * 0.5, pz);
      }
    }
    addBox(w + 0.16, 0.2, d + 0.16, mats.timber, 0, bodyH - 0.1, 0);

    // Sliding door (shoji/lattice) timber framing on front (+Z)
    const doorW = Math.min(3.8, w * 0.52);
    addBox(doorW + 0.24, 2.25, 0.14, mats.timber, 0, 1.15, d * 0.5 + 0.03);
    addBox(doorW, 2.05, 0.18, mats.pickWindowMat ? mats.pickWindowMat() : mats.window, 0, 1.12, d * 0.5 + 0.04, 0, false, false);
    for (let s = -2; s <= 2; s++) {
      addBox(0.08, 2.05, 0.22, mats.mullion, (s / 2.5) * (doorW * 0.5), 1.12, d * 0.5 + 0.05, 0, false, false);
    }
    addBox(doorW, 0.08, 0.22, mats.mullion, 0, 1.35, d * 0.5 + 0.05, 0, false, false);

    // Rear window
    addFramedWindow(g, 0, 1.6, -d * 0.5 - 0.02, Math.min(2.4, w * 0.36), 1.15, Math.PI, mats);

    // Broad overhanging hip roof with exposed rafter ends
    addRafterEnds(g, w, d, bodyH - 0.14, mats.timber);
    const roofH = 2.45;
    const hipGeo = new THREE.ConeGeometry(Math.SQRT1_2, roofH, 4);
    hipGeo.rotateY(Math.PI / 4);
    const hipRoof = new THREE.Mesh(hipGeo, roofMat);
    hipRoof.scale.set(w + 1.85, 1.0, d + 1.85);
    hipRoof.position.y = bodyH + roofH * 0.5 - 0.15;
    hipRoof.castShadow = true;
    hipRoof.receiveShadow = true;
    g.add(hipRoof);
    addRidgeWithOrnaments(g, bodyH + roofH - 0.2, Math.max(1.2, d * 0.3), mats.timber, roofMat);
    totalH = bodyH + roofH;
  } else if (archetype === 'D') {
    // Archetype D — Circular / Octagonal Konoha Pavilion Landmark
    const r = Math.min(w, d) * 0.45;
    const sides = spec.octagonal ? 8 : 20;
    const bodyH = spec.stories === 3 ? 8.2 : 5.8;

    const drum = new THREE.Mesh(new THREE.CylinderGeometry(r, r, bodyH, sides), wallMat);
    drum.position.y = bodyH * 0.5;
    drum.castShadow = true;
    drum.receiveShadow = true;
    g.add(drum);

    // Dark timber horizontal belt courses & upper gallery ring
    for (const by of [0.22, 2.9, bodyH - 0.18]) {
      const band = new THREE.Mesh(new THREE.CylinderGeometry(r + 0.1, r + 0.1, 0.22, sides), mats.timber);
      band.position.y = by;
      g.add(band);
    }

    // Wrap-around recessed mullioned windows on upper tier
    const wCount = 6;
    for (let i = 0; i < wCount; i++) {
      const ang = (i / wCount) * Math.PI * 2;
      addFramedWindow(
        g,
        Math.sin(ang) * (r + 0.02),
        bodyH - 1.55,
        Math.cos(ang) * (r + 0.02),
        1.25,
        1.2,
        ang,
        mats
      );
    }

    // Flared conical tiled roof (LatheGeometry wound bottom-to-top for outward sunlit normals)
    const coneH = 3.1;
    const eaveR = r + 1.25;
    const conePts = [
      new THREE.Vector2(r - 0.2, bodyH - 0.18),
      new THREE.Vector2(eaveR, bodyH - 0.16),
      new THREE.Vector2(eaveR * 0.94, bodyH + coneH * 0.15),
      new THREE.Vector2(eaveR * 0.55, bodyH + coneH * 0.56),
      new THREE.Vector2(0.42, bodyH + coneH),
      new THREE.Vector2(0.0, bodyH + coneH),
    ];
    const coneGeo = new THREE.LatheGeometry(conePts, sides === 8 ? 8 : 24);
    coneGeo.computeVertexNormals();
    const coneRoof = new THREE.Mesh(coneGeo, roofMat);
    coneRoof.castShadow = true;
    coneRoof.receiveShadow = true;
    g.add(coneRoof);

    // Small rooftop finial cap
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.55, 0.82, 12), mats.timber);
    cap.position.y = bodyH + coneH + 0.22;
    g.add(cap);
    const finial = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8), mats.metal);
    finial.position.y = bodyH + coneH + 0.72;
    g.add(finial);
    totalH = bodyH + coneH + 0.8;
  } else {
    // Archetype E — Traditional-Modern Utility Townhouse (stepped side wing + rooftop water tank/vents)
    const storyH = 2.9;
    const mainW = w * 0.72;
    const wingW = w * 0.3;
    const bodyH = storyH * 2;
    const mainX = -w * 0.14;
    const wingX = w * 0.35;

    // Main 2-story gabled core
    addBox(mainW, bodyH, d, wallMat, mainX, bodyH * 0.5, 0);
    addBox(mainW + 0.16, 0.22, d + 0.16, mats.timber, mainX, storyH, 0);
    for (const px of [mainX - mainW * 0.5, mainX + mainW * 0.5]) {
      for (const pz of [-d * 0.5, d * 0.5]) {
        addBox(0.22, bodyH, 0.22, mats.timber, px, bodyH * 0.5, pz);
      }
    }

    // Stepped flat-roofed utility side wing
    const wingH = storyH + 1.45;
    addBox(wingW, wingH, d * 0.86, wallMat, wingX, wingH * 0.5, -d * 0.05);
    addBox(wingW + 0.2, 0.26, d * 0.88 + 0.2, mats.timber, wingX, wingH + 0.08, -d * 0.05);

    // Galvanized cylindrical rooftop water tank on steel legs + utility vent box
    const tankY = wingH + 0.22;
    for (const lx of [-0.42, 0.42]) {
      for (const lz of [-0.42, 0.42]) {
        addBox(0.09, 0.75, 0.09, mats.metal, wingX + lx, tankY + 0.36, -d * 0.08 + lz, 0, false, true);
      }
    }
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.68, 0.68, 1.42, 14), mats.metal);
    tank.position.set(wingX, tankY + 1.32, -d * 0.08);
    tank.castShadow = true;
    tank.receiveShadow = true;
    g.add(tank);
    const tankCap = new THREE.Mesh(new THREE.ConeGeometry(0.72, 0.28, 14), mats.metal);
    tankCap.position.set(wingX, tankY + 2.15, -d * 0.08);
    g.add(tankCap);
    // Secondary rooftop utility vent box
    addBox(0.76, 0.55, 0.76, mats.metal, wingX, tankY + 0.3, d * 0.22, 0, false, true);

    // Mullioned windows on main facade
    for (const side of [-1, 1]) {
      const rY = side > 0 ? 0 : Math.PI;
      const fz = side * (d * 0.5 + 0.02);
      addFramedWindow(g, mainX, storyH + 1.45, fz, Math.min(2.5, mainW * 0.46), 1.25, rY, mats);
      addFramedWindow(g, mainX, 1.45, fz, Math.min(2.6, mainW * 0.48), 1.35, rY, mats);
    }

    // Main gabled roof + ridge ornaments
    const roofH = 2.25;
    const roofGeo = buildGabledRoofGeo(mainW, d, roofH, 0.62);
    const roofMesh = new THREE.Mesh(roofGeo, roofMat);
    roofMesh.position.set(mainX, bodyH - 0.1, 0);
    roofMesh.castShadow = true;
    roofMesh.receiveShadow = true;
    g.add(roofMesh);
    addRidgeWithOrnaments(g, bodyH + roofH - 0.06, d + 1.35, mats.timber, roofMat);
    // Offset ridge to mainX
    g.children[g.children.length - 1].position.x = mainX;
    g.children[g.children.length - 2].position.x = mainX;
    g.children[g.children.length - 3].position.x = mainX;
    totalH = bodyH + roofH;
  }

  return { mesh: g, totalHeight: totalH };
}

// ---------------------------------------------------------------------------
// Ichiraku Ramen East Main-Avenue Landmark
// ---------------------------------------------------------------------------

/**
 * Generates a crisp 512x512 procedural CanvasTexture for Ichiraku Ramen's white
 * hanging noren curtains reading "ラーメン 一楽" across 4 fabric panels.
 */
function makeIchirakuNorenTexture(size = 512) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  // Off-white woven cotton noren cloth
  ctx.fillStyle = '#F2ECE0';
  ctx.fillRect(0, 0, size, size);

  // Subtle horizontal cloth weave lines
  ctx.fillStyle = 'rgba(130, 118, 98, 0.08)';
  for (let y = 0; y < size; y += 8) {
    ctx.fillRect(0, y, size, 2);
  }

  // Dark vertical slit shadows separating the 4 hanging curtain panels
  const panels = 4;
  const pw = size / panels;
  for (let i = 1; i < panels; i++) {
    ctx.fillStyle = '#2B221B';
    ctx.fillRect(i * pw - 5, 42, 10, size - 42);
  }

  // Top crimson rod-pocket hem stripe
  ctx.fillStyle = '#9E372A';
  ctx.fillRect(0, 0, size, 36);

  // Bold "ラーメン 一楽" calligraphy across the 4 noren panels
  ctx.fillStyle = '#1E1B18';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // Panel 1-2: "ラ ー" & "メ ン" (upper/lower vertical or clean bold brush layout)
  ctx.font = 'bold 88px "Noto Sans CJK JP", "Hiragino Kaku Gothic ProN", "Yu Gothic", sans-serif';
  ctx.fillText('ラ', pw * 0.5, 165);
  ctx.fillText('ー', pw * 0.5, 315);
  ctx.fillText('メ', pw * 1.5, 165);
  ctx.fillText('ン', pw * 1.5, 315);

  // Panel 3-4: bold "一" and "楽" (signature Ichiraku kanji)
  ctx.font = 'bold 116px "Noto Serif CJK JP", "Hiragino Mincho ProN", "Yu Mincho", serif';
  ctx.fillText('一', pw * 2.5, 252);
  ctx.fillText('楽', pw * 3.5, 252);

  // Signature small vermilion hanko seal stamp on bottom-right corner
  ctx.fillStyle = '#B8362A';
  ctx.fillRect(size - 56, size - 88, 34, 52);
  ctx.strokeStyle = '#F2ECE0';
  ctx.lineWidth = 3;
  ctx.strokeRect(size - 52, size - 84, 26, 44);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Builds the Ichiraku Ramen landmark shop on the east side of the main avenue
 * (X = 10.6, Z = 19.2, facing west -X onto the main avenue):
 *  - Teal-green sloped corrugated awning (#3F766B)
 *  - Recessed warm-lit counter bar with 4 wooden stools
 *  - Crisp 512x512 procedural CanvasTexture white noren curtains ("ラーメン 一楽")
 *  - 2 small red/white hanging paper lanterns
 */
function buildIchirakuRamen(batcher, mats, lanternEmissiveMat) {
  const x = 10.6;
  const z = 19.2;
  const y = getTerrainHeight(x, z);
  const w = 5.6; // Width along frontage (Z axis when rotated -PI/2)
  const d = 5.2; // Depth away from avenue (X axis when rotated -PI/2)
  const rotY = -Math.PI / 2; // Front (+Z local) faces west (-X world) straight onto Main Avenue!
  const bodyH = 3.55;

  const raw = new THREE.Group();
  raw.position.set(x, y, z);
  raw.rotation.y = rotY;

  const addBox = (bw, bh, bd, mat, px, py, pz, rx = 0, cast = true, receive = true) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), mat);
    m.position.set(px, py, pz);
    m.rotation.x = rx;
    m.castShadow = cast;
    m.receiveShadow = receive;
    raw.add(m);
  };

  // Stone foundation skirt
  addBox(w + 0.16, 1.0, d + 0.16, mats.stone, 0, -0.38, 0);

  // Rear & side timber-framed plaster walls (leaving front recessed open counter alcove!)
  addBox(w, bodyH, d - 1.15, mats.wallA, 0, bodyH * 0.5, -0.58);
  addBox(0.32, bodyH, 1.3, mats.timber, -w * 0.5 + 0.16, bodyH * 0.5, d * 0.5 - 0.65);
  addBox(0.32, bodyH, 1.3, mats.timber, w * 0.5 - 0.16, bodyH * 0.5, d * 0.5 - 0.65);
  addBox(w, 0.55, 0.28, mats.timber, 0, bodyH - 0.28, d * 0.5 - 0.14);

  // Warm-lit recessed interior back wall behind the ramen counter
  const warmBackMat = new THREE.MeshStandardMaterial({
    color: '#F5DFB8',
    emissive: '#FFBA66',
    emissiveIntensity: 0.42,
    roughness: 0.85,
  });
  warmBackMat.name = 'IchirakuInteriorGlow';
  addBox(w - 0.72, bodyH - 0.6, 0.14, warmBackMat, 0, (bodyH - 0.4) * 0.5, d * 0.5 - 1.12, 0, false, false);

  // Wooden ramen serving counter bar & front apron
  const counterMat = mats.crate;
  addBox(w - 0.66, 0.14, 0.78, counterMat, 0, 1.06, d * 0.5 - 0.36);
  addBox(w - 0.72, 1.0, 0.14, mats.timber, 0, 0.5, d * 0.5 - 0.62);

  // 4 round wooden stools lined up neatly along the front counter
  for (let s = 0; s < 4; s++) {
    const sx = THREE.MathUtils.lerp(-1.65, 1.65, s / 3);
    const sz = d * 0.5 + 0.28;
    const seat = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.22, 0.1, 12), counterMat);
    seat.position.set(sx, 0.68, sz);
    seat.castShadow = true;
    raw.add(seat);
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 0.66, 8), mats.timber);
    leg.position.set(sx, 0.33, sz);
    raw.add(leg);
  }

  // Teal-green sloped corrugated roof & projecting front awning (#3F766B)
  const tealMat = mats.roofs.teal;
  addBox(w + 1.05, 0.24, d + 2.25, tealMat, 0, bodyH + 0.42, 0.52, 0.22);
  // Corrugated metal standing ribs across the teal awning
  for (let r = -6; r <= 6; r++) {
    addBox(0.11, 0.11, d + 2.28, tealMat, r * 0.48, bodyH + 0.56, 0.52, 0.22, false, true);
  }
  // Awning timber support struts
  for (const ax of [-w * 0.46, w * 0.46]) {
    addBox(0.16, 0.16, 1.5, mats.timber, ax, bodyH - 0.15, d * 0.5 + 0.55);
  }

  // 2 small red/white hanging paper lanterns (chochin) flanking the shopfront under the awning
  const ichirakuLanternPositions = [];
  for (const lx of [-w * 0.42, w * 0.42]) {
    const lz = d * 0.5 + 0.75;
    const ly = bodyH - 0.78;
    const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.45, 6), mats.timber);
    cord.position.set(lx, ly + 0.42, lz);
    raw.add(cord);

    const bulb = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.48, 12), lanternEmissiveMat);
    bulb.position.set(lx, ly, lz);
    raw.add(bulb);

    // Compute world position of each shopfront lantern (rotY = -PI/2 maps local (lx, ly, lz) -> world (-lz, ly, lx))
    ichirakuLanternPositions.push(new THREE.Vector3(x - lz, y + ly, z + lx));

    // Red top/bottom lantern bands & dark caps
    for (const dy of [-0.24, 0.24]) {
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.07, 12), mats.roofs.terracotta);
      cap.position.set(lx, ly + dy, lz);
      raw.add(cap);
    }
  }

  batcher.addObjectTree(raw, { disposeSources: true, namePrefix: 'IchirakuRamen' });

  // Standalone crisp 512x512 textured noren curtain mesh (1 draw call; softly backlit at night)
  const norenTex = makeIchirakuNorenTexture(512);
  const norenMat = new THREE.MeshStandardMaterial({
    map: norenTex,
    emissive: '#FFB96B',
    emissiveIntensity: 0.0,
    roughness: 0.9,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  norenMat.name = 'IchirakuNoren';

  const norenGeo = new THREE.PlaneGeometry(4.65, 1.32);
  ensureUV1(norenGeo);
  const norenMesh = new THREE.Mesh(norenGeo, norenMat);
  norenMesh.name = 'IchirakuNorenCurtains';
  norenMesh.rotation.y = rotY;
  // Position right along the front eave beam facing -X (west onto Main Avenue)
  norenMesh.position.set(x - (d * 0.5 + 0.05), y + bodyH - 1.05, z);
  norenMesh.castShadow = true;
  norenMesh.receiveShadow = true;

  return {
    norenMesh,
    ichirakuInteriorMat: warmBackMat,
    ichirakuNorenMat: norenMat,
    lanternPositions: ichirakuLanternPositions,
    footprint: {
      index: 0,
      name: 'IchirakuRamen',
      x,
      y,
      z,
      width: d,  // Rotated 90deg -> depth along X
      depth: w,  // Width along Z
      height: bodyH + 0.95,
      rotY,
      archetype: 'Ichiraku',
      roofColor: ROOF_SPECS.teal.color,
      colorKey: 'teal',
    },
  };
}

// ---------------------------------------------------------------------------
// Street Life: Utility Poles, Catenary Lines, Instanced Lanterns, Banners & Crates
// ---------------------------------------------------------------------------

function makeStreetHaloTexture(size = 128) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const cx = size * 0.5;
  const g = ctx.createRadialGradient(cx, cx, 3, cx, cx, cx - 2);
  g.addColorStop(0.0, 'rgba(255, 224, 148, 0.92)');
  g.addColorStop(0.35, 'rgba(255, 166, 70, 0.45)');
  g.addColorStop(0.7, 'rgba(255, 120, 36, 0.12)');
  g.addColorStop(1.0, 'rgba(255, 96, 20, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildStreetLife(batcher, mats, lanternEmissiveMat, extraLanternPositions = []) {
  const streetGroup = new THREE.Group();
  streetGroup.name = 'VillageStreetLife';

  const rawStatic = new THREE.Group();
  const addBox = (bw, bh, bd, mat, px, py, pz, ry = 0, cast = true) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), mat);
    m.position.set(px, py, pz);
    m.rotation.y = ry;
    m.castShadow = cast;
    m.receiveShadow = true;
    rawStatic.add(m);
  };

  const poleH = 8.4;
  const addUtilityPole = (px, pz, rotY = 0) => {
    const py = getTerrainHeight(px, pz);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, poleH, 8), mats.timber);
    pole.position.set(px, py + poleH * 0.5 - 0.2, pz);
    pole.castShadow = true;
    pole.receiveShadow = true;
    rawStatic.add(pole);

    // Upper & lower horizontal wooden crossbars + diagonal brace
    const topBarY = py + poleH - 0.75;
    const midBarY = py + poleH - 1.55;
    addBox(1.8, 0.14, 0.14, mats.timber, px, topBarY, pz, rotY);
    addBox(1.35, 0.12, 0.12, mats.timber, px, midBarY, pz, rotY);

    // Ceramic insulator pins on upper crossbar
    const cosR = Math.cos(rotY);
    const sinR = Math.sin(rotY);
    for (const ox of [-0.72, 0, 0.72]) {
      const ix = px + ox * cosR;
      const iz = pz - ox * sinR;
      const ins = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.18, 6), mats.mullion);
      ins.position.set(ix, topBarY + 0.14, iz);
      rawStatic.add(ins);
    }

    return {
      x: px,
      y: py,
      z: pz,
      topY: topBarY + 0.16,
      midY: midBarY + 0.08,
      lanternY: py + poleH - 2.15,
    };
  };

  // 1. Utility poles flanking the central main avenue (|X| = 5.35, clear of 9m roadway!)
  const avenueZs = [-2.0, 9.0, 20.5, 31.5, 40.4];
  const leftPoles = [];
  const rightPoles = [];

  for (const pz of avenueZs) {
    leftPoles.push(addUtilityPole(-5.35, pz, 0));
    rightPoles.push(addUtilityPole(5.35, pz, 0));
  }

  // Canal-edge utility poles along north promenade
  const canalWestPoles = [
    addUtilityPole(-22.0, 41.2, Math.PI / 2),
    addUtilityPole(-40.0, 41.2, Math.PI / 2),
  ];
  const canalEastPoles = [
    addUtilityPole(22.0, 41.2, Math.PI / 2),
    addUtilityPole(42.0, 41.2, Math.PI / 2),
  ];

  // 2. Gentle catenary sagging dark power lines (merged into 1 LineSegments draw call!)
  const wirePositions = [];
  const pushCatenary = (pA, pB, sag = 0.65, segments = 10) => {
    const mid = new THREE.Vector3().addVectors(pA, pB).multiplyScalar(0.5);
    mid.y -= sag;
    const curve = new THREE.QuadraticBezierCurve3(pA, mid, pB);
    const pts = curve.getPoints(segments);
    for (let i = 0; i < pts.length - 1; i++) {
      wirePositions.push(pts[i].x, pts[i].y, pts[i].z, pts[i + 1].x, pts[i + 1].y, pts[i + 1].z);
    }
  };

  // Longitudinal power lines running down both sides of Main Avenue (2 parallel wires per side)
  for (const row of [leftPoles, rightPoles]) {
    for (let i = 0; i < row.length - 1; i++) {
      const a = row[i];
      const b = row[i + 1];
      for (const ox of [-0.62, 0.62]) {
        pushCatenary(
          new THREE.Vector3(a.x + ox, a.topY, a.z),
          new THREE.Vector3(b.x + ox, b.topY, b.z),
          0.55,
          8
        );
      }
    }
  }
  // Connect north canal promenade poles into the bridge-end avenue poles
  pushCatenary(
    new THREE.Vector3(leftPoles[leftPoles.length - 1].x, leftPoles[leftPoles.length - 1].topY, leftPoles[leftPoles.length - 1].z),
    new THREE.Vector3(canalWestPoles[0].x, canalWestPoles[0].topY, canalWestPoles[0].z),
    0.7,
    8
  );
  pushCatenary(
    new THREE.Vector3(canalWestPoles[0].x, canalWestPoles[0].topY, canalWestPoles[0].z),
    new THREE.Vector3(canalWestPoles[1].x, canalWestPoles[1].topY, canalWestPoles[1].z),
    0.75,
    8
  );
  pushCatenary(
    new THREE.Vector3(rightPoles[rightPoles.length - 1].x, rightPoles[rightPoles.length - 1].topY, rightPoles[rightPoles.length - 1].z),
    new THREE.Vector3(canalEastPoles[0].x, canalEastPoles[0].topY, canalEastPoles[0].z),
    0.7,
    8
  );
  pushCatenary(
    new THREE.Vector3(canalEastPoles[0].x, canalEastPoles[0].topY, canalEastPoles[0].z),
    new THREE.Vector3(canalEastPoles[1].x, canalEastPoles[1].topY, canalEastPoles[1].z),
    0.75,
    8
  );

  // 3. Criss-crossing overhead lantern strings + InstancedMesh paper lanterns (chochin)
  const lanternTransforms = [];
  const buntingMats = [mats.bannerRed, mats.bannerNavy, mats.bannerGold, mats.mullion];

  const lanternSpans = [
    [leftPoles[4], rightPoles[4]], // Directly above the vermilion bridge north entrance (Z ≈ 40.4)
    [leftPoles[3], rightPoles[3]], // Mid-south avenue (Z ≈ 31.5)
    [leftPoles[3], rightPoles[2]], // Festive diagonal criss-cross
    [leftPoles[2], rightPoles[2]], // Beside Ichiraku Ramen (Z ≈ 20.5)
    [leftPoles[1], rightPoles[1]], // Mid-avenue cross street (Z ≈ 9.0)
    [leftPoles[0], rightPoles[0]], // Plaza gateway (Z ≈ -2.0)
  ];

  lanternSpans.forEach(([pL, pR], spanIdx) => {
    const start = new THREE.Vector3(pL.x, pL.lanternY, pL.z);
    const end = new THREE.Vector3(pR.x, pR.lanternY, pR.z);
    const sag = 0.72;
    pushCatenary(start, end, sag, 12);

    const mid = new THREE.Vector3().addVectors(start, end).multiplyScalar(0.5);
    mid.y -= sag;
    const curve = new THREE.QuadraticBezierCurve3(start, mid, end);

    // 7 warm amber/orange paper lanterns per crossing cable
    const count = 7;
    for (let i = 1; i <= count; i++) {
      const t = i / (count + 1);
      const pt = curve.getPoint(t);
      lanternTransforms.push({ x: pt.x, y: pt.y - 0.34, z: pt.z, warm: (i + spanIdx) % 3 !== 0 });
    }

    // Triangular festive bunting flags strung slightly above on alternating spans
    if (spanIdx % 2 === 0) {
      const bStart = new THREE.Vector3(pL.x, pL.midY, pL.z);
      const bEnd = new THREE.Vector3(pR.x, pR.midY, pR.z);
      pushCatenary(bStart, bEnd, 0.52, 10);
      const bMid = new THREE.Vector3().addVectors(bStart, bEnd).multiplyScalar(0.5);
      bMid.y -= 0.52;
      const bCurve = new THREE.QuadraticBezierCurve3(bStart, bMid, bEnd);
      for (let f = 1; f <= 8; f++) {
        const pt = bCurve.getPoint(f / 9);
        const flagMat = buntingMats[(f + spanIdx) % buntingMats.length];
        const flag = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.42, 3), flagMat);
        flag.position.set(pt.x, pt.y - 0.22, pt.z);
        flag.rotation.z = Math.PI;
        flag.castShadow = false;
        rawStatic.add(flag);
      }
    }
  });

  // 4. Vertical colorful shop cloth banners hanging from avenue poles (matching 00:32 mood)
  const bannerPoles = [
    { pole: leftPoles[4], side: 1, mat: mats.bannerNavy },
    { pole: rightPoles[4], side: -1, mat: mats.bannerRed },
    { pole: leftPoles[2], side: 1, mat: mats.bannerRed },
    { pole: rightPoles[1], side: -1, mat: mats.bannerNavy },
    { pole: leftPoles[0], side: 1, mat: mats.bannerGold },
    { pole: rightPoles[0], side: -1, mat: mats.bannerRed },
  ];
  for (const { pole, side, mat } of bannerPoles) {
    const bx = pole.x + side * 0.52;
    const by = pole.y + 4.05;
    addBox(0.95, 0.08, 0.08, mats.timber, pole.x + side * 0.46, by + 0.96, pole.z);
    addBox(0.72, 1.85, 0.06, mat, bx, by, pole.z, 0, true);
    // White circular crest emblem dot on banner
    const crest = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.32, 0.08), mats.mullion);
    crest.position.set(bx, by + 0.15, pole.z);
    rawStatic.add(crest);
  }

  // 5. Stacked wooden market crates tucked neatly along the avenue edges (|X| >= 5.6m, road 100% clear)
  const crateSpots = [
    [-6.1, 36.2],
    [-6.2, 26.8],
    [6.1, 33.4],
    [6.2, 24.5],
    [-6.0, 5.2],
    [6.0, 4.8],
    [13.4, 41.2],
    [-15.2, 41.2],
  ];
  for (let i = 0; i < crateSpots.length; i++) {
    const [cx, cz] = crateSpots[i];
    const cy = getTerrainHeight(cx, cz);
    addBox(0.85, 0.68, 0.72, mats.crate, cx, cy + 0.34, cz, i * 0.35);
    addBox(0.68, 0.56, 0.62, mats.crate, cx + 0.58, cy + 0.28, cz + 0.22, -i * 0.22);
    if (i % 2 === 0) {
      addBox(0.62, 0.52, 0.58, mats.crate, cx + 0.14, cy + 0.92, cz + 0.06, 0.18);
    }
  }

  batcher.addObjectTree(rawStatic, { disposeSources: true, namePrefix: 'StreetProps' });

  // Single merged LineSegments mesh for all sagging power & lantern wires (1 draw call)
  const wireGeo = new THREE.BufferGeometry();
  wireGeo.setAttribute('position', new THREE.Float32BufferAttribute(wirePositions, 3));
  const wireMesh = new THREE.LineSegments(
    wireGeo,
    new THREE.LineBasicMaterial({ color: '#1F1D1B' })
  );
  wireMesh.name = 'OverheadPowerLines';
  streetGroup.add(wireMesh);

  // InstancedMesh for all overhead paper lanterns (2 draw calls total: glowing bodies + dark end caps)
  const count = lanternTransforms.length;
  const bodyGeo = new THREE.SphereGeometry(0.24, 10, 8);
  bodyGeo.scale(0.92, 1.25, 0.92);
  const bodyInst = new THREE.InstancedMesh(bodyGeo, lanternEmissiveMat, count);
  bodyInst.name = 'OverheadLanternBodies';

  const capGeo = new THREE.CylinderGeometry(0.15, 0.15, 0.64, 8);
  const capInst = new THREE.InstancedMesh(capGeo, mats.timber, count);
  capInst.name = 'OverheadLanternCaps';

  const dummy = new THREE.Object3D();
  const warmAmber = new THREE.Color('#FF9F43');
  const warmCream = new THREE.Color('#FFE4B0');
  for (let i = 0; i < count; i++) {
    const t = lanternTransforms[i];
    dummy.position.set(t.x, t.y, t.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    bodyInst.setMatrixAt(i, dummy.matrix);
    bodyInst.setColorAt(i, t.warm ? warmAmber : warmCream);
    capInst.setMatrixAt(i, dummy.matrix);
  }
  bodyInst.instanceMatrix.needsUpdate = true;
  if (bodyInst.instanceColor) bodyInst.instanceColor.needsUpdate = true;
  capInst.instanceMatrix.needsUpdate = true;

  streetGroup.add(bodyInst);
  streetGroup.add(capInst);

  // Lightweight additive radial glow halo sprites on key avenue lanterns + Ichiraku lanterns (hidden in daytime)
  const streetHaloMat = new THREE.SpriteMaterial({
    map: makeStreetHaloTexture(128),
    color: '#FFB45A',
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const streetHaloGroup = new THREE.Group();
  streetHaloGroup.name = 'StreetLanternHalos';
  streetHaloGroup.visible = false;

  // Select 3 evenly spaced key lanterns per span (indices 1, 3, 5 -> 18 sprites) + Ichiraku lanterns
  for (let i = 0; i < count; i++) {
    const posInSpan = i % 7;
    if (posInSpan === 1 || posInSpan === 3 || posInSpan === 5) {
      const t = lanternTransforms[i];
      const sprite = new THREE.Sprite(streetHaloMat);
      sprite.position.set(t.x, t.y, t.z);
      sprite.scale.set(2.35, 2.35, 1);
      streetHaloGroup.add(sprite);
    }
  }
  for (const pos of extraLanternPositions) {
    const sprite = new THREE.Sprite(streetHaloMat);
    sprite.position.copy(pos);
    sprite.scale.set(2.2, 2.2, 1);
    streetHaloGroup.add(sprite);
  }
  streetGroup.add(streetHaloGroup);

  return { streetGroup, streetHaloGroup, streetHaloMat };
}

// ---------------------------------------------------------------------------
// Main deterministic procedural village generator (~105–115 buildings total)
// ---------------------------------------------------------------------------

/**
 * Generates the dense Stage 3 Konoha village (~100–115 buildings across 5 archetypes),
 * Ichiraku Ramen landmark, and batched street life, snapping every building cleanly
 * to getTerrainHeight(x, z) with strict AABB/road/canal/plaza/sightline clearances.
 *
 * @param {THREE.Scene} scene
 */
export function createVillage(scene) {
  const rng = mulberry32(20260303);
  // Independent PRNG for ~70% seeded night-lit windows so the 112 building placements remain bit-for-bit identical
  const winRng = mulberry32(991043);

  const villageRoot = new THREE.Group();
  villageRoot.name = 'VillageRoot';

  const windowDarkMat = new THREE.MeshStandardMaterial({
    color: '#1B242E',
    roughness: 0.18,
    metalness: 0.35,
    envMapIntensity: 1.2,
  });
  const windowLitMat = new THREE.MeshStandardMaterial({
    color: '#1B242E',
    emissive: '#FFBE6B',
    emissiveIntensity: 0.0,
    roughness: 0.18,
    metalness: 0.35,
    envMapIntensity: 1.2,
  });
  const windowLitWarmMat = new THREE.MeshStandardMaterial({
    color: '#1B242E',
    emissive: '#FFA852',
    emissiveIntensity: 0.0,
    roughness: 0.18,
    metalness: 0.35,
    envMapIntensity: 1.2,
  });

  // Shared Stage 2A/3 calibrated PBR materials (zero 404 fetches)
  const mats = {
    wallA: createPBRMaterial('white_stucco', { color: '#DFD5C3', roughness: 0.88, metalness: 0.0 }),
    wallB: createPBRMaterial('white_stucco', { color: '#E9E0CF', roughness: 0.89, metalness: 0.0 }),
    mullion: createPBRMaterial('white_stucco', { color: '#DFD5C3', roughness: 0.84, metalness: 0.0 }),
    timber: createPBRMaterial('dark_planks', { color: '#4A372B', roughness: 0.86, metalness: 0.02 }),
    stone: createPBRMaterial('cobblestone_01', { color: '#7D7870', roughness: 0.94, metalness: 0.0 }),
    window: windowDarkMat,
    windowLit: windowLitMat,
    windowLitWarm: windowLitWarmMat,
    pickWindowMat() {
      const r = winRng();
      if (r < 0.42) return windowLitMat;      // ~42% warm amber-gold lit at night
      if (r < 0.70) return windowLitWarmMat;  // ~28% slightly deeper golden glow at night (~70% total lit!)
      return windowDarkMat;                   // ~30% dark/asleep at night
    },
    metal: new THREE.MeshStandardMaterial({ color: '#8E969C', roughness: 0.42, metalness: 0.58 }),
    crate: createPBRMaterial('dark_planks', { color: '#9E7C52', roughness: 0.88, metalness: 0.0 }),
    bannerRed: new THREE.MeshStandardMaterial({ color: '#9B3126', roughness: 0.88 }),
    bannerNavy: new THREE.MeshStandardMaterial({ color: '#25394D', roughness: 0.88 }),
    bannerGold: new THREE.MeshStandardMaterial({ color: '#C39448', roughness: 0.86 }),
    roofs: {
      teal: createPBRMaterial('factory_wall', ROOF_SPECS.teal),
      terracotta: createPBRMaterial('roof_tiles', ROOF_SPECS.terracotta),
      charcoal: createPBRMaterial('roof_tiles', ROOF_SPECS.charcoal),
      ochre: createPBRMaterial('dark_planks', ROOF_SPECS.ochre),
    },
  };
  mats.wallA.name = 'VillageStuccoA';
  mats.wallB.name = 'VillageStuccoB';
  mats.mullion.name = 'VillageMullion';
  mats.timber.name = 'VillageTimber';
  mats.stone.name = 'VillageStone';
  mats.window.name = 'VillageWindowDark';
  windowLitMat.name = 'VillageWindowLit';
  windowLitWarmMat.name = 'VillageWindowLitWarm';
  mats.metal.name = 'VillageGalvanized';
  mats.crate.name = 'VillageCrates';
  mats.bannerRed.name = 'BannerRed';
  mats.bannerNavy.name = 'BannerNavy';
  mats.bannerGold.name = 'BannerGold';
  mats.roofs.teal.name = 'RoofTeal';
  mats.roofs.terracotta.name = 'RoofTerracotta';
  mats.roofs.charcoal.name = 'RoofCharcoal';
  mats.roofs.ochre.name = 'RoofOchre';

  const lanternEmissiveMat = new THREE.MeshStandardMaterial({
    color: '#FFE7BD',
    emissive: '#FF9B3D',
    emissiveIntensity: 0.62,
    roughness: 0.48,
    metalness: 0.0,
  });
  lanternEmissiveMat.name = 'VillageLanternGlow';
  lanternEmissiveMat.userData.nightLantern = true;

  const buildingBatcher = new GeometryBatcher();
  const houseFootprints = [];

  // 1. Place Ichiraku Ramen landmark first on the east side of the main avenue
  const ichiraku = buildIchirakuRamen(buildingBatcher, mats, lanternEmissiveMat);
  houseFootprints.push(ichiraku.footprint);

  // Helper to pick balanced roof colors (tracks counts to avoid lopsided clustering)
  const roofCounts = { teal: 1, terracotta: 0, charcoal: 0, ochre: 0 };
  const pickBalancedRoof = (preferred = null) => {
    if (preferred && ROOF_SPECS[preferred]) {
      roofCounts[preferred] += 1;
      return preferred;
    }
    // Bias toward the two least-used roof colors while preserving organic randomness
    const sorted = [...ROOF_KEYS].sort((a, b) => roofCounts[a] - roofCounts[b]);
    const pick = rng() < 0.72 ? sorted[0] : rng() < 0.85 ? sorted[1] : sorted[2];
    roofCounts[pick] += 1;
    return pick;
  };

  const tryPlaceBuilding = (cand) => {
    const rotY = cand.rotY ?? pickRoadAlignedRotation(cand.x, cand.z);
    const isRot90 = Math.abs(Math.sin(rotY)) > 0.7;
    const footW = isRot90 ? cand.d : cand.w;
    const footD = isRot90 ? cand.w : cand.d;

    if (!isFootprintValid(cand.x, cand.z, footW, footD, houseFootprints, { minGap: cand.minGap ?? 1.05 })) {
      return false;
    }

    const y = getTerrainHeight(cand.x, cand.z);
    const roofKey = pickBalancedRoof(cand.roofKey);
    const spec = {
      archetype: cand.archetype,
      x: cand.x,
      y,
      z: cand.z,
      w: cand.w,
      d: cand.d,
      rotY,
      roofKey,
      wallVariant: rng() < 0.55 ? 0 : 1,
      octagonal: cand.octagonal ?? rng() < 0.5,
      stories: cand.stories ?? 2,
    };

    const { mesh, totalHeight } = buildArchetypeTree(spec, mats);
    buildingBatcher.addObjectTree(mesh, { disposeSources: true, namePrefix: 'Village' });

    houseFootprints.push({
      index: houseFootprints.length,
      x: cand.x,
      y,
      z: cand.z,
      width: footW,
      depth: footD,
      height: totalHeight,
      rotY,
      archetype: cand.archetype,
      roofColor: ROOF_SPECS[roofKey].color,
      colorKey: roofKey,
    });
    return true;
  };

  // 2. Curated hero corridor & plaza-framing landmarks (matching 00:30 / 00:32 composition)
  const curatedSlots = [
    // Main Avenue frontages leading from Vermilion Bridge -> Central Plaza
    { x: 11.4, z: 35.6, w: 9.0, d: 6.4, archetype: 'C', roofKey: 'teal', rotY: 0 },
    { x: -11.4, z: 35.0, w: 8.6, d: 7.0, archetype: 'B', roofKey: 'charcoal', rotY: Math.PI / 2 },
    { x: 11.6, z: 27.6, w: 7.6, d: 6.8, archetype: 'A', roofKey: 'ochre', rotY: -Math.PI / 2 },
    { x: -11.6, z: 24.4, w: 8.4, d: 6.8, archetype: 'A', roofKey: 'terracotta', rotY: Math.PI / 2 },
    { x: -11.6, z: 18.8, w: 7.4, d: 6.4, archetype: 'E', roofKey: 'charcoal', rotY: Math.PI / 2 },
    { x: -12.0, z: 3.4, w: 8.2, d: 7.4, archetype: 'B', roofKey: 'ochre', rotY: Math.PI / 2 },
    { x: 12.2, z: 3.4, w: 7.8, d: 7.8, archetype: 'D', roofKey: 'teal', rotY: 0, octagonal: false },

    // Iconic Circular/Octagonal Pavilion accent landmarks scattered near the central plaza
    { x: -24.5, z: -7.5, w: 8.2, d: 8.2, archetype: 'D', roofKey: 'ochre', rotY: 0, octagonal: false },
    { x: 24.8, z: -7.5, w: 8.2, d: 8.2, archetype: 'D', roofKey: 'terracotta', rotY: 0, octagonal: true },
    { x: -33.5, z: -24.0, w: 8.4, d: 8.4, archetype: 'D', roofKey: 'teal', rotY: 0, octagonal: true },
    { x: 33.5, z: -24.0, w: 8.4, d: 8.4, archetype: 'D', roofKey: 'ochre', rotY: 0, octagonal: false },
    { x: -23.5, z: 35.2, w: 8.0, d: 8.0, archetype: 'D', roofKey: 'ochre', rotY: 0, octagonal: false },
    { x: 24.5, z: 35.0, w: 8.8, d: 6.8, archetype: 'B', roofKey: 'terracotta', rotY: 0 },
  ];
  for (const slot of curatedSlots) {
    tryPlaceBuilding(slot);
  }

  // 3. Structured urban block grid across the terraced village (North & South of canal)
  //    Produces ~95–115 dense, organic, road-aligned Japanese buildings with zero overlaps.
  const pickArchetype = (x, z) => {
    const r = rng();
    const nearPlaza = Math.hypot(x, z + 24) < 42;
    if (nearPlaza && r < 0.14) return 'D';
    if (r < 0.44) return 'A'; // 2-story Machiya (most common)
    if (r < 0.64) return 'B'; // 3-story Merchant
    if (r < 0.80) return 'C'; // 1-story Workshop / Cottage
    if (r < 0.93) return 'E'; // Traditional-modern utility townhouse
    return 'D';               // Circular/octagonal pavilion
  };

  const baseDimensionsFor = (archetype) => {
    const scale = 0.88 + rng() * 0.26; // 0.88–1.14x variation
    if (archetype === 'A') return { w: 7.8 * scale, d: 6.2 * scale };
    if (archetype === 'B') return { w: 8.4 * scale, d: 6.6 * scale };
    if (archetype === 'C') return { w: 8.6 * scale, d: 6.4 * scale };
    if (archetype === 'D') {
      const dia = 7.4 * scale;
      return { w: dia, d: dia };
    }
    return { w: 8.8 * scale, d: 6.2 * scale }; // Archetype E (includes side wing)
  };

  // Candidate urban bands organized cleanly between cliff base, cross street, canal, and south bank
  const zBands = [
    -42.0, -32.2, -22.4, -12.0, -1.8, 4.8,
    21.8, 30.2, 36.2,
    69.4, 78.8, 86.8,
  ];
  const xStep = 11.4;

  // Deterministic shuffled sweep order so density fills organically without grid stiffness
  const candidates = [];
  for (let zi = 0; zi < zBands.length; zi++) {
    const zBase = zBands[zi];
    const rowOffset = (zi % 2) * 3.2;
    for (let xBase = -108 + rowOffset; xBase <= 108; xBase += xStep) {
      candidates.push({
        x: xBase + (rng() - 0.5) * 2.4,
        z: zBase + (rng() - 0.5) * 2.0,
      });
    }
  }

  // Prioritize closer village core slightly before outer wings while capping around 112 buildings
  candidates.sort((a, b) => {
    const da = Math.hypot(a.x * 0.65, a.z - 6) + (rng() - 0.5) * 28;
    const db = Math.hypot(b.x * 0.65, b.z - 6) + (rng() - 0.5) * 28;
    return da - db;
  });

  const TARGET_MAX_BUILDINGS = 112;
  for (const pt of candidates) {
    if (houseFootprints.length >= TARGET_MAX_BUILDINGS) break;
    const archetype = pickArchetype(pt.x, pt.z);
    const { w, d } = baseDimensionsFor(archetype);
    const placed = tryPlaceBuilding({ x: pt.x, z: pt.z, w, d, archetype });
    if (!placed) {
      // Try one smaller compact Machiya/Cottage fallback to fill tight urban pockets naturally
      const compactArch = rng() < 0.65 ? 'A' : 'C';
      tryPlaceBuilding({
        x: pt.x,
        z: pt.z,
        w: 6.6 + rng() * 0.9,
        d: 5.4 + rng() * 0.6,
        archetype: compactArch,
        minGap: 0.95,
      });
    }
  }

  // 4. Add street life (utility poles, sagging wires, instanced lantern strings, halos, banners, crates)
  const { streetGroup: streetLifeGroup, streetHaloGroup, streetHaloMat } = buildStreetLife(
    buildingBatcher,
    mats,
    lanternEmissiveMat,
    ichiraku.lanternPositions
  );

  // Merge all buildings + Ichiraku + static street props by material into ~16 draw calls!
  villageRoot.add(buildingBatcher.buildGroup('MergedVillageBuildingsAndProps'));
  villageRoot.add(ichiraku.norenMesh);
  villageRoot.add(streetLifeGroup);

  scene.add(villageRoot);

  return {
    villageRoot,
    houseFootprints,
    buildingCount: houseFootprints.length,
    lanternEmissiveMat,
    villageWindowLitMat: windowLitMat,
    villageWindowLitWarmMat: windowLitWarmMat,
    ichirakuInteriorMat: ichiraku.ichirakuInteriorMat,
    ichirakuNorenMat: ichiraku.ichirakuNorenMat,
    streetHaloGroup,
    streetHaloMat,
  };
}
