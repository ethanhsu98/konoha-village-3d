import * as THREE from 'three';
import { GeometryBatcher, createPBRMaterial } from './assets.js';
import { STAGE_ANCHORS } from './terrain.js';

/**
 * Generates a subtle procedural wooden plank CanvasTexture for the bridge deck
 * so cross-plank joints read crisply in Bridge Street and Hero Aerial views.
 */
function makeBridgeDeckTexture(size = 256) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#977352';
  ctx.fillRect(0, 0, size, size);

  const planks = 12;
  const plankH = size / planks;
  for (let i = 0; i < planks; i++) {
    const shade = ((i * 37) % 19) - 9;
    ctx.fillStyle = `rgb(${152 + shade}, ${115 + Math.round(shade * 0.8)}, ${82 + Math.round(shade * 0.6)})`;
    ctx.fillRect(0, i * plankH + 1, size, plankH - 2);
    ctx.fillStyle = 'rgba(42, 26, 16, 0.42)';
    ctx.fillRect(0, i * plankH, size, 1.5);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 1);
  return tex;
}

const BRIDGE_DECK_THICKNESS = 0.24;

/**
 * Evaluates the exact top surface Y (in meters) of the arched vermilion main bridge
 * or either weathered cedar side bridge at world (x, z), or returns null if (x, z)
 * is not over any bridge deck. Shared with src/walkMode.js so Walk Mode eye height
 * stays accurately ~1.75m above the wooden planks across the entire arch crest.
 *
 * @param {number} x
 * @param {number} z
 * @returns {number | null}
 */
export function getBridgeDeckTopY(x, z) {
  const bankY = STAGE_ANCHORS.canal.bankY;
  const bridges = [STAGE_ANCHORS.mainBridge, ...STAGE_ANCHORS.sideBridges];

  for (let i = 0; i < bridges.length; i++) {
    const b = bridges[i];
    if (Math.abs(x - b.x) <= b.width * 0.5 && z >= b.zStart && z <= b.zEnd) {
      const zMid = (b.zStart + b.zEnd) * 0.5;
      const halfSpan = (b.zEnd - b.zStart) * 0.5;
      const t = THREE.MathUtils.clamp((z - zMid) / halfSpan, -1, 1);
      const archCenterY = bankY + (b.peakY - bankY) * (1 - t * t);
      // Account for the plank box half-thickness (0.12m) along the tilted deck normal
      const slope = (-2 * (b.peakY - bankY) * t) / halfSpan;
      const topOffset = (BRIDGE_DECK_THICKNESS * 0.5) * Math.sqrt(1 + slope * slope);
      return archCenterY + topOffset;
    }
  }
  return null;
}

/**
 * Returns the world positions of all wooden canal dock mooring posts (resting on the
 * stone quay platforms at Y = 0.28m) for Stage 5B grounded Contact AO placement.
 *
 * @returns {Array<{ x: number, y: number, z: number, radius: number }>}
 */
export function getDockPostPositions() {
  const landings = [
    ...STAGE_ANCHORS.boatMoorings.map((m) => ({ x: m.stepX, bank: m.bank })),
    { x: -12.0, bank: 'north' },
  ];
  const posts = [];
  for (const { x, bank } of landings) {
    const dir = bank === 'north' ? 1 : -1;
    const edgeZ = bank === 'north' ? STAGE_ANCHORS.canal.zMin : STAGE_ANCHORS.canal.zMax;
    for (const bx of [-0.15, 1.25, 2.65]) {
      posts.push({
        x: x + bx,
        y: 0.28, // Stone quay top surface (-0.56 + 1.68 / 2)
        z: edgeZ + dir * 2.02,
        radius: 0.62,
      });
    }
  }
  return posts;
}

/**
 * Adds an arched Japanese bridge into the provided GeometryBatcher.
 */
function addArchedBridgeToBatcher(batcher, opts) {
  const {
    x,
    zStart,
    zEnd,
    width,
    bankY,
    peakY,
    postCount,
    deckMat,
    girderMat,
    railMat,
    stoneMat,
    finialMat,
    lanternFrameMat,
    lanternCoreMat,
    includeGiboshi,
    includeCornerLanterns,
  } = opts;

  const span = zEnd - zStart;
  const zMid = (zStart + zEnd) * 0.5;
  const halfSpan = span * 0.5;
  const segs = 24;
  const deckY = (t) => bankY + (peakY - bankY) * (1 - t * t);

  const raw = new THREE.Group();
  const addPart = (geo, mat, pos, rot = [0, 0, 0], cast = true, receive = true) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(pos[0], pos[1], pos[2]);
    m.rotation.set(rot[0], rot[1], rot[2]);
    m.castShadow = cast;
    m.receiveShadow = receive;
    raw.add(m);
    return m;
  };

  // Curved plank deck, arched side girders, under-deck cross-beams & curved railings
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

    // Plank deck segment
    addPart(new THREE.BoxGeometry(width, 0.24, segLen), deckMat, [x, cy, cz], [pitch, 0, 0]);

    // Periodic transverse timber joist under the deck
    if (i % 3 === 1) {
      addPart(new THREE.BoxGeometry(width + 0.55, 0.22, 0.24), girderMat, [x, cy - 0.34, cz], [pitch, 0, 0]);
    }

    // Side structural arched beams + curved top/mid/bottom railings
    for (const side of [-1, 1]) {
      const gx = x + side * (width * 0.5 - 0.14);
      addPart(new THREE.BoxGeometry(0.44, 0.86, segLen), girderMat, [gx, cy - 0.44, cz], [pitch, 0, 0]);
      // Lower curved arch rib flange
      addPart(new THREE.BoxGeometry(0.56, 0.18, segLen), railMat, [gx, cy - 0.88, cz], [pitch, 0, 0]);

      // Curved railing bars (prominent rounded-feel top rail + mid rail + base curb)
      addPart(new THREE.BoxGeometry(0.28, 0.2, segLen), railMat, [gx, cy + 1.2, cz], [pitch, 0, 0]);
      addPart(new THREE.BoxGeometry(0.2, 0.13, segLen), railMat, [gx, cy + 0.72, cz], [pitch, 0, 0]);
      addPart(new THREE.BoxGeometry(0.26, 0.18, segLen), railMat, [gx, cy + 0.22, cz], [pitch, 0, 0]);
    }
  }

  // Turned brass giboshi profile (reused across all main bridge posts)
  const giboshiProfile = [
    new THREE.Vector2(0.0, 0.0),
    new THREE.Vector2(0.19, 0.0),
    new THREE.Vector2(0.18, 0.16),
    new THREE.Vector2(0.14, 0.24),
    new THREE.Vector2(0.2, 0.36),
    new THREE.Vector2(0.17, 0.5),
    new THREE.Vector2(0.08, 0.6),
    new THREE.Vector2(0.0, 0.68),
  ];

  // Vertical railing posts + brass giboshi finials + 4 corner lanterns on end posts
  for (let p = 0; p < postCount; p++) {
    const t = -1 + (p / (postCount - 1)) * 2;
    const pz = zMid + t * halfSpan;
    const py = deckY(t);
    const isEndPost = p === 0 || p === postCount - 1;

    for (const side of [-1, 1]) {
      const px = x + side * (width * 0.5 - 0.14);
      const postH = isEndPost && includeCornerLanterns ? 1.62 : 1.48;
      addPart(new THREE.BoxGeometry(0.3, postH, 0.3), railMat, [px, py + postH * 0.5 - 0.05, pz]);

      // Brass post collar near deck base
      if (includeGiboshi && finialMat) {
        addPart(new THREE.BoxGeometry(0.35, 0.16, 0.35), finialMat, [px, py + 0.16, pz], [0, 0, 0], false, true);
      }

      if (includeCornerLanterns && isEndPost && lanternFrameMat && lanternCoreMat) {
        // Traditional Japanese wooden/bronze bridge corner lantern with emissive core
        const lBaseY = py + postH - 0.04;
        addPart(new THREE.BoxGeometry(0.48, 0.12, 0.48), lanternFrameMat, [px, lBaseY + 0.06, pz]);
        // Warm emissive paper-screen lantern core (boosted smoothly in Sunset & Night)
        addPart(new THREE.BoxGeometry(0.34, 0.46, 0.34), lanternCoreMat, [px, lBaseY + 0.35, pz], [0, 0, 0], false, false);
        if (opts.lanternPositions) {
          opts.lanternPositions.push(new THREE.Vector3(px, lBaseY + 0.36, pz));
        }
        // 4 corner mullion struts around the glowing core
        for (const ox of [-0.18, 0.18]) {
          for (const oz of [-0.18, 0.18]) {
            addPart(new THREE.BoxGeometry(0.06, 0.5, 0.06), lanternFrameMat, [px + ox, lBaseY + 0.35, pz + oz], [0, 0, 0], false, false);
          }
        }
        // Miniature flared pagoda lantern cap roof + finial
        addPart(new THREE.ConeGeometry(0.48, 0.32, 4), lanternFrameMat, [px, lBaseY + 0.74, pz], [0, Math.PI / 4, 0]);
        if (finialMat) {
          addPart(new THREE.SphereGeometry(0.08, 8, 6), finialMat, [px, lBaseY + 0.94, pz], [0, 0, 0], false, false);
        }
      } else if (includeGiboshi && finialMat) {
        // Brass giboshi onion-bulb post finial
        const gibGeo = new THREE.LatheGeometry(giboshiProfile, 14);
        gibGeo.computeVertexNormals();
        addPart(gibGeo, finialMat, [px, py + 1.42, pz]);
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
      const bx = x + side * (width * 0.5 - 0.14);
      addPart(new THREE.BoxGeometry(0.11, 0.94, 0.11), railMat, [bx, by + 0.64, bz], [0, 0, 0], false, true);
    }
  }

  // Stepped stone bank abutments anchoring bridge ends cleanly into canal retaining walls
  for (const az of [zStart + 0.65, zEnd - 0.65]) {
    addPart(new THREE.BoxGeometry(width + 1.0, 2.25, 1.85), stoneMat, [x, 1.02, az]);
    addPart(new THREE.BoxGeometry(width + 1.35, 0.24, 2.1), stoneMat, [x, 2.08, az]);
  }

  batcher.addObjectTree(raw, { disposeSources: true, namePrefix: opts.namePrefix || 'Bridge' });
}

/**
 * Computes explicit clearance-safe world placement for each moored canal boat
 * against its dock steps, stone quay face, embankment wall, and canal waterline (Y = 0.0m),
 * pushing each boat cleanly outward into open water (+2.0m past the outermost step edge)
 * and shifting laterally beside the flat quay so passengers step sideways with zero overlap.
 */
function computeClearedBoatPlacement(spec) {
  const dir = spec.bank === 'north' ? 1 : -1;
  const edgeZ = spec.bank === 'north' ? STAGE_ANCHORS.canal.zMin : STAGE_ANCHORS.canal.zMax;

  // Dock geometry extents from embankment wall (edgeZ):
  const stepOuterOffset = 2.15; // Outermost stone stair riser edge from embankment wall
  const quayOuterOffset = 2.38; // Timber fender rail outer edge from embankment wall
  const boatHalfWidth = 1.06;   // Boat gunwale half-width including slight roll/yaw
  const sideStepGap = 0.78;     // Clear water gap between quay fender and nearest gunwale

  // Push boat centerline at least +2.05m past outermost step edge AND boatHalfWidth + sideStepGap past quay
  const centerOffset = Math.max(stepOuterOffset + 2.08, quayOuterOffset + boatHalfWidth + sideStepGap);
  const clearZ = edgeZ + dir * centerOffset;

  // Shift laterally beside the flat boarding quay (away from steps at stepX - 1.55 and well clear of bridge at X=0)
  const lateralShift = spec.stepX < 0 ? -1.4 : 1.35;
  const clearX = spec.stepX + lateralShift;

  return {
    x: clearX,
    y: STAGE_ANCHORS.canal.waterY,
    z: clearZ,
    rotY: spec.rotY * 0.5, // Subtle natural mooring angle without swinging into quay
    dir,
    edgeZ,
    quayOuterZ: edgeZ + dir * quayOuterOffset,
    bowPost: new THREE.Vector3(spec.stepX - 0.15, 0.92, edgeZ + dir * 2.02),
    sternPost: new THREE.Vector3(spec.stepX + 2.65, 0.92, edgeZ + dir * 2.02),
  };
}

/**
 * Adds upgraded stone dock steps & mooring quays meeting Y = 0.0m cleanly at every
 * boat mooring (plus an opposite north landing), weathered wooden mooring posts,
 * and slack catenary mooring ropes securing each boat to its dock.
 */
function addStoneDockStepsToBatcher(batcher, stoneMat, cedarMat, ropeMat, clearedMoorings) {
  const raw = new THREE.Group();
  const addPart = (geo, mat, pos, cast = true, receive = true) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(pos[0], pos[1], pos[2]);
    m.castShadow = cast;
    m.receiveShadow = receive;
    raw.add(m);
  };

  const landings = [
    ...STAGE_ANCHORS.boatMoorings.map((m) => ({ x: m.stepX, bank: m.bank })),
    { x: -12.0, bank: 'north' },
  ];

  for (const { x, bank } of landings) {
    const dir = bank === 'north' ? 1 : -1;
    const edgeZ = bank === 'north' ? STAGE_ANCHORS.canal.zMin : STAGE_ANCHORS.canal.zMax;

    // Submerged/waterline stone quay platform meeting water surface Y = 0.0m cleanly
    addPart(new THREE.BoxGeometry(6.2, 1.68, 2.3), stoneMat, [x, -0.56, edgeZ + dir * 1.15]);

    // 7 solid stone dock steps descending from bank coping (Y = 2.0m) right down to Y = 0.0m
    const stepCount = 7;
    for (let s = 0; s < stepCount; s++) {
      const t = s / (stepCount - 1);
      const topY = THREE.MathUtils.lerp(1.96, 0.06, t);
      const h = topY + 0.25;
      const stepZ = edgeZ + dir * THREE.MathUtils.lerp(0.18, 1.98, t);
      addPart(new THREE.BoxGeometry(2.05, h, 0.36), stoneMat, [x - 1.58, topY - h * 0.5, stepZ]);
    }

    // Low stone stair curb flanking the dock steps
    addPart(new THREE.BoxGeometry(0.32, 1.35, 2.15), stoneMat, [x - 2.72, 0.9, edgeZ + dir * 1.08]);

    // Weathered wooden mooring posts driven into canal bed along dock edge
    for (const bx of [-0.15, 1.25, 2.65]) {
      addPart(new THREE.CylinderGeometry(0.14, 0.16, 2.35, 10), cedarMat, [x + bx, 0.12, edgeZ + dir * 2.02]);
      // Rope wrap collar near post crown
      const wrap = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.035, 6, 12), ropeMat);
      wrap.position.set(x + bx, 0.92, edgeZ + dir * 2.02);
      wrap.rotation.x = Math.PI / 2;
      raw.add(wrap);
    }
    // Timber fender rail along stone quay outer face (at edgeZ + dir * 2.38)
    addPart(new THREE.BoxGeometry(6.0, 0.18, 0.14), cedarMat, [x, 0.24, edgeZ + dir * 2.31]);
  }

  // Slack catenary mooring ropes tying each boat's bow & stern cleats cleanly to its dock posts
  for (const m of clearedMoorings) {
    const cosR = Math.cos(m.rotY);
    const sinR = Math.sin(m.rotY);
    const toBoatWorld = (lx, ly, lz) =>
      new THREE.Vector3(
        m.x + lx * cosR + lz * sinR,
        m.y + ly,
        m.z - lx * sinR + lz * cosR
      );

    // Cleats on the dock-facing gunwale near bow (-2.55) and stern (+2.35)
    const gunwaleSide = -m.dir * 0.88;
    const bowCleat = toBoatWorld(-2.55, 0.66, gunwaleSide);
    const sternCleat = toBoatWorld(2.35, 0.66, gunwaleSide);

    const pairs = [
      [m.bowPost, bowCleat],
      [m.sternPost, sternCleat],
    ];
    for (const [pStart, pEnd] of pairs) {
      const mid = new THREE.Vector3().addVectors(pStart, pEnd).multiplyScalar(0.5);
      mid.y = Math.min(pStart.y, pEnd.y) - 0.24; // Natural slack catenary sag
      const curve = new THREE.QuadraticBezierCurve3(pStart, mid, pEnd);
      const ropeGeo = new THREE.TubeGeometry(curve, 10, 0.032, 6, false);
      const ropeMesh = new THREE.Mesh(ropeGeo, ropeMat);
      ropeMesh.castShadow = false;
      ropeMesh.receiveShadow = true;
      raw.add(ropeMesh);
    }
  }

  batcher.addObjectTree(raw, { disposeSources: true, namePrefix: 'CanalDocks' });
}

/**
 * Builds an upgraded wooden Japanese canal boat with upturned bow/stern, planked sides,
 * curved internal wooden ribs, thwarts/benches, cargo crates, and optional woven bamboo canopy.
 * Parts are merged by material inside the boat's group so the boat bobs smoothly at minimal draws.
 */
function buildUpgradedCanalBoat(spec, index, mats) {
  const raw = new THREE.Group();
  const addPart = (geo, mat, pos = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1], cast = true, receive = true) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(pos[0], pos[1], pos[2]);
    m.rotation.set(rot[0], rot[1], rot[2]);
    m.scale.set(scale[0], scale[1], scale[2]);
    m.castShadow = cast;
    m.receiveShadow = receive;
    raw.add(m);
  };

  // Flat-bottomed tapered keel & hull floor
  const floorShape = new THREE.Shape();
  floorShape.moveTo(-3.65, 0);
  floorShape.lineTo(-2.55, 0.86);
  floorShape.lineTo(2.25, 0.96);
  floorShape.lineTo(3.55, 0.28);
  floorShape.lineTo(3.55, -0.28);
  floorShape.lineTo(2.25, -0.96);
  floorShape.lineTo(-2.55, -0.86);
  floorShape.closePath();

  const floorGeo = new THREE.ExtrudeGeometry(floorShape, {
    depth: 0.26,
    bevelEnabled: true,
    bevelSize: 0.05,
    bevelThickness: 0.05,
    bevelSegments: 2,
  });
  floorGeo.rotateX(-Math.PI / 2);
  floorGeo.translate(0, -0.06, 0);
  addPart(floorGeo, mats.hull);

  // Flared side hull planks & gunwales on port and starboard
  const sidePts = [
    [-3.55, 0.0, 0.45],
    [-2.55, 0.88, 0.36],
    [0.0, 0.98, 0.32],
    [2.25, 0.94, 0.38],
    [3.52, 0.32, 0.48],
  ];
  for (const side of [-1, 1]) {
    for (let i = 0; i < sidePts.length - 1; i++) {
      const [x0, z0, h0] = sidePts[i];
      const [x1, z1, h1] = sidePts[i + 1];
      const dx = x1 - x0;
      const dz = (z1 - z0) * side;
      const len = Math.hypot(dx, dz) + 0.05;
      const yaw = -Math.atan2(dz, dx);
      const midX = (x0 + x1) * 0.5;
      const midZ = ((z0 + z1) * 0.5) * side;
      const midH = (h0 + h1) * 0.5;

      // Flared hull plank wall
      addPart(
        new THREE.BoxGeometry(len, 0.52, 0.1),
        mats.hull,
        [midX, midH, midZ],
        [side * 0.18, yaw, 0]
      );
      // Lighter cedar gunwale cap rail
      addPart(
        new THREE.BoxGeometry(len, 0.12, 0.16),
        mats.trim,
        [midX, midH + 0.28, midZ + side * 0.05],
        [0, yaw, 0]
      );
    }
  }

  // Upturned bow prow & stern transom plate
  addPart(new THREE.BoxGeometry(0.65, 0.52, 0.62), mats.hull, [-3.42, 0.42, 0], [0, 0, -0.34]);
  addPart(new THREE.BoxGeometry(0.22, 0.56, 0.72), mats.hull, [3.48, 0.46, 0], [0, 0, 0.18]);

  // Curved internal wooden ribs spanning port-to-starboard inside the hull
  const ribXs = [-2.2, -1.4, -0.6, 0.2, 1.0, 1.8, 2.5];
  for (const rx of ribXs) {
    const widthScale = rx < -1.8 || rx > 2.0 ? 0.76 : 0.94;
    // Lower half-torus arc forming a curved wooden rib along hull floor & sides
    addPart(
      new THREE.TorusGeometry(0.88, 0.055, 6, 14, Math.PI),
      mats.trim,
      [rx, 0.52, 0],
      [0, Math.PI / 2, Math.PI],
      [widthScale, 0.46, 1],
      false,
      true
    );
  }

  // Interior floorboards, thwart benches & wooden cargo crate/barrel props
  addPart(new THREE.BoxGeometry(4.4, 0.08, 1.38), mats.trim, [-0.1, 0.22, 0]);
  for (const bx of [-1.75, 0.35, 1.9]) {
    addPart(new THREE.BoxGeometry(0.42, 0.12, 1.62), mats.trim, [bx, 0.56, 0]);
  }
  addPart(new THREE.BoxGeometry(0.72, 0.48, 0.58), mats.crate, [1.22, 0.5, 0.24]);
  addPart(new THREE.CylinderGeometry(0.24, 0.22, 0.52, 10), mats.crate, [1.18, 0.52, -0.32]);

  // Woven arched bamboo/timber canopy on ONE designated boat (matching Stage 2A spec)
  if (spec.hasCanopy) {
    // Arched curved bamboo canopy ribs + woven roof shell
    const canopyGeo = new THREE.CylinderGeometry(1.04, 1.04, 3.5, 16, 1, true, 0, Math.PI);
    canopyGeo.rotateZ(Math.PI / 2);
    addPart(canopyGeo, mats.canopy, [-0.35, 1.18, 0], [0, 0, 0], [1, 0.76, 1]);

    // Curved interior canopy ribs
    for (const cx of [-2.0, -1.18, -0.35, 0.48, 1.3]) {
      addPart(
        new THREE.TorusGeometry(1.02, 0.045, 6, 16, Math.PI),
        mats.hull,
        [cx, 1.18, 0],
        [0, Math.PI / 2, 0],
        [1, 0.76, 1],
        false,
        true
      );
    }

    // 4 canopy corner posts + navy valance cloth trim
    for (const px of [-1.98, 1.28]) {
      for (const pz of [-0.9, 0.9]) {
        addPart(new THREE.CylinderGeometry(0.05, 0.055, 1.12, 8), mats.hull, [px, 1.05, pz]);
      }
    }
    for (const sz of [-1.02, 1.02]) {
      addPart(new THREE.BoxGeometry(3.52, 0.22, 0.04), mats.cloth, [-0.35, 1.24, sz], [0, 0, 0], [1, 1, 1], false, true);
    }
  }

  // Merge all static pieces of this boat by material (~3–4 draws per boat)
  const batcher = new GeometryBatcher();
  batcher.addObjectTree(raw, { disposeSources: true, namePrefix: `Boat${index + 1}` });

  const boatGroup = batcher.buildGroup(`CanalBoat_${index + 1}`);
  boatGroup.position.set(spec.x, spec.y, spec.z);
  boatGroup.rotation.y = spec.rotY;
  return boatGroup;
}

/**
 * Builds the main lacquered vermilion bridge, 2 darker weathered cedar side bridges,
 * stone dock steps down to Y = 0.0m, and 3 upgraded canal boats.
 *
 * @param {THREE.Scene} scene
 * @returns {{ bridgeRoot: THREE.Group, lanternCoreMaterial: THREE.MeshStandardMaterial, updateBridgeAndWaterfront: (elapsed: number) => void }}
 */
export function createBridgesAndWaterfront(scene) {
  const bridgeRoot = new THREE.Group();
  bridgeRoot.name = 'BridgesAndWaterfront';

  // Main vermilion bridge materials (calibrated Stage 2A lacquer + brass giboshi)
  const mainVermilionMat = createPBRMaterial('dark_planks', {
    color: '#A93B2B',
    roughness: 0.58,
    metalness: 0.08,
  });
  mainVermilionMat.name = 'BridgeVermilion';

  const mainGirderMat = createPBRMaterial('dark_planks', {
    color: '#862B1F',
    roughness: 0.64,
    metalness: 0.06,
  });
  mainGirderMat.name = 'BridgeVermilionDark';

  const mainDeckMat = createPBRMaterial('dark_planks', {
    map: makeBridgeDeckTexture(256),
    roughness: 0.85,
    metalness: 0.02,
  });
  mainDeckMat.name = 'BridgeDeckPlanks';

  const brassFinialMat = new THREE.MeshStandardMaterial({
    color: '#C59D4B',
    roughness: 0.32,
    metalness: 0.78,
  });
  brassFinialMat.name = 'BridgeBrassGiboshi';

  const lanternFrameMat = new THREE.MeshStandardMaterial({
    color: '#2F2722',
    roughness: 0.62,
    metalness: 0.36,
  });
  lanternFrameMat.name = 'BridgeLanternFrame';

  // Warm emissive bridge corner lantern core (#FFB85C -> 2.4 intensity in Night)
  const lanternCoreMat = new THREE.MeshStandardMaterial({
    color: '#FFF1D0',
    emissive: '#FFB85C',
    emissiveIntensity: 0.65,
    roughness: 0.45,
    metalness: 0.0,
  });
  lanternCoreMat.name = 'BridgeLanternCore';
  lanternCoreMat.userData.nightLantern = true;

  // Darker weathered cedar for the 2 distant side bridges so the central vermilion bridge is focal
  const cedarDarkMat = createPBRMaterial('dark_planks', {
    color: '#4B3629',
    roughness: 0.88,
    metalness: 0.02,
  });
  cedarDarkMat.name = 'SideBridgeCedar';

  const cedarDeckMat = createPBRMaterial('dark_planks', {
    color: '#6B523E',
    roughness: 0.9,
    metalness: 0.0,
  });
  cedarDeckMat.name = 'SideBridgeDeck';

  const stoneMat = createPBRMaterial('cobblestone_01', {
    color: '#8E8A82',
    roughness: 0.91,
    metalness: 0.02,
  });
  stoneMat.name = 'BridgeStone';

  // Merge all static bridges + stone docks by material into ~9 draw calls total!
  const staticBatcher = new GeometryBatcher();
  const cornerLanternPositions = [];

  const mainBridge = STAGE_ANCHORS.mainBridge;
  addArchedBridgeToBatcher(staticBatcher, {
    namePrefix: 'MainBridge',
    x: mainBridge.x,
    zStart: mainBridge.zStart,
    zEnd: mainBridge.zEnd,
    width: mainBridge.width,
    bankY: STAGE_ANCHORS.canal.bankY,
    peakY: mainBridge.peakY,
    postCount: 7,
    deckMat: mainDeckMat,
    girderMat: mainGirderMat,
    railMat: mainVermilionMat,
    stoneMat,
    finialMat: brassFinialMat,
    lanternFrameMat,
    lanternCoreMat,
    lanternPositions: cornerLanternPositions,
    includeGiboshi: true,
    includeCornerLanterns: true,
  });

  STAGE_ANCHORS.sideBridges.forEach((sb, idx) => {
    addArchedBridgeToBatcher(staticBatcher, {
      namePrefix: `SideBridge${idx + 1}`,
      x: sb.x,
      zStart: sb.zStart,
      zEnd: sb.zEnd,
      width: sb.width,
      bankY: STAGE_ANCHORS.canal.bankY,
      peakY: sb.peakY,
      postCount: 5,
      deckMat: cedarDeckMat,
      girderMat: cedarDarkMat,
      railMat: cedarDarkMat,
      stoneMat,
      finialMat: null,
      lanternFrameMat: null,
      lanternCoreMat: null,
      includeGiboshi: false,
      includeCornerLanterns: false,
    });
  });

  const ropeMat = new THREE.MeshStandardMaterial({
    color: '#A9926E',
    roughness: 0.94,
    metalness: 0.0,
  });
  ropeMat.name = 'MooringRope';

  // Compute explicit non-overlapping water clearances for all 3 moored boats
  const clearedMoorings = STAGE_ANCHORS.boatMoorings.map((spec) => ({
    ...spec,
    ...computeClearedBoatPlacement(spec),
  }));

  addStoneDockStepsToBatcher(staticBatcher, stoneMat, cedarDarkMat, ropeMat, clearedMoorings);
  bridgeRoot.add(staticBatcher.buildGroup('MergedBridgesAndDocks'));

  // Lightweight additive radial glow halo sprites around the 4 bridge corner lanterns (hidden in daytime)
  const haloCanvas = document.createElement('canvas');
  haloCanvas.width = 128;
  haloCanvas.height = 128;
  const hctx = haloCanvas.getContext('2d');
  const hgrad = hctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  hgrad.addColorStop(0.0, 'rgba(255, 224, 152, 0.95)');
  hgrad.addColorStop(0.32, 'rgba(255, 176, 82, 0.48)');
  hgrad.addColorStop(0.68, 'rgba(255, 132, 42, 0.14)');
  hgrad.addColorStop(1.0, 'rgba(255, 110, 28, 0.0)');
  hctx.fillStyle = hgrad;
  hctx.fillRect(0, 0, 128, 128);
  const haloTex = new THREE.CanvasTexture(haloCanvas);
  haloTex.colorSpace = THREE.SRGBColorSpace;

  const bridgeHaloMat = new THREE.SpriteMaterial({
    map: haloTex,
    color: '#FFC070',
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const bridgeHaloGroup = new THREE.Group();
  bridgeHaloGroup.name = 'BridgeLanternHalos';
  bridgeHaloGroup.visible = false;
  for (const pos of cornerLanternPositions) {
    const sprite = new THREE.Sprite(bridgeHaloMat);
    sprite.position.copy(pos);
    sprite.scale.set(2.9, 2.9, 1);
    bridgeHaloGroup.add(sprite);
  }
  bridgeRoot.add(bridgeHaloGroup);

  // 3 upgraded moored canal boats positioned in clear water with zero dock/step overlap
  const boatMats = {
    hull: createPBRMaterial('dark_planks', { color: '#4B3223', roughness: 0.86, metalness: 0.02 }),
    trim: createPBRMaterial('dark_planks', { color: '#735137', roughness: 0.84, metalness: 0.0 }),
    crate: createPBRMaterial('dark_planks', { color: '#9D7B51', roughness: 0.88, metalness: 0.0 }),
    canopy: new THREE.MeshStandardMaterial({ color: '#B89764', roughness: 0.88, side: THREE.DoubleSide }),
    cloth: new THREE.MeshStandardMaterial({ color: '#243C4A', roughness: 0.9 }),
  };
  boatMats.hull.name = 'BoatHull';
  boatMats.trim.name = 'BoatTrim';
  boatMats.crate.name = 'BoatCrate';
  boatMats.canopy.name = 'BoatCanopy';
  boatMats.cloth.name = 'BoatValance';

  const animatedBoats = clearedMoorings.map((spec, idx) => {
    const boat = buildUpgradedCanalBoat(spec, idx, boatMats);
    bridgeRoot.add(boat);
    return { boat, baseY: spec.y, phase: idx * 2.1 };
  });

  scene.add(bridgeRoot);

  return {
    bridgeRoot,
    lanternCoreMaterial: lanternCoreMat,
    bridgeHaloGroup,
    bridgeHaloMat,
    clearedMoorings,
    updateBridgeAndWaterfront(elapsedTime) {
      for (const entry of animatedBoats) {
        entry.boat.position.y = entry.baseY + Math.sin(elapsedTime * 1.35 + entry.phase) * 0.035;
        entry.boat.rotation.z = Math.sin(elapsedTime * 0.9 + entry.phase) * 0.014;
      }
    },
  };
}
