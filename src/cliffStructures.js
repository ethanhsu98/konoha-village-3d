import * as THREE from 'three';
import { GeometryBatcher, createPBRMaterial } from './assets.js';
import { getCliffSurfaceZ } from './terrain.js';

/**
 * Helper to create a timber beam connecting two 3D points accurately (for diagonal struts,
 * inclined stair stringers, and sloped handrails).
 */
function createBeamBetween(pA, pB, thicknessX, thicknessY, mat) {
  const dir = new THREE.Vector3().subVectors(pB, pA);
  const len = dir.length();
  const mid = new THREE.Vector3().addVectors(pA, pB).multiplyScalar(0.5);
  const geo = new THREE.BoxGeometry(thicknessX, thicknessY, len);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(mid);
  mesh.lookAt(pB);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Builds a cantilevered cliffside lookout pavilion firmly embedded into the rock face
 * using getCliffSurfaceZ(x, y), with deep diagonal rock-anchored struts, stilted posts,
 * timber deck, guardrails, shoji/plaster shelter core, and traditional pitched roof.
 */
function addLookoutPavilion(parent, spec, mats) {
  const { x, y, width, depth, wallH, roofColorMat } = spec;
  const rockZ = getCliffSurfaceZ(x, y);
  // Rear embeds 2.2m inside rock face; front cantilevers cleanly outward
  const rearZ = rockZ - 2.2;
  const frontZ = rockZ + depth;
  const fullDepth = frontZ - rearZ;
  const centerZ = (rearZ + frontZ) * 0.5;

  const addBox = (w, h, d, mat, px, py, pz, cast = true, receive = true) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(px, py, pz);
    m.castShadow = cast;
    m.receiveShadow = receive;
    parent.add(m);
  };

  // Heavy cantilevered deck platform & perimeter joists
  addBox(width, 0.28, fullDepth, mats.deck, x, y, centerZ);
  addBox(width + 0.24, 0.34, 0.3, mats.cedar, x, y - 0.28, frontZ - 0.22);
  addBox(width + 0.24, 0.34, 0.3, mats.cedar, x, y - 0.28, rockZ + 0.4);

  // Stilted vertical drop posts + diagonal support knees firmly embedded into rock below
  const strutCols = [-width * 0.44, 0, width * 0.44];
  for (const ox of strutCols) {
    const sx = x + ox;
    const dropY = y - 5.2;
    const lowerRockZ = getCliffSurfaceZ(sx, dropY) - 2.4;

    // Short front stilt stub under main front girder
    const frontTop = new THREE.Vector3(sx, y - 0.28, frontZ - 0.24);
    const frontKnee = new THREE.Vector3(sx, y - 2.3, frontZ - 0.38);
    const rockFoot = new THREE.Vector3(sx, dropY, lowerRockZ);

    parent.add(createBeamBetween(frontTop, frontKnee, 0.32, 0.32, mats.cedar));
    // Primary diagonal rock-anchored cantilever knee brace
    parent.add(createBeamBetween(frontTop, rockFoot, 0.34, 0.34, mats.cedar));
    // Secondary lower strut bracing knee back into cliff wall
    parent.add(
      createBeamBetween(
        frontKnee,
        new THREE.Vector3(sx, dropY - 1.4, getCliffSurfaceZ(sx, dropY - 1.4) - 2.5),
        0.28,
        0.28,
        mats.cedar
      )
    );
    // Horizontal cross-beam locking back into rock
    parent.add(
      createBeamBetween(
        frontTop,
        new THREE.Vector3(sx, y - 0.28, rearZ),
        0.3,
        0.32,
        mats.cedar
      )
    );
  }
  // Lateral X-brace tying outer stilt knees together
  parent.add(
    createBeamBetween(
      new THREE.Vector3(x - width * 0.44, y - 0.35, frontZ - 0.3),
      new THREE.Vector3(x + width * 0.44, y - 2.2, frontZ - 0.38),
      0.2,
      0.2,
      mats.cedar
    )
  );
  parent.add(
    createBeamBetween(
      new THREE.Vector3(x + width * 0.44, y - 0.35, frontZ - 0.3),
      new THREE.Vector3(x - width * 0.44, y - 2.2, frontZ - 0.38),
      0.2,
      0.2,
      mats.cedar
    )
  );

  // Front & side deck guardrails
  const railH = 1.12;
  addBox(width + 0.12, 0.12, 0.14, mats.cedar, x, y + railH, frontZ - 0.1);
  addBox(width + 0.12, 0.08, 0.1, mats.cedar, x, y + railH * 0.56, frontZ - 0.1);
  for (let i = 0; i <= 4; i++) {
    const px = THREE.MathUtils.lerp(x - width * 0.46, x + width * 0.46, i / 4);
    addBox(0.14, railH, 0.14, mats.cedar, px, y + railH * 0.5, frontZ - 0.1);
  }

  // Timber pavilion shelter body set slightly back on deck
  const houseW = width * 0.72;
  const houseD = Math.min(fullDepth * 0.62, depth + 1.2);
  const houseZ = frontZ - houseD * 0.5 - 0.85;

  // Enclosed rear/mid shelter box (warm weathered plaster + timber corner columns)
  addBox(houseW, wallH, houseD, mats.plaster, x, y + wallH * 0.5 + 0.12, houseZ);
  for (const cx of [-houseW * 0.5, houseW * 0.5]) {
    for (const cz of [-houseD * 0.5, houseD * 0.5]) {
      addBox(0.24, wallH + 0.2, 0.24, mats.cedar, x + cx, y + wallH * 0.5 + 0.12, houseZ + cz);
    }
  }
  // Front shoji/window band & lintel beam
  addBox(houseW * 0.68, wallH * 0.46, 0.14, mats.window, x, y + wallH * 0.58 + 0.12, houseZ + houseD * 0.5 + 0.03, false, false);
  addBox(houseW + 0.32, 0.22, houseD + 0.32, mats.cedar, x, y + wallH + 0.14, houseZ);

  // Small warm veranda lantern dot tucked under the pavilion front eave (glows at night)
  if (mats.lantern) {
    addBox(0.32, 0.44, 0.32, mats.lantern, x + houseW * 0.36, y + wallH - 0.35, frontZ - 0.36, false, false);
  }

  // Traditional pitched hip roof overhanging the lookout veranda
  const roofH = 2.05;
  const hipGeo = new THREE.ConeGeometry(Math.SQRT1_2, roofH, 4);
  hipGeo.rotateY(Math.PI / 4);
  const hipMesh = new THREE.Mesh(hipGeo, roofColorMat);
  hipMesh.scale.set(houseW + 2.2, 1.0, houseD + 2.4);
  hipMesh.position.set(x, y + wallH + roofH * 0.5 + 0.08, houseZ + 0.2);
  hipMesh.castShadow = true;
  hipMesh.receiveShadow = true;
  parent.add(hipMesh);

  // Roof ridge beam cap
  addBox(houseW * 0.48, 0.22, 0.26, mats.cedar, x, y + wallH + roofH + 0.04, houseZ + 0.2);

  return { x, y, frontZ, rockZ };
}

/**
 * Builds a cantilevered cliffside walkway or zig-zag stairway connecting two (x, y)
 * anchor points along the cliff flank, sampling getCliffSurfaceZ() along every bay
 * so decks, diagonal struts, and stairs follow the rock contours with zero floating.
 */
function addCliffCatwalkSpan(parent, startPt, endPt, mats, opts = {}) {
  const { width = 2.5, isStair = true } = opts;
  const dx = endPt.x - startPt.x;
  const dy = endPt.y - startPt.y;
  const spanLen = Math.hypot(dx, dy);
  const bays = Math.max(2, Math.round(spanLen / 5.2));

  // Sample centerline vertices projected cleanly out from rock face
  const pts = [];
  for (let i = 0; i <= bays; i++) {
    const t = i / bays;
    const x = THREE.MathUtils.lerp(startPt.x, endPt.x, t);
    const y = THREE.MathUtils.lerp(startPt.y, endPt.y, t);
    const rz = getCliffSurfaceZ(x, y);
    pts.push({
      x,
      y,
      rockZ: rz,
      outerZ: rz + width + 0.4,
      innerZ: rz - 1.8,
    });
  }

  for (let i = 0; i < bays; i++) {
    const a = pts[i];
    const b = pts[i + 1];

    const aOuter = new THREE.Vector3(a.x, a.y, a.outerZ);
    const bOuter = new THREE.Vector3(b.x, b.y, b.outerZ);
    const aInner = new THREE.Vector3(a.x, a.y, a.innerZ);
    const bInner = new THREE.Vector3(b.x, b.y, b.innerZ);

    // Outer & inner sloped timber stringer beams
    parent.add(createBeamBetween(aOuter, bOuter, 0.26, 0.34, mats.cedar));
    parent.add(createBeamBetween(aInner, bInner, 0.24, 0.32, mats.cedar));

    // Guardrail top & mid bars along the exposed outer edge
    const railH = 1.08;
    parent.add(
      createBeamBetween(
        new THREE.Vector3(a.x, a.y + railH, a.outerZ),
        new THREE.Vector3(b.x, b.y + railH, b.outerZ),
        0.12,
        0.12,
        mats.cedar
      )
    );
    parent.add(
      createBeamBetween(
        new THREE.Vector3(a.x, a.y + railH * 0.54, a.outerZ),
        new THREE.Vector3(b.x, b.y + railH * 0.54, b.outerZ),
        0.09,
        0.09,
        mats.cedar
      )
    );

    // Individual stair treads (when climbing) or continuous plank deck (when level)
    if (isStair && Math.abs(b.y - a.y) > 0.6) {
      const treads = Math.max(4, Math.round(Math.hypot(b.x - a.x, b.y - a.y) / 0.95));
      for (let s = 0; s < treads; s++) {
        const st = (s + 0.5) / treads;
        const tx = THREE.MathUtils.lerp(a.x, b.x, st);
        const ty = THREE.MathUtils.lerp(a.y, b.y, st);
        const tzOut = THREE.MathUtils.lerp(a.outerZ, b.outerZ, st);
        const tzIn = THREE.MathUtils.lerp(a.innerZ, b.innerZ, st);
        const tDepth = Math.max(width, tzOut - tzIn);
        const tread = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.14, tDepth), mats.deck);
        tread.position.set(tx, ty + 0.08, (tzOut + tzIn) * 0.5);
        tread.castShadow = true;
        tread.receiveShadow = true;
        parent.add(tread);
      }
    } else {
      const midA = new THREE.Vector3(a.x, a.y + 0.1, (a.outerZ + a.innerZ) * 0.5);
      const midB = new THREE.Vector3(b.x, b.y + 0.1, (b.outerZ + b.innerZ) * 0.5);
      parent.add(createBeamBetween(midA, midB, width + 1.2, 0.2, mats.deck));
    }

    // Vertical guardrail post + rock-embedded diagonal support strut at each bay joint
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.16, railH + 0.2, 0.16), mats.cedar);
    post.position.set(a.x, a.y + railH * 0.5, a.outerZ);
    post.castShadow = true;
    parent.add(post);

    // Transverse deck support joist driven back into rock
    parent.add(createBeamBetween(aOuter, aInner, 0.22, 0.26, mats.cedar));

    // Diagonal brace knee from outer stringer down into cliff face
    const footY = a.y - 4.0;
    const footZ = getCliffSurfaceZ(a.x, footY) - 2.3;
    parent.add(
      createBeamBetween(
        new THREE.Vector3(a.x, a.y - 0.16, a.outerZ - 0.08),
        new THREE.Vector3(a.x, footY, footZ),
        0.24,
        0.26,
        mats.cedar
      )
    );
  }

  // Final end post & diagonal strut
  const last = pts[pts.length - 1];
  const endPost = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.28, 0.16), mats.cedar);
  endPost.position.set(last.x, last.y + 0.54, last.outerZ);
  endPost.castShadow = true;
  parent.add(endPost);

  const lastFootY = last.y - 4.0;
  parent.add(
    createBeamBetween(
      new THREE.Vector3(last.x, last.y - 0.16, last.outerZ - 0.08),
      new THREE.Vector3(last.x, lastFootY, getCliffSurfaceZ(last.x, lastFootY) - 2.3),
      0.24,
      0.26,
      mats.cedar
    )
  );
}

/**
 * Builds flanking cliffside wooden catwalks, zig-zag stairways, diagonal rock-anchored struts,
 * guardrails, and 4 stilted lookout pavilions strictly outside the 5 Hokage slots
 * (left flank X < -64, right flank X > +64).
 * All parts merge by material into ~5 draw calls total.
 *
 * @param {THREE.Scene} scene
 * @returns {{ cliffStructuresGroup: THREE.Group }}
 */
export function createCliffStructures(scene) {
  const mats = {
    cedar: createPBRMaterial('dark_planks', {
      color: '#483426',
      roughness: 0.88,
      metalness: 0.02,
    }),
    deck: createPBRMaterial('dark_planks', {
      color: '#6B523D',
      roughness: 0.86,
      metalness: 0.0,
    }),
    roofDark: createPBRMaterial('roof_tiles', {
      color: '#5B3A30',
      roughness: 0.82,
      metalness: 0.04,
    }),
    plaster: createPBRMaterial('white_stucco', {
      color: '#CFC4B0',
      roughness: 0.9,
      metalness: 0.0,
    }),
    window: new THREE.MeshStandardMaterial({
      color: '#2A2520',
      emissive: '#FFBE6B',
      emissiveIntensity: 0.0,
      roughness: 0.45,
      metalness: 0.12,
    }),
    lantern: new THREE.MeshStandardMaterial({
      color: '#FFE7BD',
      emissive: '#FFA242',
      emissiveIntensity: 0.55,
      roughness: 0.45,
      metalness: 0.0,
    }),
  };
  mats.cedar.name = 'CliffCedar';
  mats.deck.name = 'CliffDeck';
  mats.roofDark.name = 'CliffPavilionRoof';
  mats.plaster.name = 'CliffPavilionPlaster';
  mats.window.name = 'CliffPavilionWindow';
  mats.lantern.name = 'CliffPavilionLantern';

  const raw = new THREE.Group();

  // -------------------------------------------------------------------------
  // LEFT FLANK (X < -64): 2 stilted lookout pavilions + zig-zag stairs + upper catwalk
  // -------------------------------------------------------------------------
  addLookoutPavilion(raw, {
    x: -75,
    y: 21,
    width: 7.4,
    depth: 4.1,
    wallH: 3.1,
    roofColorMat: mats.roofDark,
  }, mats);

  addLookoutPavilion(raw, {
    x: -102,
    y: 39,
    width: 8.0,
    depth: 4.4,
    wallH: 3.3,
    roofColorMat: mats.roofDark,
  }, mats);

  // Lower approach zig-zag stairway from ground/lower ledge up to Left Pavilion 1
  addCliffCatwalkSpan(raw, { x: -67, y: 12.5 }, { x: -73, y: 21.0 }, mats, { width: 2.3, isStair: true });
  // Mid zig-zag climbing from Left Pavilion 1 -> switchback landing -> Left Pavilion 2
  addCliffCatwalkSpan(raw, { x: -78, y: 21.0 }, { x: -91, y: 30.0 }, mats, { width: 2.4, isStair: true });
  addCliffCatwalkSpan(raw, { x: -91, y: 30.0 }, { x: -98, y: 39.0 }, mats, { width: 2.4, isStair: true });
  // Upper cantilevered lookout walkway continuing up-left along the upper cliff strata
  addCliffCatwalkSpan(raw, { x: -106, y: 39.0 }, { x: -120, y: 49.0 }, mats, { width: 2.3, isStair: true });
  addCliffCatwalkSpan(raw, { x: -120, y: 49.0 }, { x: -129, y: 49.2 }, mats, { width: 2.5, isStair: false });

  // -------------------------------------------------------------------------
  // RIGHT FLANK (X > +64): 2 stilted lookout pavilions + zig-zag stairs + cantilevered catwalk
  // -------------------------------------------------------------------------
  addLookoutPavilion(raw, {
    x: 75,
    y: 24,
    width: 7.4,
    depth: 4.1,
    wallH: 3.1,
    roofColorMat: mats.roofDark,
  }, mats);

  addLookoutPavilion(raw, {
    x: 99,
    y: 38,
    width: 8.0,
    depth: 4.3,
    wallH: 3.2,
    roofColorMat: mats.roofDark,
  }, mats);

  // Approach stair climbing up from lower right terrace to Right Pavilion 1
  addCliffCatwalkSpan(raw, { x: 68, y: 15.0 }, { x: 73, y: 24.0 }, mats, { width: 2.3, isStair: true });
  // Connecting diagonal stair + landing from Right Pavilion 1 to Right Pavilion 2
  addCliffCatwalkSpan(raw, { x: 78, y: 24.0 }, { x: 88, y: 31.2 }, mats, { width: 2.4, isStair: true });
  addCliffCatwalkSpan(raw, { x: 88, y: 31.2 }, { x: 96, y: 38.0 }, mats, { width: 2.4, isStair: true });
  // Upper right cantilevered watch catwalk
  addCliffCatwalkSpan(raw, { x: 103, y: 38.0 }, { x: 115, y: 45.2 }, mats, { width: 2.3, isStair: true });
  addCliffCatwalkSpan(raw, { x: 115, y: 45.2 }, { x: 123, y: 45.4 }, mats, { width: 2.4, isStair: false });

  // Merge all cliff catwalks, struts, stairs, guardrails, and 4 pavilions by material (~6 draw calls)
  const batcher = new GeometryBatcher();
  batcher.addObjectTree(raw, { disposeSources: true, namePrefix: 'CliffCatwalks' });

  const cliffStructuresGroup = batcher.buildGroup('CliffStructures');
  scene.add(cliffStructuresGroup);

  return {
    cliffStructuresGroup,
    cliffWindowMat: mats.window,
    cliffLanternMat: mats.lantern,
  };
}
