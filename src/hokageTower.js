import * as THREE from 'three';
import { GeometryBatcher, createPBRMaterial, ensureUV1 } from './assets.js';
import { STAGE_ANCHORS } from './terrain.js';

/**
 * Draws a crisp 512x512 procedural CanvasTexture for the Hokage Residence "火" plaque:
 * brick-red lacquered field (#B84435) with bold brushed calligraphy "火" in #23201E.
 * Uses explicit calligraphic bezier brush strokes so the kanji looks authentic and
 * identical on every platform (including mobile Safari and Linux) without system font drift.
 */
function makeFirePlaqueTexture(size = 512) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const cx = size * 0.5;
  const cy = size * 0.5;

  // Brick-red field (#B84435) with subtle warm radial shading
  ctx.fillStyle = '#B84435';
  ctx.fillRect(0, 0, size, size);

  const grad = ctx.createRadialGradient(cx - 24, cy - 30, size * 0.08, cx, cy, size * 0.5);
  grad.addColorStop(0, 'rgba(218, 108, 82, 0.22)');
  grad.addColorStop(0.78, 'rgba(148, 42, 32, 0.06)');
  grad.addColorStop(1, 'rgba(72, 18, 14, 0.36)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Subtle painted ring groove inside the raised outer bezel
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.468, 0, Math.PI * 2);
  ctx.lineWidth = 7;
  ctx.strokeStyle = 'rgba(35, 32, 30, 0.24)';
  ctx.stroke();

  // Bold brushed calligraphy "火" in #23201E (normalized 0..512 coordinate space)
  ctx.fillStyle = '#23201E';

  // 1. Central sweeping main stroke (top-center curving gracefully down-left)
  ctx.beginPath();
  ctx.moveTo(238, 88);
  ctx.bezierCurveTo(260, 82, 286, 94, 290, 110);
  ctx.bezierCurveTo(283, 134, 279, 178, 276, 224);
  ctx.bezierCurveTo(271, 298, 232, 370, 118, 418);
  ctx.bezierCurveTo(106, 422, 100, 414, 110, 404);
  ctx.bezierCurveTo(194, 344, 232, 278, 237, 206);
  ctx.bezierCurveTo(240, 160, 236, 118, 230, 98);
  ctx.closePath();
  ctx.fill();

  // 2. Right sweeping leg (branching out from lower-center spine to bottom-right flare)
  ctx.beginPath();
  ctx.moveTo(256, 240);
  ctx.bezierCurveTo(294, 298, 350, 348, 418, 386);
  ctx.bezierCurveTo(426, 392, 414, 418, 382, 424);
  ctx.bezierCurveTo(352, 428, 336, 410, 314, 378);
  ctx.bezierCurveTo(286, 338, 264, 294, 246, 258);
  ctx.closePath();
  ctx.fill();

  // 3. Left flame dot/flick (thick teardrop leaning inward on upper-left)
  ctx.beginPath();
  ctx.moveTo(148, 174);
  ctx.bezierCurveTo(164, 176, 174, 210, 166, 248);
  ctx.bezierCurveTo(160, 272, 136, 278, 124, 260);
  ctx.bezierCurveTo(116, 242, 128, 212, 136, 186);
  ctx.bezierCurveTo(139, 177, 143, 173, 148, 174);
  ctx.closePath();
  ctx.fill();

  // 4. Right flame brush flick (angled downward-left toward center spine)
  ctx.beginPath();
  ctx.moveTo(366, 152);
  ctx.bezierCurveTo(392, 162, 404, 182, 390, 198);
  ctx.bezierCurveTo(362, 224, 330, 244, 302, 258);
  ctx.bezierCurveTo(292, 261, 288, 254, 296, 246);
  ctx.bezierCurveTo(322, 218, 344, 188, 354, 158);
  ctx.closePath();
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Builds the canon-proportioned Hokage Residence centered at STAGE_ANCHORS.hokageTower.
 * Proportions referenced to base diameter D = 22m (1.0 D):
 *  - Raised octagonal stone plinth + wide front stairs (+Z) + low flanking annex wings
 *  - Lower cylindrical crimson hall: 1.0 D wide, 0.45 D tall (#7D2E28), timber columns,
 *    recessed windows with #DFD5C3 mullions, exposed eave rafters
 *  - Wide flared conical terracotta-red tile roof: 1.28 D outer eave, 0.26 D tall (#A85538)
 *    with radial standing tile ribs
 *  - Upper cylindrical stucco drum gallery: 0.62 D wide, 0.32 D tall (#DFD5C3), wrap-around
 *    railing, 12 evenly spaced tapered off-white vertical chimney pillars + rooftop vents
 *  - Front-facing circular "火" plaque: 0.34 D diameter at roof/drum junction facing +Z
 *
 * All static geometry is merged by material via GeometryBatcher (~10 draw calls total).
 *
 * @param {THREE.Scene} scene
 * @returns {{ towerGroup: THREE.Group }}
 */
export function createHokageTower(scene) {
  const anchor = STAGE_ANCHORS.hokageTower;
  const D = anchor.baseDiameter ?? 22.0; // 1.0 D = 22m
  const R = D * 0.5;                     // 11.0m
  const lowerH = D * 0.45;               // 9.9m
  const roofOuterR = (D * 1.28) * 0.5;   // 14.08m
  const roofH = D * 0.26;                // 5.72m
  const upperR = (D * 0.62) * 0.5;       // 6.82m
  const upperH = D * 0.32;               // 7.04m
  const plaqueR = (D * 0.34) * 0.5;      // 3.74m

  // Plinth top sits 1.0m above the Y=3.6m plaza (world Y = 4.6m)
  const plinthTopWorldY = STAGE_ANCHORS.plaza.y + 1.0;

  // Materials (PBR slots ready for Stage 4 Poly Haven 1K drop-ins; zero 404 fetches now)
  const stoneMat = createPBRMaterial('cobblestone_01', {
    color: '#9C9589',
    roughness: 0.9,
    metalness: 0.02,
  });
  stoneMat.name = 'TowerStone';

  const crimsonMat = createPBRMaterial('dark_planks', {
    color: '#7D2E28',
    roughness: 0.68,
    metalness: 0.05,
    repeat: [6, 2],
  });
  crimsonMat.name = 'TowerCrimson';

  const darkTimberMat = createPBRMaterial('dark_planks', {
    color: '#3F271E',
    roughness: 0.82,
    metalness: 0.04,
  });
  darkTimberMat.name = 'TowerDarkTimber';

  const roofMat = createPBRMaterial('roof_tiles', {
    color: '#A85538',
    roughness: 0.78,
    metalness: 0.05,
    repeat: [5, 2],
  });
  roofMat.name = 'TowerTerracottaRoof';

  const stuccoMat = createPBRMaterial('white_stucco', {
    color: '#DFD5C3',
    roughness: 0.88,
    metalness: 0.0,
  });
  stuccoMat.name = 'TowerStucco';

  const pillarMat = createPBRMaterial('white_stucco', {
    color: '#ECE6D9',
    roughness: 0.82,
    metalness: 0.02,
  });
  pillarMat.name = 'TowerChimneyPillars';

  const metalCapMat = new THREE.MeshStandardMaterial({
    color: '#3A3B3D',
    roughness: 0.56,
    metalness: 0.32,
  });
  metalCapMat.name = 'TowerMetalTrim';

  const windowMat = new THREE.MeshStandardMaterial({
    color: '#1B242E',
    emissive: '#FFBE6B',
    emissiveIntensity: 0.0,
    roughness: 0.18,
    metalness: 0.35,
    envMapIntensity: 1.2,
  });
  windowMat.name = 'TowerGlass';

  const plaqueRimMat = createPBRMaterial('white_stucco', {
    color: '#E6DFD1',
    roughness: 0.72,
    metalness: 0.02,
  });
  plaqueRimMat.name = 'TowerPlaqueRim';

  const plaqueFaceTex = makeFirePlaqueTexture(512);
  const plaqueFaceMat = new THREE.MeshStandardMaterial({
    map: plaqueFaceTex,
    emissive: '#FFCCAA',
    emissiveMap: plaqueFaceTex,
    emissiveIntensity: 0.0,
    roughness: 0.58,
    metalness: 0.04,
  });
  plaqueFaceMat.name = 'TowerPlaqueFace';

  // Assemble into a temporary hierarchy, then merge by material into ~10 draw calls
  const raw = new THREE.Group();
  const addPart = (geo, mat, pos = [0, 0, 0], rot = [0, 0, 0], cast = true, receive = true) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(pos[0], pos[1], pos[2]);
    m.rotation.set(rot[0], rot[1], rot[2]);
    m.castShadow = cast;
    m.receiveShadow = receive;
    raw.add(m);
    return m;
  };

  // -------------------------------------------------------------------------
  // 1. Raised octagonal stone plinth + wide front stairs (+Z) + annex wings
  // -------------------------------------------------------------------------
  addPart(
    new THREE.CylinderGeometry(13.5, 14.1, 1.35, 8),
    stoneMat,
    [0, -0.675, 0],
    [0, Math.PI / 8, 0]
  );
  // Upper stone molding lip around plinth edge
  addPart(
    new THREE.CylinderGeometry(13.7, 13.7, 0.16, 8),
    stoneMat,
    [0, -0.06, 0],
    [0, Math.PI / 8, 0]
  );

  // Wide monumental front stone stairs descending to plaza along +Z
  const stepCount = 6;
  const stairWidth = 7.4;
  for (let s = 0; s < stepCount; s++) {
    const t = s / (stepCount - 1);
    const stepH = 1.0 - t * 0.84;
    const stepZ = 12.6 + s * 0.52;
    addPart(
      new THREE.BoxGeometry(stairWidth, stepH, 0.56),
      stoneMat,
      [0, -1.0 + stepH * 0.5, stepZ]
    );
  }
  // Flanking stone stair cheek walls
  for (const side of [-1, 1]) {
    addPart(
      new THREE.BoxGeometry(0.65, 1.15, 3.3),
      stoneMat,
      [side * (stairWidth * 0.5 + 0.32), -0.46, 13.95]
    );
  }

  // Low flanking annex wings on -X and +X (kept neatly inside 18m plaza)
  for (const side of [-1, 1]) {
    const wx = side * 12.1;
    const wz = -2.4;
    const wingW = 5.4;
    const wingD = 7.4;
    const wingH = 5.0;

    // Stone wing foundation
    addPart(new THREE.BoxGeometry(wingW + 0.4, 1.15, wingD + 0.4), stoneMat, [wx, -0.58, wz]);
    // Crimson paneled wing wall
    addPart(new THREE.BoxGeometry(wingW, wingH, wingD), crimsonMat, [wx, wingH * 0.5, wz]);
    // Timber corner posts & cornice
    for (const dx of [-wingW * 0.5, wingW * 0.5]) {
      for (const dz of [-wingD * 0.5, wingD * 0.5]) {
        addPart(new THREE.BoxGeometry(0.28, wingH, 0.28), darkTimberMat, [wx + dx, wingH * 0.5, wz + dz]);
      }
    }
    addPart(new THREE.BoxGeometry(wingW + 0.22, 0.24, wingD + 0.22), darkTimberMat, [wx, wingH - 0.12, wz]);

    // Front (+Z) wing windows with warm stucco mullions
    for (const ox of [-1.2, 1.2]) {
      addPart(new THREE.BoxGeometry(1.45, 1.8, 0.16), stuccoMat, [wx + ox, 2.7, wz + wingD * 0.5 + 0.04]);
      addPart(new THREE.BoxGeometry(1.18, 1.5, 0.22), windowMat, [wx + ox, 2.7, wz + wingD * 0.5 + 0.05]);
      addPart(new THREE.BoxGeometry(0.1, 1.5, 0.26), stuccoMat, [wx + ox, 2.7, wz + wingD * 0.5 + 0.06]);
      addPart(new THREE.BoxGeometry(1.18, 0.1, 0.26), stuccoMat, [wx + ox, 2.7, wz + wingD * 0.5 + 0.06]);
    }

    // Sloped terracotta wing roof leaning cleanly away from main hall
    const roofMesh = addPart(
      new THREE.BoxGeometry(wingW + 1.3, 0.34, wingD + 1.2),
      roofMat,
      [wx + side * 0.35, wingH + 0.72, wz],
      [0, 0, -side * 0.26]
    );
    roofMesh.castShadow = true;
    // Standing ribs along wing roof
    for (let r = -3; r <= 3; r++) {
      addPart(
        new THREE.BoxGeometry(wingW + 1.32, 0.14, 0.14),
        roofMat,
        [wx + side * 0.35, wingH + 0.9, wz + r * 1.18],
        [0, 0, -side * 0.26],
        false,
        true
      );
    }
  }

  // -------------------------------------------------------------------------
  // 2. Lower cylindrical crimson wood-paneled hall (1.0 D wide, 0.45 D tall)
  // -------------------------------------------------------------------------
  addPart(new THREE.CylinderGeometry(R, R, lowerH, 36), crimsonMat, [0, lowerH * 0.5, 0]);

  // Horizontal dark timber plinth base rail, mid-story belt, and top frieze beam
  for (const by of [0.22, lowerH * 0.48, lowerH - 0.26]) {
    addPart(new THREE.CylinderGeometry(R + 0.18, R + 0.18, 0.34, 36), darkTimberMat, [0, by, 0]);
  }

  // 24 vertical darker timber columns + recessed windows with #DFD5C3 wooden mullions
  const colCount = 24;
  for (let i = 0; i < colCount; i++) {
    const ang = (i / colCount) * Math.PI * 2;
    const cx = Math.sin(ang) * (R + 0.1);
    const cz = Math.cos(ang) * (R + 0.1);
    addPart(new THREE.BoxGeometry(0.36, lowerH, 0.34), darkTimberMat, [cx, lowerH * 0.5, cz], [0, ang, 0]);

    // Bay center angle between columns
    const bAng = ang + Math.PI / colCount;
    const bx = Math.sin(bAng) * (R + 0.02);
    const bz = Math.cos(bAng) * (R + 0.02);
    const isFrontEntrance = Math.abs(Math.sin(bAng)) < 0.3 && Math.cos(bAng) > 0.9;
    const isAnnexCovered = Math.abs(Math.sin(bAng)) > 0.84 && Math.cos(bAng) < 0.28 && Math.cos(bAng) > -0.58;

    for (const wy of [2.65, 7.15]) {
      if (wy < 4.5 && (isFrontEntrance || isAnnexCovered)) continue;
      // Outer stucco/wood mullion frame
      addPart(new THREE.BoxGeometry(1.52, 2.05, 0.18), stuccoMat, [bx, wy, bz], [0, bAng, 0], false, true);
      // Recessed dark window glass
      addPart(new THREE.BoxGeometry(1.26, 1.76, 0.22), windowMat, [bx, wy, bz], [0, bAng, 0], false, false);
      // Cross wooden mullions (#DFD5C3)
      addPart(new THREE.BoxGeometry(0.09, 1.76, 0.27), stuccoMat, [bx, wy, bz], [0, bAng, 0], false, false);
      addPart(new THREE.BoxGeometry(1.26, 0.09, 0.27), stuccoMat, [bx, wy, bz], [0, bAng, 0], false, false);
      // Dark timber sill
      addPart(new THREE.BoxGeometry(1.72, 0.16, 0.34), darkTimberMat, [bx, wy - 1.06, bz], [0, bAng, 0], false, true);
    }
  }

  // Front entrance portico facing +Z
  const porticoZ = R + 1.2;
  addPart(new THREE.BoxGeometry(6.6, 4.6, 2.6), crimsonMat, [0, 2.3, porticoZ]);
  addPart(new THREE.BoxGeometry(3.4, 3.2, 0.28), windowMat, [0, 1.6, porticoZ + 1.24]);
  addPart(new THREE.BoxGeometry(3.75, 0.24, 0.34), darkTimberMat, [0, 3.3, porticoZ + 1.24]);
  for (const px of [-3.1, -1.85, 1.85, 3.1]) {
    addPart(new THREE.BoxGeometry(0.32, 4.6, 0.32), darkTimberMat, [px, 2.3, porticoZ + 1.24]);
  }
  addPart(new THREE.BoxGeometry(7.6, 0.34, 3.6), roofMat, [0, 4.88, porticoZ + 0.35], [0.24, 0, 0]);
  addPart(new THREE.BoxGeometry(7.6, 0.16, 0.24), darkTimberMat, [0, 4.46, porticoZ + 2.02]);

  // -------------------------------------------------------------------------
  // 3. Exposed eave rafters + wide flared conical terracotta-red tile roof
  //    (outer eave diameter 1.28 D = 28.16m, height 0.26 D = 5.72m)
  // -------------------------------------------------------------------------
  const eaveY = lowerH - 0.55;         // 9.35m
  const roofPeakY = eaveY + roofH;     // 15.07m

  // 40 radial exposed timber rafters tucked under the wide roof overhang
  const rafterCount = 40;
  for (let i = 0; i < rafterCount; i++) {
    const ang = (i / rafterCount) * Math.PI * 2;
    const midR = (R + roofOuterR - 0.35) * 0.5;
    const spanR = roofOuterR - R + 0.5;
    const g = new THREE.Group();
    g.rotation.y = ang;
    const rMesh = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.22, spanR), darkTimberMat);
    rMesh.position.set(0, eaveY + 0.22, midR);
    rMesh.rotation.x = 0.42;
    rMesh.castShadow = false;
    rMesh.receiveShadow = true;
    g.add(rMesh);
    raw.add(g);
  }

  // Smooth flared pagoda profile (wound bottom-to-top for outward/upward normals!)
  const roofProfile = [
    new THREE.Vector2(upperR - 0.2, eaveY - 0.1),
    new THREE.Vector2(roofOuterR - 0.08, eaveY - 0.08),
    new THREE.Vector2(roofOuterR, eaveY + 0.24),
    new THREE.Vector2(THREE.MathUtils.lerp(roofOuterR, upperR, 0.22), eaveY + roofH * 0.18),
    new THREE.Vector2(THREE.MathUtils.lerp(roofOuterR, upperR, 0.48), eaveY + roofH * 0.44),
    new THREE.Vector2(THREE.MathUtils.lerp(roofOuterR, upperR, 0.74), eaveY + roofH * 0.73),
    new THREE.Vector2(upperR + 0.05, roofPeakY),
    new THREE.Vector2(upperR - 0.35, roofPeakY),
  ];
  const mainRoofGeo = new THREE.LatheGeometry(roofProfile, 48);
  mainRoofGeo.computeVertexNormals();
  addPart(mainRoofGeo, roofMat, [0, 0, 0]);

  // Dark fascia lip along the underside of the flared eave
  addPart(new THREE.CylinderGeometry(roofOuterR - 0.05, roofOuterR, 0.24, 48, 1, true), darkTimberMat, [0, eaveY + 0.04, 0]);

  // 48 radial standing tile ribs descending down the conical roof slope
  const ribCount = 48;
  const ribDr = roofOuterR - (upperR + 0.15);
  const ribDy = roofPeakY - (eaveY + 0.25);
  const ribLen = Math.hypot(ribDr, ribDy);
  const ribPitch = Math.atan2(ribDy, ribDr); // Angle above horizontal
  const ribMidR = (roofOuterR + upperR + 0.15) * 0.5;
  const ribMidY = (roofPeakY + eaveY + 0.25) * 0.5 + 0.14;

  for (let i = 0; i < ribCount; i++) {
    const ang = (i / ribCount) * Math.PI * 2;
    const g = new THREE.Group();
    g.rotation.y = ang;
    const rib = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.18, ribLen), roofMat);
    rib.position.set(0, ribMidY, ribMidR);
    rib.rotation.x = ribPitch;
    rib.castShadow = false;
    rib.receiveShadow = true;
    g.add(rib);
    raw.add(g);
  }

  // -------------------------------------------------------------------------
  // 4. Upper cylindrical drum gallery (0.62 D wide, 0.32 D tall, #DFD5C3 stucco)
  //    + wrap-around railing + 12 evenly spaced tapered chimney-like pillars
  // -------------------------------------------------------------------------
  const drumBaseY = roofPeakY - 0.9;        // 14.17m (seated cleanly into cone top)
  const drumTopY = drumBaseY + upperH;      // 21.21m

  addPart(new THREE.CylinderGeometry(upperR, upperR, upperH, 36), stuccoMat, [0, drumBaseY + upperH * 0.5, 0]);

  // Dark timber upper/lower drum trim rings
  addPart(new THREE.CylinderGeometry(upperR + 0.12, upperR + 0.12, 0.28, 36), darkTimberMat, [0, drumBaseY + 1.05, 0]);
  addPart(new THREE.CylinderGeometry(upperR + 0.12, upperR + 0.12, 0.26, 36), darkTimberMat, [0, drumTopY - 0.22, 0]);

  // Gallery walk-deck ring & wrap-around railing around the base of the upper drum
  const railR = upperR + 1.15;
  const deckY = drumBaseY + 0.72;
  addPart(new THREE.CylinderGeometry(railR + 0.12, railR + 0.12, 0.22, 36), darkTimberMat, [0, deckY, 0]);
  // Top & mid continuous railing rings
  addPart(new THREE.TorusGeometry(railR, 0.08, 8, 40), darkTimberMat, [0, deckY + 1.02, 0], [Math.PI / 2, 0, 0]);
  addPart(new THREE.TorusGeometry(railR, 0.055, 6, 40), darkTimberMat, [0, deckY + 0.54, 0], [Math.PI / 2, 0, 0]);
  // 24 vertical railing posts around the gallery deck
  for (let i = 0; i < 24; i++) {
    const ang = (i / 24) * Math.PI * 2;
    addPart(
      new THREE.BoxGeometry(0.14, 1.06, 0.14),
      darkTimberMat,
      [Math.sin(ang) * railR, deckY + 0.53, Math.cos(ang) * railR],
      [0, ang, 0]
    );
  }

  // Upper drum recessed framed windows with cream (#DFD5C3) wooden mullions & thin sills (skip front +Z plaque sector)
  for (let i = 0; i < 12; i++) {
    const ang = (i / 12) * Math.PI * 2;
    if (Math.cos(ang) > 0.85) continue;
    const g = new THREE.Group();
    g.rotation.y = ang;
    const wy = drumBaseY + upperH * 0.55;
    const wr = upperR + 0.04;

    const pushLocal = (geo, mat, lx, ly, lz, cast = false, receive = true) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(lx, ly, lz);
      m.castShadow = cast;
      m.receiveShadow = receive;
      g.add(m);
    };

    // Dark recessed reveal casing backing
    pushLocal(new THREE.BoxGeometry(1.56, 2.0, 0.16), darkTimberMat, 0, wy, wr - 0.02);
    // Recessed dark glass pane
    pushLocal(new THREE.BoxGeometry(1.3, 1.72, 0.16), windowMat, 0, wy, wr + 0.04, false, false);
    // Cream (#DFD5C3) outer wooden window casing (top, bottom, left, right)
    pushLocal(new THREE.BoxGeometry(1.56, 0.14, 0.24), stuccoMat, 0, wy + 0.93, wr + 0.06);
    pushLocal(new THREE.BoxGeometry(1.56, 0.14, 0.24), stuccoMat, 0, wy - 0.93, wr + 0.06);
    pushLocal(new THREE.BoxGeometry(0.13, 1.78, 0.24), stuccoMat, -0.71, wy, wr + 0.06);
    pushLocal(new THREE.BoxGeometry(0.13, 1.78, 0.24), stuccoMat, 0.71, wy, wr + 0.06);
    // Cream (#DFD5C3) cross wooden mullions (vertical + horizontal muntin bars)
    pushLocal(new THREE.BoxGeometry(0.09, 1.74, 0.22), stuccoMat, 0, wy, wr + 0.08, false, false);
    pushLocal(new THREE.BoxGeometry(1.32, 0.09, 0.22), stuccoMat, 0, wy + 0.08, wr + 0.08, false, false);
    // Thin projecting dark timber sill & header lintel
    pushLocal(new THREE.BoxGeometry(1.76, 0.12, 0.34), darkTimberMat, 0, wy - 1.04, wr + 0.1);
    pushLocal(new THREE.BoxGeometry(1.72, 0.1, 0.28), darkTimberMat, 0, wy + 1.04, wr + 0.08);

    raw.add(g);
  }

  // Upper terracotta eave collar & stepped flat parapet roof cap
  const upperEaveProfile = [
    new THREE.Vector2(0.0, drumTopY - 0.15),
    new THREE.Vector2(upperR + 1.25, drumTopY - 0.15),
    new THREE.Vector2(upperR + 1.3, drumTopY + 0.12),
    new THREE.Vector2(upperR + 0.3, drumTopY + 0.72),
    new THREE.Vector2(upperR - 0.8, drumTopY + 1.25),
    new THREE.Vector2(0.0, drumTopY + 1.25),
  ];
  const upperRoofGeo = new THREE.LatheGeometry(upperEaveProfile, 36);
  upperRoofGeo.computeVertexNormals();
  addPart(upperRoofGeo, roofMat, [0, 0, 0]);

  const roofDeckY = drumTopY + 1.25;
  addPart(new THREE.CylinderGeometry(upperR - 0.85, upperR - 0.85, 0.35, 32), stuccoMat, [0, roofDeckY + 0.15, 0]);

  // 12 evenly spaced tapered off-white vertical chimney-like pillars extending slightly above upper eave
  const pillarCount = 12;
  const pillarRingR = upperR - 0.55; // 6.27m — hugging the upper drum rim
  const pillarBaseY = drumTopY - 2.2;
  const pillarH = 5.4;
  for (let i = 0; i < pillarCount; i++) {
    // Offset by 15° so pillars frame the front "火" plaque symmetrically without hiding directly behind center
    const ang = ((i + 0.5) / pillarCount) * Math.PI * 2;
    const px = Math.sin(ang) * pillarRingR;
    const pz = Math.cos(ang) * pillarRingR;
    addPart(
      new THREE.CylinderGeometry(0.32, 0.52, pillarH, 12),
      pillarMat,
      [px, pillarBaseY + pillarH * 0.5, pz]
    );
    addPart(
      new THREE.CylinderGeometry(0.39, 0.39, 0.24, 12),
      metalCapMat,
      [px, pillarBaseY + pillarH + 0.08, pz]
    );
  }

  // Subtle rooftop mechanical vent housing & louvered skylight cupola in center of roof cap
  addPart(new THREE.CylinderGeometry(2.3, 2.5, 0.85, 16), stuccoMat, [0, roofDeckY + 0.65, 0]);
  addPart(new THREE.ConeGeometry(2.75, 0.95, 16), roofMat, [0, roofDeckY + 1.5, 0]);
  for (const [vx, vz] of [[-2.9, -1.6], [2.9, -1.6], [0, -3.2]]) {
    addPart(new THREE.BoxGeometry(1.1, 0.65, 1.1), metalCapMat, [vx, roofDeckY + 0.55, vz]);
  }

  // -------------------------------------------------------------------------
  // 5. Front-facing circular "火" plaque (diameter 0.34 D = 7.48m, facing +Z)
  // -------------------------------------------------------------------------
  const plaqueY = drumBaseY + 2.35; // Junction of flared conical roof & upper stucco drum
  const plaqueZ = upperR + 1.32;

  // Raised beveled outer frame ring (#E6DFD1)
  const rimProfile = [
    new THREE.Vector2(plaqueR - 0.42, -0.32),
    new THREE.Vector2(plaqueR, -0.32),
    new THREE.Vector2(plaqueR + 0.06, 0.16),
    new THREE.Vector2(plaqueR - 0.16, 0.36),
    new THREE.Vector2(plaqueR - 0.44, 0.36),
    new THREE.Vector2(plaqueR - 0.44, 0.18),
  ];
  const rimGeo = new THREE.LatheGeometry(rimProfile, 48);
  rimGeo.computeVertexNormals();
  // Rotate LatheGeometry so its Y axis faces +Z
  addPart(rimGeo, plaqueRimMat, [0, plaqueY, plaqueZ], [Math.PI / 2, 0, 0]);

  // Solid plaque backing disc behind the painted field
  addPart(
    new THREE.CylinderGeometry(plaqueR - 0.35, plaqueR - 0.35, 0.42, 48),
    plaqueRimMat,
    [0, plaqueY, plaqueZ - 0.08],
    [Math.PI / 2, 0, 0]
  );

  // Structural mounting brackets securing plaque back into upper drum
  for (const [bx, by] of [[-1.9, -1.1], [1.9, -1.1], [-1.5, 1.3], [1.5, 1.3]]) {
    addPart(new THREE.BoxGeometry(0.4, 0.45, 1.6), darkTimberMat, [bx, plaqueY + by, plaqueZ - 0.9]);
  }

  // Bake all static geometry into merged meshes by material
  const batcher = new GeometryBatcher();
  batcher.addObjectTree(raw, { disposeSources: true, namePrefix: 'HokageTower' });

  const towerGroup = batcher.buildGroup('HokageTower');
  towerGroup.position.set(anchor.x, plinthTopWorldY, anchor.z);

  // Add the crisp textured front "火" disc separately (1 draw call)
  const faceGeo = new THREE.CircleGeometry(plaqueR - 0.38, 48);
  ensureUV1(faceGeo);
  const faceMesh = new THREE.Mesh(faceGeo, plaqueFaceMat);
  faceMesh.name = 'HokageFirePlaqueFace';
  faceMesh.position.set(0, plaqueY, plaqueZ + 0.21);
  faceMesh.receiveShadow = true;
  towerGroup.add(faceMesh);

  scene.add(towerGroup);
  return { towerGroup, towerWindowMat: windowMat, plaqueFaceMat };
}
