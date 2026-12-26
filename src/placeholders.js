import * as THREE from 'three';
import {
  STAGE_ANCHORS,
  getTerrainHeight,
  isCanal,
  isRoadOrPlaza,
} from './terrain.js';

/**
 * Isolated Stage 1 scale-verification massing module.
 * All structures here are intentionally modular and cleanly swappable in Stages 2–3.
 */

const ROOF_PALETTE = Object.freeze({
  teal: '#2F6B61',
  terracotta: '#9B4A38',
  charcoal: '#3C4046',
  ochre: '#B58D59',
});

// Shared anchor container for Stage 2+ Hokage Rock GLB / sculpture swap hook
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
 * Clean swap hook for Stages 2–3 to replace the plain placeholder sandstone slabs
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
// 1. Plain featureless Hokage Rock placeholder slabs (ZERO facial features)
// ---------------------------------------------------------------------------

function buildHokagePlaceholderSlabs() {
  const slabsGroup = new THREE.Group();
  slabsGroup.name = 'HokagePlaceholderSlabs';

  const slabMat = new THREE.MeshStandardMaterial({
    color: '#A89B87',
    roughness: 0.92,
    metalness: 0.0,
  });

  const backingMat = new THREE.MeshStandardMaterial({
    color: '#958772',
    roughness: 0.95,
    metalness: 0.0,
  });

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
    // Center extrusion around Z = 0 so front face sits at +depth/2 and back seats at -depth/2
    geo.translate(0, 0, -extrudeDepth * 0.5);
    geo.computeVertexNormals();

    const slabMesh = new THREE.Mesh(geo, slabMat);
    slabMesh.name = `HokageSlotSlab_${slot.index + 1}`;
    slabMesh.castShadow = true;
    slabMesh.receiveShadow = true;

    const slotGroup = new THREE.Group();
    slotGroup.position.set(slot.position.x, slot.position.y, slot.position.z);
    slotGroup.rotation.set(slot.rotation.x, slot.rotation.y, slot.rotation.z);
    slotGroup.add(slabMesh);

    // Thin structural recess backing plinth anchoring the slab seamlessly to the rock bay
    const plinth = new THREE.Mesh(
      new THREE.BoxGeometry(width + 0.6, height + 0.6, 0.8),
      backingMat
    );
    plinth.position.set(0, 0, -depth * 0.5 + 0.2);
    plinth.receiveShadow = true;
    slotGroup.add(plinth);

    slabsGroup.add(slotGroup);
  }

  return slabsGroup;
}

// ---------------------------------------------------------------------------
// 2. Central Hokage Tower massing at (0, 4.0, -24)
// ---------------------------------------------------------------------------

function makeFireKanjiTexture(size = 512) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const cx = size * 0.5;
  const cy = size * 0.5;

  // Crimson plaque interior
  ctx.fillStyle = '#B8362A';
  ctx.fillRect(0, 0, size, size);

  // Subtle concentric painted wash border
  const grad = ctx.createRadialGradient(cx, cy, size * 0.12, cx, cy, size * 0.5);
  grad.addColorStop(0, 'rgba(220, 96, 70, 0.16)');
  grad.addColorStop(0.84, 'rgba(130, 28, 22, 0.1)');
  grad.addColorStop(1, 'rgba(85, 16, 12, 0.32)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Bold calligraphic "火" kanji centered on the circular sign facing +Z
  ctx.fillStyle = '#1A1615';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 310px "Noto Serif CJK JP", "Hiragino Mincho ProN", "Yu Mincho", "MS Mincho", serif';
  ctx.fillText('火', cx, cy + 16);

  // Thin crisp inner ring accent
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.465, 0, Math.PI * 2);
  ctx.lineWidth = 8;
  ctx.strokeStyle = 'rgba(26, 22, 21, 0.25)';
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildHokageTower() {
  const { x, y, z, baseRadius } = STAGE_ANCHORS.hokageTower;
  const tower = new THREE.Group();
  tower.name = 'HokageTower';
  tower.position.set(x, y, z);

  const stoneMat = new THREE.MeshStandardMaterial({ color: '#9C9488', roughness: 0.9 });
  const crimsonMat = new THREE.MeshStandardMaterial({ color: '#8F2D26', roughness: 0.78 });
  const crimsonTrimMat = new THREE.MeshStandardMaterial({ color: '#6E1E19', roughness: 0.8 });
  const roofMat = new THREE.MeshStandardMaterial({ color: '#A34735', roughness: 0.72 });
  const roofUnderMat = new THREE.MeshStandardMaterial({ color: '#4A2B22', roughness: 0.86 });
  const chimneyMat = new THREE.MeshStandardMaterial({ color: '#ECE7DD', roughness: 0.82 });
  const capMat = new THREE.MeshStandardMaterial({ color: '#3E3A36', roughness: 0.7 });
  const windowMat = new THREE.MeshStandardMaterial({ color: '#262B30', roughness: 0.35, metalness: 0.22 });
  const frameMat = new THREE.MeshStandardMaterial({ color: '#DDD4C3', roughness: 0.8 });

  // Stepped circular stone foundation plinth extending below Y=3.6 plaza surface
  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(baseRadius + 1.0, baseRadius + 1.4, 1.0, 32), stoneMat);
  plinth.position.y = -0.1;
  plinth.castShadow = true;
  plinth.receiveShadow = true;
  tower.add(plinth);

  // Lower cylindrical base (radius 11m, local Y: 0.0 to 9.2m -> world 4.0 to 13.2m)
  const baseBody = new THREE.Mesh(new THREE.CylinderGeometry(baseRadius, baseRadius, 9.2, 32), crimsonMat);
  baseBody.position.y = 4.6;
  baseBody.castShadow = true;
  baseBody.receiveShadow = true;
  tower.add(baseBody);

  // Horizontal cornice bands & 16 vertical pilasters around lower cylinder
  for (const bandY of [0.3, 4.7, 9.0]) {
    const band = new THREE.Mesh(new THREE.CylinderGeometry(baseRadius + 0.16, baseRadius + 0.16, 0.34, 32), crimsonTrimMat);
    band.position.y = bandY;
    tower.add(band);
  }

  for (let i = 0; i < 16; i++) {
    const ang = (i / 16) * Math.PI * 2;
    const pilaster = new THREE.Mesh(new THREE.BoxGeometry(0.45, 9.2, 0.45), crimsonTrimMat);
    pilaster.position.set(Math.sin(ang) * (baseRadius + 0.08), 4.6, Math.cos(ang) * (baseRadius + 0.08));
    pilaster.rotation.y = ang;
    pilaster.castShadow = true;
    tower.add(pilaster);

    // Two rings of recessed dark window panels between pilasters
    if (i % 1 === 0) {
      const wAng = ang + Math.PI / 16;
      // Keep entrance zone clear on lower front floor
      const isFrontDoor = Math.abs(Math.sin(wAng)) < 0.25 && Math.cos(wAng) > 0.9;
      for (const wy of [2.9, 6.8]) {
        if (wy < 4.0 && isFrontDoor) continue;
        const winFrame = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.9, 0.24), frameMat);
        winFrame.position.set(Math.sin(wAng) * (baseRadius + 0.04), wy, Math.cos(wAng) * (baseRadius + 0.04));
        winFrame.rotation.y = wAng;
        tower.add(winFrame);

        const winGlass = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.55, 0.28), windowMat);
        winGlass.position.copy(winFrame.position);
        winGlass.rotation.y = wAng;
        tower.add(winGlass);
      }
    }
  }

  // +Z projecting entrance porch canopy facing straight down the main avenue
  const porchGroup = new THREE.Group();
  porchGroup.position.set(0, 0, baseRadius + 1.15);
  const porchBody = new THREE.Mesh(new THREE.BoxGeometry(6.2, 4.4, 2.8), crimsonMat);
  porchBody.position.y = 2.2;
  porchBody.castShadow = true;
  porchBody.receiveShadow = true;
  porchGroup.add(porchBody);

  const doorOpening = new THREE.Mesh(new THREE.BoxGeometry(3.2, 3.0, 0.25), windowMat);
  doorOpening.position.set(0, 1.5, 1.38);
  porchGroup.add(doorOpening);

  const porchRoof = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.35, 3.6), roofMat);
  porchRoof.position.set(0, 4.65, 0.25);
  porchRoof.rotation.x = 0.24;
  porchRoof.castShadow = true;
  porchGroup.add(porchRoof);
  tower.add(porchGroup);

  // Sloped terracotta-red conical roof with subtle pagoda curve (bottom-to-top for outward normals)
  const lowerRoofPts = [
    new THREE.Vector2(7.5, 8.5),
    new THREE.Vector2(13.75, 8.5),
    new THREE.Vector2(13.85, 8.75),
    new THREE.Vector2(12.8, 9.25),
    new THREE.Vector2(11.1, 10.2),
    new THREE.Vector2(9.2, 11.4),
    new THREE.Vector2(7.5, 12.6),
  ];
  const lowerRoofGeo = new THREE.LatheGeometry(lowerRoofPts, 40);
  lowerRoofGeo.computeVertexNormals();
  const lowerRoof = new THREE.Mesh(lowerRoofGeo, roofMat);
  lowerRoof.castShadow = true;
  lowerRoof.receiveShadow = true;
  tower.add(lowerRoof);

  const fasciaRing = new THREE.Mesh(new THREE.CylinderGeometry(13.72, 13.78, 0.28, 40), roofUnderMat);
  fasciaRing.position.y = 8.6;
  tower.add(fasciaRing);

  // Upper cylindrical drum (radius 7.3m, local Y: 12.4m to 17.2m -> world 16.4m to 21.2m)
  const upperDrum = new THREE.Mesh(new THREE.CylinderGeometry(7.3, 7.3, 4.8, 32), crimsonMat);
  upperDrum.position.y = 14.8;
  upperDrum.castShadow = true;
  upperDrum.receiveShadow = true;
  tower.add(upperDrum);

  // Upper drum window band
  for (let i = 0; i < 12; i++) {
    const ang = (i / 12) * Math.PI * 2;
    // Skip plaque front face (+Z)
    if (Math.cos(ang) > 0.88) continue;
    const frame = new THREE.Mesh(new THREE.BoxGeometry(1.35, 1.65, 0.22), frameMat);
    frame.position.set(Math.sin(ang) * 7.34, 15.0, Math.cos(ang) * 7.34);
    frame.rotation.y = ang;
    tower.add(frame);

    const glass = new THREE.Mesh(new THREE.BoxGeometry(1.05, 1.32, 0.26), windowMat);
    glass.position.copy(frame.position);
    glass.rotation.y = ang;
    tower.add(glass);
  }

  // Upper terracotta eave collar & parapet cap (bottom-to-top for outward normals)
  const upperRoofPts = [
    new THREE.Vector2(0.0, 16.82),
    new THREE.Vector2(8.4, 16.82),
    new THREE.Vector2(8.45, 17.05),
    new THREE.Vector2(7.3, 17.6),
    new THREE.Vector2(6.0, 18.55),
    new THREE.Vector2(0.0, 18.55),
  ];
  const upperRoofGeo = new THREE.LatheGeometry(upperRoofPts, 36);
  upperRoofGeo.computeVertexNormals();
  const upperRoof = new THREE.Mesh(upperRoofGeo, roofMat);
  upperRoof.castShadow = true;
  upperRoof.receiveShadow = true;
  tower.add(upperRoof);

  const parapet = new THREE.Mesh(new THREE.CylinderGeometry(6.15, 6.15, 0.45, 32), chimneyMat);
  parapet.position.y = 18.6;
  tower.add(parapet);

  // 6 tapered white chimney vents arranged symmetrically in a ring (clear of front plaque)
  const chimneyAnglesDeg = [-38, 38, -95, 95, -148, 148];
  const chimneyRingR = 5.25;
  for (const deg of chimneyAnglesDeg) {
    const rad = THREE.MathUtils.degToRad(deg);
    const chGroup = new THREE.Group();
    chGroup.position.set(Math.sin(rad) * chimneyRingR, 19.3, Math.cos(rad) * chimneyRingR);

    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.56, 5.4, 14), chimneyMat);
    shaft.castShadow = true;
    shaft.receiveShadow = true;
    chGroup.add(shaft);

    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.28, 14), capMat);
    collar.position.y = 2.68;
    chGroup.add(collar);

    tower.add(chGroup);
  }

  // Large white-rimmed crimson "火" circular plaque facing +Z
  const plaqueGroup = new THREE.Group();
  plaqueGroup.name = 'HokageFirePlaque';
  plaqueGroup.position.set(0, 14.8, 8.4);

  const plaqueRimMat = new THREE.MeshStandardMaterial({ color: '#F0EBE1', roughness: 0.72 });
  const rimDisc = new THREE.Mesh(new THREE.CylinderGeometry(3.8, 3.8, 0.56, 48), plaqueRimMat);
  rimDisc.rotation.x = Math.PI / 2;
  rimDisc.castShadow = true;
  rimDisc.receiveShadow = true;
  plaqueGroup.add(rimDisc);

  const faceTex = makeFireKanjiTexture(512);
  const faceMat = new THREE.MeshStandardMaterial({
    map: faceTex,
    roughness: 0.62,
    metalness: 0.04,
  });
  const frontDisc = new THREE.Mesh(new THREE.CircleGeometry(3.36, 48), faceMat);
  frontDisc.position.z = 0.295; // Default CircleGeometry normal faces +Z
  plaqueGroup.add(frontDisc);

  // Solid strut brackets mounting plaque back into the upper drum
  for (const bx of [-1.8, 1.8]) {
    const strut = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.55, 1.5), crimsonTrimMat);
    strut.position.set(bx, -0.2, -0.8);
    plaqueGroup.add(strut);
  }

  tower.add(plaqueGroup);
  return tower;
}

// ---------------------------------------------------------------------------
// 3. Arched crimson main bridge, 2 distant side bridges, and 3 moored boats
// ---------------------------------------------------------------------------

function buildArchedBridge({
  name,
  x,
  zStart,
  zEnd,
  width,
  bankY,
  peakY,
  girderColor,
  railColor,
  deckColor,
  postCount,
  includeGiboshi,
}) {
  const group = new THREE.Group();
  group.name = name;

  const span = zEnd - zStart;
  const zMid = (zStart + zEnd) * 0.5;
  const halfSpan = span * 0.5;
  const segs = 24;

  const deckY = (t) => bankY + (peakY - bankY) * (1 - t * t);

  const deckMat = new THREE.MeshStandardMaterial({ color: deckColor, roughness: 0.88 });
  const girderMat = new THREE.MeshStandardMaterial({ color: girderColor, roughness: 0.74 });
  const railMat = new THREE.MeshStandardMaterial({ color: railColor, roughness: 0.68 });
  const stoneMat = new THREE.MeshStandardMaterial({ color: '#8C8880', roughness: 0.92 });
  const bronzeMat = new THREE.MeshStandardMaterial({ color: '#53635B', roughness: 0.42, metalness: 0.58 });

  // Curved plank deck & arched side girders
  for (let i = 0; i < segs; i++) {
    const t0 = -1 + (i / segs) * 2;
    const t1 = -1 + ((i + 1) / segs) * 2;
    const z0 = zMid + t0 * halfSpan;
    const z1 = zMid + t1 * halfSpan;
    const y0 = deckY(t0);
    const y1 = deckY(t1);

    const dz = z1 - z0;
    const dy = y1 - y0;
    const segLen = Math.hypot(dz, dy) + 0.04;
    const pitch = -Math.atan2(dy, dz);
    const cz = (z0 + z1) * 0.5;
    const cy = (y0 + y1) * 0.5;

    const plank = new THREE.Mesh(new THREE.BoxGeometry(width, 0.24, segLen), deckMat);
    plank.position.set(x, cy, cz);
    plank.rotation.x = pitch;
    plank.castShadow = true;
    plank.receiveShadow = true;
    group.add(plank);

    // Side structural curved girders & lower timber soffit
    for (const side of [-1, 1]) {
      const gx = x + side * (width * 0.5 - 0.12);
      const girder = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.82, segLen), girderMat);
      girder.position.set(gx, cy - 0.42, cz);
      girder.rotation.x = pitch;
      girder.castShadow = true;
      girder.receiveShadow = true;
      group.add(girder);

      // Curved railing top, mid, and bottom bars
      for (const [ry, rh] of [
        [1.18, 0.18],
        [0.72, 0.12],
        [0.24, 0.12],
      ]) {
        const bar = new THREE.Mesh(new THREE.BoxGeometry(0.22, rh, segLen), railMat);
        bar.position.set(gx, cy + ry, cz);
        bar.rotation.x = pitch;
        bar.castShadow = true;
        group.add(bar);
      }
    }
  }

  // Vertical posts, balusters, and bronze-green giboshi finials
  for (let p = 0; p < postCount; p++) {
    const t = -1 + (p / (postCount - 1)) * 2;
    const pz = zMid + t * halfSpan;
    const py = deckY(t);
    for (const side of [-1, 1]) {
      const px = x + side * (width * 0.5 - 0.12);
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.28, 1.48, 0.28), railMat);
      post.position.set(px, py + 0.68, pz);
      post.castShadow = true;
      group.add(post);

      if (includeGiboshi) {
        const finialBase = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 0.24, 10), bronzeMat);
        finialBase.position.set(px, py + 1.52, pz);
        group.add(finialBase);
        const finialBulb = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), bronzeMat);
        finialBulb.scale.set(1, 1.25, 1);
        finialBulb.position.set(px, py + 1.72, pz);
        group.add(finialBulb);
      }
    }
  }

  // Intermediate vertical balusters between main posts
  const balusterCount = (postCount - 1) * 3;
  for (let b = 0; b < balusterCount; b++) {
    const t = -1 + ((b + 0.5) / balusterCount) * 2;
    const bz = zMid + t * halfSpan;
    const by = deckY(t);
    for (const side of [-1, 1]) {
      const bx = x + side * (width * 0.5 - 0.12);
      const baluster = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.92, 0.1), railMat);
      baluster.position.set(bx, by + 0.62, bz);
      group.add(baluster);
    }
  }

  // Stone bank abutments anchoring both bridge ends cleanly to canal coping walls
  for (const az of [zStart + 0.6, zEnd - 0.6]) {
    const abutment = new THREE.Mesh(new THREE.BoxGeometry(width + 0.9, 2.2, 1.8), stoneMat);
    abutment.position.set(x, 1.05, az);
    abutment.castShadow = true;
    abutment.receiveShadow = true;
    group.add(abutment);
  }

  return group;
}

function buildWoodenBoat(spec, index) {
  const boat = new THREE.Group();
  boat.name = `CanalBoat_${index + 1}`;
  boat.position.set(spec.x, spec.y, spec.z);
  boat.rotation.y = spec.rotY;

  const hullMat = new THREE.MeshStandardMaterial({ color: '#4B3122', roughness: 0.86 });
  const trimMat = new THREE.MeshStandardMaterial({ color: '#6E4B32', roughness: 0.84 });
  const canopyMat = new THREE.MeshStandardMaterial({ color: '#B59461', roughness: 0.88, side: THREE.DoubleSide });
  const clothMat = new THREE.MeshStandardMaterial({ color: '#243C4A', roughness: 0.9 });
  const crateMat = new THREE.MeshStandardMaterial({ color: '#9D7A4E', roughness: 0.9 });

  // Tapered flat-bottom boat hull shape oriented along X axis (length 7.4m, width 2.0m)
  const hullShape = new THREE.Shape();
  hullShape.moveTo(-3.7, 0);
  hullShape.lineTo(-2.8, 0.88);
  hullShape.lineTo(2.4, 1.0);
  hullShape.lineTo(3.7, 0.18);
  hullShape.lineTo(3.7, -0.18);
  hullShape.lineTo(2.4, -1.0);
  hullShape.lineTo(-2.8, -0.88);
  hullShape.closePath();

  const hullGeo = new THREE.ExtrudeGeometry(hullShape, {
    depth: 0.56,
    bevelEnabled: true,
    bevelSize: 0.08,
    bevelThickness: 0.08,
    bevelSegments: 2,
  });
  hullGeo.rotateX(-Math.PI / 2);
  hullGeo.translate(0, -0.05, 0);

  const hullMesh = new THREE.Mesh(hullGeo, hullMat);
  hullMesh.castShadow = true;
  hullMesh.receiveShadow = true;
  boat.add(hullMesh);

  // Inner floor deck & gunwale rails
  const deck = new THREE.Mesh(new THREE.BoxGeometry(5.0, 0.12, 1.56), trimMat);
  deck.position.set(-0.1, 0.42, 0);
  deck.receiveShadow = true;
  boat.add(deck);

  for (const rz of [-0.9, 0.9]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.22, 0.12), trimMat);
    rail.position.set(-0.15, 0.62, rz);
    rail.castShadow = true;
    boat.add(rail);
  }

  // Interior seating benches or cargo crate blocks
  for (const bx of [-1.4, 0.4, 1.6]) {
    const bench = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.22, 1.52), trimMat);
    bench.position.set(bx, 0.58, 0);
    boat.add(bench);
  }
  const crate = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.5, 0.62), crateMat);
  crate.position.set(1.25, 0.72, 0.24);
  crate.castShadow = true;
  boat.add(crate);

  // Woven-ochre arched canopy roof on designated boats
  if (spec.hasCanopy) {
    const canopyGeo = new THREE.CylinderGeometry(1.06, 1.06, 3.6, 16, 1, true, 0, Math.PI);
    canopyGeo.rotateZ(Math.PI / 2);
    const canopy = new THREE.Mesh(canopyGeo, canopyMat);
    canopy.position.set(-0.35, 1.15, 0);
    canopy.scale.set(1, 0.78, 1);
    canopy.castShadow = true;
    boat.add(canopy);

    // 4 canopy support posts
    for (const px of [-2.0, 1.3]) {
      for (const pz of [-0.88, 0.88]) {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.1, 6), hullMat);
        pole.position.set(px, 1.05, pz);
        boat.add(pole);
      }
    }

    // Navy valance skirt accent
    for (const sz of [-1.02, 1.02]) {
      const valance = new THREE.Mesh(new THREE.BoxGeometry(3.58, 0.2, 0.04), clothMat);
      valance.position.set(-0.35, 1.24, sz);
      boat.add(valance);
    }
  }

  return boat;
}

// ---------------------------------------------------------------------------
// 4. 36 modular 1–3 story Japanese-roofed massing houses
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
  const margin = 0.7; // Include roof eave clearance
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
    // Extra clearance buffer around Hokage Tower central plaza
    if (Math.hypot(px - STAGE_ANCHORS.plaza.x, pz - STAGE_ANCHORS.plaza.z) <= 19.5) return false;
  }

  // Ensure non-overlapping gap >= 1.2m against previously placed houses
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

  // Deterministic outward spiral nudge search if a candidate clips a street or neighbor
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

function buildHouseMesh(spec, x, y, z, sharedMats) {
  const house = new THREE.Group();
  house.position.set(x, y, z);
  house.rotation.y = spec.rotY;

  const storyH = 2.95;
  const bodyH = spec.stories * storyH;
  const roofMat = sharedMats.roofs[spec.color];

  // Solid stone foundation skirt extending 0.9m below terrain Y so terraced slopes never float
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
    // Cylindrical Konoha tower-house archetype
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
    // Hipped/stepped 2–3 story Japanese merchant house
    const lowerW = spec.w;
    const lowerD = spec.d;
    const ground = new THREE.Mesh(new THREE.BoxGeometry(lowerW, storyH, lowerD), sharedMats.plaster);
    ground.position.y = storyH * 0.5;
    ground.castShadow = true;
    ground.receiveShadow = true;
    house.add(ground);

    // Timber corner posts & mid beams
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

      // Lower-floor projecting eave skirt
      const midEave = new THREE.Mesh(
        new THREE.BoxGeometry(lowerW + 0.9, 0.24, lowerD + 0.9),
        roofMat
      );
      midEave.position.y = storyH + 0.05;
      midEave.castShadow = true;
      house.add(midEave);
    }

    // Window strip accents along front & back facades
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

    // Hipped pyramidal roof (4-sided rotated cone scaled rectangularly)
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
    // Type A: Gabled (kirizuma) 1–3 story timber-and-plaster house
    const body = new THREE.Mesh(new THREE.BoxGeometry(spec.w, bodyH, spec.d), sharedMats.plaster);
    body.position.y = bodyH * 0.5;
    body.castShadow = true;
    body.receiveShadow = true;
    house.add(body);

    // Timber belt courses between stories & corner posts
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

    // Ground-floor shopfront canopy eave
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(spec.w + 0.5, 0.2, 1.2), roofMat);
    canopy.position.set(0, 2.55, spec.d * 0.5 + 0.45);
    canopy.rotation.x = 0.22;
    canopy.castShadow = true;
    house.add(canopy);

    // Window strip accents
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

    // Pitched gabled roof
    const roofH = spec.stories === 1 ? 2.1 : 2.65;
    const roofGeo = buildGabledRoofGeometry(spec.w, spec.d, roofH, 0.65);
    const roof = new THREE.Mesh(roofGeo, roofMat);
    roof.position.y = bodyH - 0.1;
    roof.castShadow = true;
    roof.receiveShadow = true;
    house.add(roof);

    // Dark ridge beam cap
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
  const housesGroup = new THREE.Group();
  housesGroup.name = 'VillageHouses';

  const sharedMats = {
    plaster: new THREE.MeshStandardMaterial({ color: '#DDD4C3', roughness: 0.88 }),
    timber: new THREE.MeshStandardMaterial({ color: '#3C2D23', roughness: 0.86 }),
    stone: new THREE.MeshStandardMaterial({ color: '#7D7870', roughness: 0.94 }),
    window: new THREE.MeshStandardMaterial({ color: '#2B3036', roughness: 0.42, metalness: 0.18 }),
    roofs: {
      teal: new THREE.MeshStandardMaterial({ color: ROOF_PALETTE.teal, roughness: 0.72 }),
      terracotta: new THREE.MeshStandardMaterial({ color: ROOF_PALETTE.terracotta, roughness: 0.74 }),
      charcoal: new THREE.MeshStandardMaterial({ color: ROOF_PALETTE.charcoal, roughness: 0.76 }),
      ochre: new THREE.MeshStandardMaterial({ color: ROOF_PALETTE.ochre, roughness: 0.75 }),
    },
  };

  const placedFootprints = [];

  HOUSE_SPECS.forEach((spec, idx) => {
    // Axis-aligned footprint width/depth accounts for 90-degree rotations
    const isRotated90 = Math.abs(Math.sin(spec.rotY)) > 0.7;
    const footW = isRotated90 ? spec.d : spec.w;
    const footD = isRotated90 ? spec.w : spec.d;

    const { x, z } = findValidPlacement(
      { ...spec, w: footW, d: footD },
      placedFootprints
    );
    const y = getTerrainHeight(x, z);

    const { mesh, totalHeight } = buildHouseMesh(spec, x, y, z, sharedMats);
    mesh.name = `House_${idx + 1}_${spec.color}`;
    housesGroup.add(mesh);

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
      roofColor: ROOF_PALETTE[spec.color],
      colorKey: spec.color,
    });
  });

  return { housesGroup, houseFootprints: placedFootprints };
}

// ---------------------------------------------------------------------------
// Main exported assembly
// ---------------------------------------------------------------------------

/**
 * Builds and attaches all Stage 1 placeholder massing elements to the scene.
 *
 * @param {THREE.Scene} scene
 */
export function createPlaceholders(scene) {
  const root = new THREE.Group();
  root.name = 'PlaceholdersRoot';

  // Mount Hokage Rock placeholder slabs inside the swappable anchor group
  replaceHokageRock(buildHokagePlaceholderSlabs());
  root.add(hokageRockAnchor);

  // Central Hokage Tower
  root.add(buildHokageTower());

  // Arched crimson main bridge spanning X=0 (Z=+43 to +63, width 8m, peak Y=4.6m)
  const mainBridge = STAGE_ANCHORS.mainBridge;
  root.add(
    buildArchedBridge({
      name: 'MainCrimsonBridge',
      x: mainBridge.x,
      zStart: mainBridge.zStart,
      zEnd: mainBridge.zEnd,
      width: mainBridge.width,
      bankY: STAGE_ANCHORS.canal.bankY,
      peakY: mainBridge.peakY,
      girderColor: '#8D2820',
      railColor: '#B13227',
      deckColor: '#936F4E',
      postCount: 7,
      includeGiboshi: true,
    })
  );

  // 2 smaller distant canal bridges at X = -58 and X = +62
  STAGE_ANCHORS.sideBridges.forEach((sb, idx) => {
    root.add(
      buildArchedBridge({
        name: `SideCanalBridge_${idx + 1}`,
        x: sb.x,
        zStart: sb.zStart,
        zEnd: sb.zEnd,
        width: sb.width,
        bankY: STAGE_ANCHORS.canal.bankY,
        peakY: sb.peakY,
        girderColor: '#693B31',
        railColor: '#774236',
        deckColor: '#7D6046',
        postCount: 5,
        includeGiboshi: false,
      })
    );
  });

  // 3 simple wooden boat massings moored near the canal steps
  const boats = STAGE_ANCHORS.boatMoorings.map((spec, idx) => {
    const boat = buildWoodenBoat(spec, idx);
    root.add(boat);
    return { boat, baseY: spec.y, phase: idx * 2.1 };
  });

  // 36 Japanese-roofed massing houses
  const { housesGroup, houseFootprints } = buildVillageHouses();
  root.add(housesGroup);

  scene.add(root);

  return {
    placeholdersRoot: root,
    hokageRockAnchor,
    houseFootprints,
    updatePlaceholders(elapsedTime) {
      // Gentle idle water bobbing on the 3 moored boats
      for (const entry of boats) {
        entry.boat.position.y = entry.baseY + Math.sin(elapsedTime * 1.35 + entry.phase) * 0.04;
        entry.boat.rotation.z = Math.sin(elapsedTime * 0.9 + entry.phase) * 0.015;
      }
    },
  };
}
