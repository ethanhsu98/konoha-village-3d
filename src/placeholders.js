import * as THREE from 'three';
import { GeometryBatcher, createPBRMaterial, ensureUV1 } from './assets.js';
import {
  STAGE_ANCHORS,
  getTerrainHeight,
  isCanal,
  isRoadOrPlaza,
} from './terrain.js';

/**
 * Isolated temporary massing module (Stage 2A):
 * Keeps ONLY the 5 featureless replaceable Hokage placeholder slabs (until Stage 2B)
 * and the 36 temporary village massing houses (merged by material for low draw calls).
 * Hero assets live in src/hokageTower.js, src/bridge.js, and src/cliffStructures.js.
 */

// Calibrated Stage 2A roof color palette
const ROOF_PALETTE = Object.freeze({
  teal: { color: '#3F766B', roughness: 0.62, metalness: 0.25 },
  terracotta: { color: '#9E4738', roughness: 0.8, metalness: 0.0 },
  charcoal: { color: '#3B4248', roughness: 0.75, metalness: 0.1 },
  ochre: { color: '#B89362', roughness: 0.82, metalness: 0.0 },
});

// Shared anchor container for Stage 2B+ Hokage Rock GLB / sculpture swap hook
const hokageRockAnchor = new THREE.Group();
hokageRockAnchor.name = 'HokageRockAnchor';

function disposeObjectTree(root) {
  root.traverse((obj) => {
    if (obj.geometry) {
      obj.geometry.dispose();
    }
    if (obj.material) {
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of materials) {
        if (mat.map) mat.map.dispose();
        if (mat.normalMap) mat.normalMap.dispose();
        if (mat.bumpMap) mat.bumpMap.dispose();
        mat.dispose();
      }
    }
  });
}

/**
 * Clean swap hook for Stage 2B+ to replace the 5 plain placeholder sandstone slabs
 * with accurate canon sculpted Hokage Rock geometry or loaded GLB models.
 *
 * @param {THREE.Object3D} newGroup
 */
export function replaceHokageRock(newGroup) {
  while (hokageRockAnchor.children.length > 0) {
    const child = hokageRockAnchor.children[0];
    hokageRockAnchor.remove(child);
    disposeObjectTree(child);
  }
  if (!newGroup) return;

  newGroup.traverse((obj) => {
    if (obj.isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
  hokageRockAnchor.add(newGroup);
}

// ---------------------------------------------------------------------------
// 1. 5 plain, featureless Hokage Rock placeholder slabs (ZERO facial features)
// ---------------------------------------------------------------------------

function buildHokagePlaceholderSlabs() {
  const slabsGroup = new THREE.Group();
  slabsGroup.name = 'HokagePlaceholderSlabs';

  const slabMat = createPBRMaterial('rock_06', {
    color: '#B8A68E',
    roughness: 0.92,
    metalness: 0.0,
  });
  slabMat.name = 'HokageSlabMat';

  const backingMat = createPBRMaterial('rock_06', {
    color: '#95846E',
    roughness: 0.95,
    metalness: 0.0,
  });
  backingMat.name = 'HokageSlabBackingMat';

  for (const slot of STAGE_ANCHORS.hokageSlots) {
    const { width, height, depth } = slot.size;
    const halfBot = width * 0.5;
    const halfTop = width * 0.455; // Subtle trapezoidal silhouette (~14.6m top on 16m slot)
    const halfH = height * 0.5;
    const bevel = 0.25;
    const extrudeDepth = Math.max(1.0, depth - bevel * 2);

    const shape = new THREE.Shape();
    shape.moveTo(-halfBot, -halfH);
    shape.lineTo(halfBot, -halfH);
    shape.lineTo(halfTop, halfH);
    shape.lineTo(-halfTop, halfH);
    shape.closePath();

    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: extrudeDepth,
      bevelEnabled: true,
      bevelSegments: 2,
      steps: 1,
      bevelSize: bevel,
      bevelThickness: bevel,
    });
    geo.translate(0, 0, -extrudeDepth * 0.5);
    geo.computeVertexNormals();
    ensureUV1(geo);

    const slabMesh = new THREE.Mesh(geo, slabMat);
    slabMesh.name = `HokageSlotSlab_${slot.index + 1}`;
    slabMesh.castShadow = true;
    slabMesh.receiveShadow = true;

    const slotGroup = new THREE.Group();
    slotGroup.position.set(slot.position.x, slot.position.y, slot.position.z);
    slotGroup.rotation.set(slot.rotation.x, slot.rotation.y, slot.rotation.z);
    slotGroup.add(slabMesh);

    const plinthGeo = new THREE.BoxGeometry(width + 0.6, height + 0.6, 0.8);
    ensureUV1(plinthGeo);
    const plinth = new THREE.Mesh(plinthGeo, backingMat);
    plinth.position.set(0, 0, -depth * 0.5 + 0.2);
    plinth.receiveShadow = true;
    slotGroup.add(plinth);

    slabsGroup.add(slotGroup);
  }

  return slabsGroup;
}

// ---------------------------------------------------------------------------
// 2. 36 modular 1–3 story Japanese-roofed temporary massing houses
//    (Aggressively merged by material via GeometryBatcher -> 8 draw calls total)
// ---------------------------------------------------------------------------

/**
 * Hand-composed 36-house layout balancing village density across the main avenue,
 * canal frontage, mid-village terraces, cliffside flanks, and south bank.
 * Exactly 9 houses per roof color family (teal, terracotta, charcoal, ochre).
 */
const HOUSE_SPECS = [
  // Main Avenue foreground corridor (8 houses framing Bridge Street -> Hokage Tower)
  { x: 11.8, z: 35.8, w: 9.2, d: 6.4, stories: 1, type: 'A', color: 'teal', rotY: 0 },
  { x: -12.0, z: 34.0, w: 8.6, d: 7.4, stories: 3, type: 'A', color: 'charcoal', rotY: Math.PI / 2 },
  { x: 12.2, z: 24.4, w: 8.4, d: 7.2, stories: 2, type: 'B', color: 'ochre', rotY: -Math.PI / 2 },
  { x: -12.2, z: 22.8, w: 8.2, d: 6.8, stories: 2, type: 'A', color: 'terracotta', rotY: Math.PI / 2 },
  { x: 12.2, z: 2.2, w: 7.6, d: 7.6, stories: 2, type: 'C', color: 'teal', rotY: 0 },
  { x: -12.0, z: 2.0, w: 8.4, d: 7.0, stories: 3, type: 'B', color: 'ochre', rotY: Math.PI / 2 },
  { x: -23.0, z: 3.0, w: 8.2, d: 6.8, stories: 2, type: 'B', color: 'charcoal', rotY: 0 },
  { x: 23.0, z: 3.0, w: 8.6, d: 6.6, stories: 2, type: 'A', color: 'terracotta', rotY: 0 },

  // Mid-village north blocks (12 houses)
  { x: -25.8, z: 24.6, w: 8.8, d: 7.0, stories: 2, type: 'A', color: 'terracotta', rotY: 0 },
  { x: -25.8, z: 34.6, w: 9.0, d: 6.8, stories: 2, type: 'B', color: 'ochre', rotY: 0 },
  { x: -40.8, z: 24.4, w: 8.8, d: 7.4, stories: 3, type: 'B', color: 'teal', rotY: Math.PI / 2 },
  { x: -41.4, z: 34.8, w: 9.2, d: 6.6, stories: 2, type: 'A', color: 'charcoal', rotY: 0 },
  { x: 26.2, z: 24.2, w: 8.4, d: 7.2, stories: 2, type: 'B', color: 'charcoal', rotY: 0 },
  { x: 26.8, z: 34.4, w: 8.8, d: 6.8, stories: 3, type: 'A', color: 'ochre', rotY: 0 },
  { x: 42.0, z: 24.2, w: 9.0, d: 7.0, stories: 2, type: 'A', color: 'terracotta', rotY: 0 },
  { x: 42.4, z: 34.8, w: 8.6, d: 6.4, stories: 1, type: 'A', color: 'teal', rotY: 0 },
  { x: -29.0, z: -12.5, w: 7.8, d: 7.8, stories: 2, type: 'C', color: 'ochre', rotY: 0 },
  { x: 29.0, z: -12.5, w: 7.8, d: 7.8, stories: 2, type: 'C', color: 'terracotta', rotY: 0 },
  { x: -39.5, z: -1.5, w: 9.2, d: 7.0, stories: 3, type: 'A', color: 'charcoal', rotY: 0 },
  { x: 39.5, z: -1.5, w: 9.0, d: 7.0, stories: 2, type: 'B', color: 'teal', rotY: 0 },

  // Upper cliffside terraces flanking Hokage Tower (8 houses)
  { x: -29.5, z: -31.5, w: 9.0, d: 7.4, stories: 3, type: 'B', color: 'terracotta', rotY: 0 },
  { x: -44.0, z: -22.5, w: 8.8, d: 7.0, stories: 2, type: 'A', color: 'teal', rotY: 0 },
  { x: -45.0, z: -37.5, w: 9.2, d: 6.8, stories: 2, type: 'A', color: 'charcoal', rotY: 0 },
  { x: -72.0, z: -26.0, w: 9.4, d: 7.4, stories: 2, type: 'B', color: 'ochre', rotY: 0 },
  { x: 30.0, z: -31.0, w: 9.0, d: 7.2, stories: 2, type: 'A', color: 'ochre', rotY: 0 },
  { x: 44.5, z: -22.5, w: 8.8, d: 7.2, stories: 3, type: 'B', color: 'teal', rotY: 0 },
  { x: 45.5, z: -37.5, w: 9.0, d: 6.8, stories: 2, type: 'A', color: 'terracotta', rotY: 0 },
  { x: 75.0, z: -25.0, w: 9.4, d: 7.4, stories: 2, type: 'B', color: 'charcoal', rotY: 0 },

  // Outer side-bridge blocks west & east (4 houses)
  { x: -70.5, z: 31.0, w: 9.2, d: 7.2, stories: 2, type: 'A', color: 'ochre', rotY: 0 },
  { x: -71.0, z: 1.5, w: 9.4, d: 7.4, stories: 2, type: 'B', color: 'terracotta', rotY: 0 },
  { x: 73.5, z: 31.0, w: 9.2, d: 7.2, stories: 2, type: 'A', color: 'teal', rotY: 0 },
  { x: 74.5, z: 1.5, w: 9.4, d: 7.4, stories: 3, type: 'B', color: 'charcoal', rotY: 0 },

  // South-of-canal neighborhood (4 houses)
  { x: -13.5, z: 72.5, w: 9.2, d: 7.0, stories: 2, type: 'A', color: 'charcoal', rotY: Math.PI },
  { x: 13.8, z: 72.5, w: 9.2, d: 7.0, stories: 2, type: 'A', color: 'terracotta', rotY: Math.PI },
  { x: -30.5, z: 73.5, w: 9.0, d: 6.8, stories: 1, type: 'A', color: 'ochre', rotY: Math.PI },
  { x: 31.0, z: 74.0, w: 9.4, d: 7.2, stories: 2, type: 'B', color: 'teal', rotY: Math.PI },
];

function isFootprintValid(x, z, w, d, placedList) {
  const margin = 0.7;
  const hx = w * 0.5 + margin;
  const hz = d * 0.5 + margin;

  const sampleOffsets = [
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

  for (const [ox, oz] of sampleOffsets) {
    const px = x + ox;
    const pz = z + oz;
    if (isCanal(px, pz) || isRoadOrPlaza(px, pz)) return false;
    if (Math.hypot(px - STAGE_ANCHORS.plaza.x, pz - STAGE_ANCHORS.plaza.z) <= 19.5) return false;
  }

  const gap = 1.2;
  for (const other of placedList) {
    const overlapX = Math.abs(x - other.x) < (w + other.width) * 0.5 + gap;
    const overlapZ = Math.abs(z - other.z) < (d + other.depth) * 0.5 + gap;
    if (overlapX && overlapZ) return false;
  }

  return true;
}

function findValidPlacement(spec, placedList) {
  if (isFootprintValid(spec.x, spec.z, spec.w, spec.d, placedList)) {
    return { x: spec.x, z: spec.z };
  }

  for (let radius = 1.0; radius <= 22.0; radius += 1.0) {
    for (let i = 0; i < 16; i++) {
      const ang = (i / 16) * Math.PI * 2;
      const nx = spec.x + Math.cos(ang) * radius;
      const nz = spec.z + Math.sin(ang) * radius;
      if (nz < -44 || nz > 88 || Math.abs(nx) > 108) continue;
      if (isFootprintValid(nx, nz, spec.w, spec.d, placedList)) {
        return { x: nx, z: nz };
      }
    }
  }
  return { x: spec.x, z: spec.z };
}

function buildGabledRoofGeometry(width, depth, height, overhang = 0.65) {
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

function buildHouseTree(spec, x, y, z, sharedMats) {
  const house = new THREE.Group();
  house.position.set(x, y, z);
  house.rotation.y = spec.rotY;

  const storyH = 2.95;
  const bodyH = spec.stories * storyH;
  const roofMat = sharedMats.roofs[spec.color];

  // Solid stone foundation skirt extending below terrain Y so terraced slopes never float
  const skirt = new THREE.Mesh(
    new THREE.BoxGeometry(spec.w + 0.12, 1.05, spec.d + 0.12),
    sharedMats.stone
  );
  skirt.position.y = -0.38;
  skirt.receiveShadow = true;
  skirt.castShadow = true;
  house.add(skirt);

  let totalH = bodyH;

  if (spec.type === 'C') {
    const r = Math.min(spec.w, spec.d) * 0.46;
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r, r, bodyH, 20), sharedMats.plaster);
    cyl.position.y = bodyH * 0.5;
    cyl.castShadow = true;
    cyl.receiveShadow = true;
    house.add(cyl);

    for (let s = 1; s <= spec.stories; s++) {
      const band = new THREE.Mesh(
        new THREE.CylinderGeometry(r + 0.08, r + 0.08, 0.22, 20),
        sharedMats.timber
      );
      band.position.y = s * storyH;
      house.add(band);
    }

    const coneH = 2.7;
    const roof = new THREE.Mesh(new THREE.ConeGeometry(r + 0.95, coneH, 24), roofMat);
    roof.position.y = bodyH + coneH * 0.5 - 0.1;
    roof.castShadow = true;
    roof.receiveShadow = true;
    house.add(roof);

    const cupola = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.28, r * 0.34, 0.9, 12), sharedMats.timber);
    cupola.position.y = bodyH + coneH - 0.35;
    house.add(cupola);
    totalH = bodyH + coneH;
  } else if (spec.type === 'B') {
    const lowerW = spec.w;
    const lowerD = spec.d;
    const ground = new THREE.Mesh(new THREE.BoxGeometry(lowerW, storyH, lowerD), sharedMats.plaster);
    ground.position.y = storyH * 0.5;
    ground.castShadow = true;
    ground.receiveShadow = true;
    house.add(ground);

    for (const px of [-lowerW * 0.5, lowerW * 0.5]) {
      for (const pz of [-lowerD * 0.5, lowerD * 0.5]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.26, bodyH, 0.26), sharedMats.timber);
        post.position.set(px, bodyH * 0.5, pz);
        house.add(post);
      }
    }

    const upperH = Math.max(storyH, bodyH - storyH);
    const upperW = spec.stories >= 2 ? spec.w * 0.9 : spec.w;
    const upperD = spec.stories >= 2 ? spec.d * 0.88 : spec.d;
    if (spec.stories >= 2) {
      const upper = new THREE.Mesh(new THREE.BoxGeometry(upperW, upperH, upperD), sharedMats.plaster);
      upper.position.y = storyH + upperH * 0.5;
      upper.castShadow = true;
      upper.receiveShadow = true;
      house.add(upper);

      const midEave = new THREE.Mesh(
        new THREE.BoxGeometry(lowerW + 0.9, 0.24, lowerD + 0.9),
        roofMat
      );
      midEave.position.y = storyH + 0.05;
      midEave.castShadow = true;
      house.add(midEave);
    }

    for (let s = 0; s < spec.stories; s++) {
      const fw = s === 0 ? lowerW : upperW;
      const fd = s === 0 ? lowerD : upperD;
      const wy = s * storyH + 1.55;
      for (const side of [-1, 1]) {
        const strip = new THREE.Mesh(
          new THREE.BoxGeometry(fw * 0.62, 1.15, 0.14),
          sharedMats.window
        );
        strip.position.set(0, wy, side * (fd * 0.5 + 0.02));
        house.add(strip);
      }
    }

    const roofH = 2.6;
    const hipGeo = new THREE.ConeGeometry(Math.SQRT1_2, roofH, 4);
    hipGeo.rotateY(Math.PI / 4);
    const hipRoof = new THREE.Mesh(hipGeo, roofMat);
    hipRoof.scale.set(upperW + 1.25, 1.0, upperD + 1.25);
    hipRoof.position.y = bodyH + roofH * 0.5 - 0.12;
    hipRoof.castShadow = true;
    hipRoof.receiveShadow = true;
    house.add(hipRoof);
    totalH = bodyH + roofH;
  } else {
    const body = new THREE.Mesh(new THREE.BoxGeometry(spec.w, bodyH, spec.d), sharedMats.plaster);
    body.position.y = bodyH * 0.5;
    body.castShadow = true;
    body.receiveShadow = true;
    house.add(body);

    for (let s = 1; s < spec.stories; s++) {
      const belt = new THREE.Mesh(
        new THREE.BoxGeometry(spec.w + 0.16, 0.22, spec.d + 0.16),
        sharedMats.timber
      );
      belt.position.y = s * storyH;
      house.add(belt);
    }
    for (const px of [-spec.w * 0.5, spec.w * 0.5]) {
      for (const pz of [-spec.d * 0.5, spec.d * 0.5]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.24, bodyH, 0.24), sharedMats.timber);
        post.position.set(px, bodyH * 0.5, pz);
        house.add(post);
      }
    }

    const canopy = new THREE.Mesh(new THREE.BoxGeometry(spec.w + 0.5, 0.2, 1.2), roofMat);
    canopy.position.set(0, 2.55, spec.d * 0.5 + 0.45);
    canopy.rotation.x = 0.22;
    canopy.castShadow = true;
    house.add(canopy);

    for (let s = 0; s < spec.stories; s++) {
      const wy = s * storyH + 1.5;
      for (const side of [-1, 1]) {
        const win = new THREE.Mesh(
          new THREE.BoxGeometry(spec.w * 0.56, 1.15, 0.14),
          sharedMats.window
        );
        win.position.set(0, wy, side * (spec.d * 0.5 + 0.02));
        house.add(win);
      }
    }

    const roofH = spec.stories === 1 ? 2.1 : 2.65;
    const roofGeo = buildGabledRoofGeometry(spec.w, spec.d, roofH, 0.65);
    const roof = new THREE.Mesh(roofGeo, roofMat);
    roof.position.y = bodyH - 0.1;
    roof.castShadow = true;
    roof.receiveShadow = true;
    house.add(roof);

    const ridge = new THREE.Mesh(
      new THREE.BoxGeometry(0.24, 0.24, spec.d + 1.4),
      sharedMats.timber
    );
    ridge.position.y = bodyH + roofH - 0.08;
    house.add(ridge);
    totalH = bodyH + roofH;
  }

  return { mesh: house, totalHeight: totalH };
}

function buildVillageHouses() {
  const sharedMats = {
    plaster: createPBRMaterial('white_stucco', { color: '#DFD5C3', roughness: 0.88, metalness: 0.0 }),
    timber: createPBRMaterial('dark_planks', { color: '#3C2D23', roughness: 0.86, metalness: 0.02 }),
    stone: createPBRMaterial('cobblestone_01', { color: '#7D7870', roughness: 0.94, metalness: 0.0 }),
    window: new THREE.MeshStandardMaterial({ color: '#262C32', roughness: 0.36, metalness: 0.2 }),
    roofs: {
      teal: createPBRMaterial('roof_tiles', ROOF_PALETTE.teal),
      terracotta: createPBRMaterial('roof_tiles', ROOF_PALETTE.terracotta),
      charcoal: createPBRMaterial('roof_tiles', ROOF_PALETTE.charcoal),
      ochre: createPBRMaterial('roof_tiles', ROOF_PALETTE.ochre),
    },
  };
  sharedMats.plaster.name = 'HousePlaster';
  sharedMats.timber.name = 'HouseTimber';
  sharedMats.stone.name = 'HouseStone';
  sharedMats.window.name = 'HouseWindow';
  sharedMats.roofs.teal.name = 'HouseRoofTeal';
  sharedMats.roofs.terracotta.name = 'HouseRoofTerracotta';
  sharedMats.roofs.charcoal.name = 'HouseRoofCharcoal';
  sharedMats.roofs.ochre.name = 'HouseRoofOchre';

  const rawHouses = new THREE.Group();
  const placedFootprints = [];

  HOUSE_SPECS.forEach((spec, idx) => {
    const isRotated90 = Math.abs(Math.sin(spec.rotY)) > 0.7;
    const footW = isRotated90 ? spec.d : spec.w;
    const footD = isRotated90 ? spec.w : spec.d;

    const { x, z } = findValidPlacement(
      { ...spec, w: footW, d: footD },
      placedFootprints
    );
    const y = getTerrainHeight(x, z);

    const { mesh, totalHeight } = buildHouseTree(spec, x, y, z, sharedMats);
    rawHouses.add(mesh);

    placedFootprints.push({
      index: idx,
      x,
      y,
      z,
      width: footW,
      depth: footD,
      height: totalHeight,
      rotY: spec.rotY,
      stories: spec.stories,
      roofColor: ROOF_PALETTE[spec.color].color,
      colorKey: spec.color,
    });
  });

  // Merge all 36 houses by material -> 8 draw calls total!
  const batcher = new GeometryBatcher();
  batcher.addObjectTree(rawHouses, { disposeSources: true, namePrefix: 'VillageHouses' });
  const housesGroup = batcher.buildGroup('VillageHouses');

  return { housesGroup, houseFootprints: placedFootprints };
}

// ---------------------------------------------------------------------------
// Main exported placeholder assembly (5 empty Hokage slabs + 36 temporary houses)
// ---------------------------------------------------------------------------

/**
 * Builds and attaches the Stage 2A temporary placeholders (5 empty Hokage slabs
 * and 36 merged village houses) to the scene.
 *
 * @param {THREE.Scene} scene
 */
export function createPlaceholders(scene) {
  const root = new THREE.Group();
  root.name = 'PlaceholdersRoot';

  // Mount 5 featureless Hokage Rock placeholder slabs inside the swappable anchor group
  replaceHokageRock(buildHokagePlaceholderSlabs());
  root.add(hokageRockAnchor);

  // 36 Japanese-roofed massing houses merged by material
  const { housesGroup, houseFootprints } = buildVillageHouses();
  root.add(housesGroup);

  scene.add(root);

  return {
    placeholdersRoot: root,
    hokageRockAnchor,
    houseFootprints,
  };
}
