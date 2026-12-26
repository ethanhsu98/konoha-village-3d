import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  PBR_SLOTS,
  createPBRMaterial,
  getRegisteredPBRMaterials,
  hydratePBRMaterial,
  loadGLBOptional,
  loadTextureOptional,
} from './assets.js';
import {
  STAGE_ANCHORS,
  createTerrain,
  getTerrainHeight,
  isRoadOrPlaza,
} from './terrain.js';
import { createPlaceholders, replaceHokageRock } from './placeholders.js';
import { createHokageTower } from './hokageTower.js';
import { createBridgesAndWaterfront } from './bridge.js';
import { createCliffStructures } from './cliffStructures.js';
import { createVillage } from './village.js';

// ---------------------------------------------------------------------------
// Configuration constants
// ---------------------------------------------------------------------------

const BASE_MIN_POLAR = 0.15;
const BASE_MAX_POLAR = 1.48;
const BASE_FOV = 42;
const PRESET_LERP_MS = 900; // 0.9s smooth camera transitions

// Recentered Hero Aerial anchors the arched vermilion bridge in lower-center foreground,
// leading straight up the main avenue to Hokage Tower and centered SLOT 3.
const CAMERA_PRESETS = {
  heroAerial: {
    position: new THREE.Vector3(0, 34, 118),
    target: new THREE.Vector3(0, 18, -22),
    portraitPullback: 0.74,
    portraitTargetLift: 5.5,
  },
  bridgeStreet: {
    position: new THREE.Vector3(0, 5.8, 56),
    target: new THREE.Vector3(0, 14, -28),
    portraitPullback: 0.0,
    portraitTargetLift: 0.0,
  },
  canalBoat: {
    position: new THREE.Vector3(-24, 2.2, 53),
    target: new THREE.Vector3(18, 5.5, 53),
    portraitPullback: 0.0,
    portraitTargetLift: 0.0,
  },
  cliffCloseup: {
    position: new THREE.Vector3(0, 42, 36),
    target: new THREE.Vector3(0, 44, -56),
    portraitPullback: 0.9,
    portraitTargetLift: 0.0,
  },
};

const QUALITY_PRESETS = {
  low: { dpr: 1.0, shadowSize: 1024 },
  medium: { dpr: 1.5, shadowSize: 2048 },
  high: { dpr: 2.0, shadowSize: 2048 },
};

// ---------------------------------------------------------------------------
// Scene, renderer, calibrated atmosphere & lighting
// ---------------------------------------------------------------------------

const canvas = document.getElementById('scene-canvas');

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
});
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.setSize(window.innerWidth, window.innerHeight, false);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#C9D0CC');
scene.fog = new THREE.FogExp2(0xC9D0CC, 0.0018);

// Pale sky gradient dome seamlessly meeting FogExp2 (#C9D0CC) at the horizon
function createSkyDome() {
  const skyGeo = new THREE.SphereGeometry(560, 32, 20);
  const posAttr = skyGeo.attributes.position;
  const colors = new Float32Array(posAttr.count * 3);

  const cHorizon = new THREE.Color('#C9D0CC');
  const cMid = new THREE.Color('#DDE3E0');
  const cZenith = new THREE.Color('#9DB7CC');
  const tmp = new THREE.Color();

  for (let i = 0; i < posAttr.count; i++) {
    const y = posAttr.getY(i);
    const t = THREE.MathUtils.clamp(y / 390, 0, 1);
    if (t < 0.24) {
      tmp.copy(cHorizon).lerp(cMid, t / 0.24);
    } else {
      tmp.copy(cMid).lerp(cZenith, Math.pow((t - 0.24) / 0.76, 0.85));
    }
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }

  skyGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const skyMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.BackSide,
    fog: false,
    depthWrite: false,
  });

  const dome = new THREE.Mesh(skyGeo, skyMat);
  dome.name = 'SkyDome';
  return dome;
}

scene.add(createSkyDome());

// Calibrated Stage 2A lighting: warm late-afternoon sun from upper-left + cool-sky hemisphere fill
const sunLight = new THREE.DirectionalLight(0xFFE3B8, 2.6);
sunLight.position.set(-82, 92, 62);
sunLight.target.position.set(0, 12, -8);
sunLight.castShadow = true;
sunLight.shadow.camera.near = 20;
sunLight.shadow.camera.far = 330;
sunLight.shadow.camera.left = -145;
sunLight.shadow.camera.right = 145;
sunLight.shadow.camera.top = 120;
sunLight.shadow.camera.bottom = -100;
sunLight.shadow.bias = -0.0004;
sunLight.shadow.normalBias = 0.035;
sunLight.shadow.radius = 2.2;
scene.add(sunLight);
scene.add(sunLight.target);

const hemiLight = new THREE.HemisphereLight(0xB9CFE0, 0x8C775F, 0.8);
scene.add(hemiLight);

// Subtle bounce fill so deep rock crevices & east-facing eaves remain readable
const fillLight = new THREE.DirectionalLight(0xC8D8E6, 0.26);
fillLight.position.set(65, 42, 80);
fillLight.castShadow = false;
scene.add(fillLight);

// ---------------------------------------------------------------------------
// Camera, responsive portrait framing & OrbitControls
// ---------------------------------------------------------------------------

function computeResponsiveFov(aspect) {
  if (aspect >= 0.75) return BASE_FOV;
  // Gently widen vertical FOV on narrow portrait viewports so SLOT 1–SLOT 5 stay unclipped
  return THREE.MathUtils.clamp(BASE_FOV + (0.75 - aspect) * 76, BASE_FOV, 64);
}

function getEffectivePresetPose(presetKey, aspect) {
  const preset = CAMERA_PRESETS[presetKey];
  const pos = preset.position.clone();
  const target = preset.target.clone();

  if (aspect < 0.75) {
    const narrowDelta = 0.75 - aspect;
    if (preset.portraitTargetLift) {
      target.y += narrowDelta * preset.portraitTargetLift;
    }
    if (preset.portraitPullback > 0) {
      const pullFactor = 1.0 + narrowDelta * preset.portraitPullback;
      const offset = pos.clone().sub(target).multiplyScalar(pullFactor);
      pos.copy(target).add(offset);
    }
  }
  return { position: pos, target };
}

const initialAspect = window.innerWidth / window.innerHeight;
const camera = new THREE.PerspectiveCamera(
  computeResponsiveFov(initialAspect),
  initialAspect,
  0.5,
  1050
);

let currentPresetKey = 'heroAerial';
const initialPose = getEffectivePresetPose(currentPresetKey, initialAspect);
camera.position.copy(initialPose.position);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.minPolarAngle = BASE_MIN_POLAR;
controls.maxPolarAngle = BASE_MAX_POLAR;
controls.minDistance = 18;
controls.maxDistance = 260;
controls.touches = {
  ONE: THREE.TOUCH.ROTATE,
  TWO: THREE.TOUCH.DOLLY_PAN,
};
controls.target.copy(initialPose.target);

function computePolarAngle(position, target) {
  const dist = Math.max(0.0001, position.distanceTo(target));
  return Math.acos(THREE.MathUtils.clamp((position.y - target.y) / dist, -1, 1));
}

controls.maxPolarAngle = Math.max(
  BASE_MAX_POLAR,
  computePolarAngle(camera.position, controls.target) + 0.002
);
camera.lookAt(controls.target);

let activeTransition = null;

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function goToPreset(presetKey, immediate = false) {
  if (!CAMERA_PRESETS[presetKey]) return;
  currentPresetKey = presetKey;

  const aspect = window.innerWidth / window.innerHeight;
  const pose = getEffectivePresetPose(presetKey, aspect);
  const targetPhi = computePolarAngle(pose.position, pose.target);

  if (immediate) {
    activeTransition = null;
    camera.position.copy(pose.position);
    controls.target.copy(pose.target);
    controls.maxPolarAngle = Math.max(BASE_MAX_POLAR, targetPhi + 0.002);
    camera.lookAt(controls.target);
    return;
  }

  activeTransition = {
    startTime: performance.now(),
    duration: PRESET_LERP_MS,
    startPos: camera.position.clone(),
    startTarget: controls.target.clone(),
    endPos: pose.position,
    endTarget: pose.target,
    endPhi: targetPhi,
  };
}

controls.addEventListener('start', () => {
  activeTransition = null;
});

// ---------------------------------------------------------------------------
// Build Stage 3 modular world assemblies
// ---------------------------------------------------------------------------

const { updateTerrain } = createTerrain(scene);
const { towerGroup } = createHokageTower(scene);
const { updateBridgeAndWaterfront, lanternCoreMaterial, clearedMoorings } = createBridgesAndWaterfront(scene);
const { cliffStructuresGroup } = createCliffStructures(scene);
const { villageRoot, houseFootprints, buildingCount, lanternEmissiveMat } = createVillage(scene);
createPlaceholders(scene);

// ---------------------------------------------------------------------------
// Optimized Zone Overlay (merged pads & merged wireframes -> ~13 draw calls)
// ---------------------------------------------------------------------------

function makeTextSprite(text, bgColor, textColor) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 80;
  const ctx = c.getContext('2d');

  ctx.fillStyle = bgColor;
  ctx.beginPath();
  ctx.roundRect(8, 8, 240, 64, 12);
  ctx.fill();

  ctx.strokeStyle = textColor;
  ctx.lineWidth = 4;
  ctx.stroke();

  ctx.fillStyle = textColor;
  ctx.font = 'bold 34px Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 42);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({
    map: tex,
    depthTest: false,
    depthWrite: false,
    transparent: true,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(10.5, 3.2, 1);
  sprite.renderOrder = 20;
  return sprite;
}

function createZoneOverlay(footprints) {
  const overlay = new THREE.Group();
  overlay.name = 'ZoneOverlay';
  overlay.visible = false;

  // 1. Road & Plaza clearance merged into 1 single BufferGeometry mesh
  const roadPositions = [];
  const roadIndices = [];
  let roadVBase = 0;

  const sampleRoadRegion = (xMin, xMax, zMin, zMax, step) => {
    for (let z = zMin; z < zMax; z += step) {
      for (let x = xMin; x < xMax; x += step) {
        if (!isRoadOrPlaza(x + step * 0.5, z + step * 0.5)) continue;
        const x0 = x;
        const x1 = x + step;
        const z0 = z;
        const z1 = z + step;
        roadPositions.push(
          x0, getTerrainHeight(x0, z0) + 0.16, z0,
          x1, getTerrainHeight(x1, z0) + 0.16, z0,
          x1, getTerrainHeight(x1, z1) + 0.16, z1,
          x0, getTerrainHeight(x0, z1) + 0.16, z1
        );
        roadIndices.push(roadVBase, roadVBase + 3, roadVBase + 1, roadVBase + 1, roadVBase + 3, roadVBase + 2);
        roadVBase += 4;
      }
    }
  };
  sampleRoadRegion(-116, 116, -44, 44, 2.0);
  sampleRoadRegion(-116, 116, 62, 96, 2.0);

  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(roadPositions, 3));
  roadGeo.setIndex(roadIndices);
  overlay.add(
    new THREE.Mesh(
      roadGeo,
      new THREE.MeshBasicMaterial({
        color: '#F59E0B',
        transparent: true,
        opacity: 0.36,
        depthWrite: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4,
      })
    )
  );

  // Crisp plaza circumference ring
  const plazaRingPts = [];
  for (let i = 0; i <= 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    plazaRingPts.push(
      new THREE.Vector3(
        STAGE_ANCHORS.plaza.x + Math.cos(a) * STAGE_ANCHORS.plaza.radius,
        STAGE_ANCHORS.plaza.y + 0.25,
        STAGE_ANCHORS.plaza.z + Math.sin(a) * STAGE_ANCHORS.plaza.radius
      )
    );
  }
  overlay.add(
    new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(plazaRingPts),
      new THREE.LineBasicMaterial({ color: '#FBBF24' })
    )
  );

  // 2. Canal clearance plane + merged canal border lines
  const canalOverlay = new THREE.Mesh(
    new THREE.PlaneGeometry(260, 18),
    new THREE.MeshBasicMaterial({
      color: '#38BDF8',
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );
  canalOverlay.rotation.x = -Math.PI / 2;
  canalOverlay.position.set(0, 0.22, 53);
  overlay.add(canalOverlay);

  const canalBorderGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-130, 2.25, 44),
    new THREE.Vector3(130, 2.25, 44),
    new THREE.Vector3(-130, 2.25, 62),
    new THREE.Vector3(130, 2.25, 62),
  ]);
  overlay.add(new THREE.LineSegments(canalBorderGeo, new THREE.LineBasicMaterial({ color: '#7DD3FC' })));

  // 3. All 36 buildable house footprints merged into 1 pad Mesh + 1 wireframe LineSegments
  const padGeos = [];
  const houseWireGeos = [];

  for (const fp of footprints) {
    const pGeo = new THREE.PlaneGeometry(fp.width, fp.depth);
    pGeo.rotateX(-Math.PI / 2);
    pGeo.translate(fp.x, fp.y + 0.22, fp.z);
    padGeos.push(pGeo);

    const boxGeo = new THREE.BoxGeometry(fp.width, fp.height, fp.depth);
    const eGeo = new THREE.EdgesGeometry(boxGeo);
    eGeo.translate(fp.x, fp.y + fp.height * 0.5, fp.z);
    boxGeo.dispose();
    houseWireGeos.push(eGeo);
  }

  const mergedPads = mergeGeometries(padGeos, false);
  for (const g of padGeos) g.dispose();
  if (mergedPads) {
    overlay.add(
      new THREE.Mesh(
        mergedPads,
        new THREE.MeshBasicMaterial({
          color: '#22C55E',
          transparent: true,
          opacity: 0.32,
          depthWrite: false,
        })
      )
    );
  }

  const mergedHouseWires = mergeGeometries(houseWireGeos, false);
  for (const g of houseWireGeos) g.dispose();
  if (mergedHouseWires) {
    overlay.add(new THREE.LineSegments(mergedHouseWires, new THREE.LineBasicMaterial({ color: '#4ADE80' })));
  }

  // 4. Hokage Rock recess strip bounds + merged 5-slot wireframes + SLOT 1–SLOT 5 labels
  const rb = STAGE_ANCHORS.recessBounds;
  const stripW = rb.xMax - rb.xMin;
  const stripH = rb.yMax - rb.yMin;
  const stripBox = new THREE.BoxGeometry(stripW, stripH, 4.4);
  const stripEdges = new THREE.LineSegments(
    new THREE.EdgesGeometry(stripBox),
    new THREE.LineBasicMaterial({ color: '#FDE047' })
  );
  stripBox.dispose();
  stripEdges.position.set((rb.xMin + rb.xMax) * 0.5, (rb.yMin + rb.yMax) * 0.5, rb.z);
  overlay.add(stripEdges);

  const slotWireGeos = [];
  for (const slot of STAGE_ANCHORS.hokageSlots) {
    const sBox = new THREE.BoxGeometry(slot.size.width + 0.4, slot.size.height + 0.4, slot.size.depth + 0.4);
    const sEdge = new THREE.EdgesGeometry(sBox);
    sEdge.translate(slot.position.x, slot.position.y, slot.position.z);
    sBox.dispose();
    slotWireGeos.push(sEdge);

    const label = makeTextSprite(slot.label, 'rgba(20, 23, 27, 0.88)', '#FB7185');
    label.position.set(slot.position.x, slot.position.y + slot.size.height * 0.5 + 3.0, slot.position.z + 2.8);
    overlay.add(label);
  }

  const mergedSlotWires = mergeGeometries(slotWireGeos, false);
  for (const g of slotWireGeos) g.dispose();
  if (mergedSlotWires) {
    overlay.add(new THREE.LineSegments(mergedSlotWires, new THREE.LineBasicMaterial({ color: '#FB7185' })));
  }

  return overlay;
}

const zoneOverlayGroup = createZoneOverlay(houseFootprints);
scene.add(zoneOverlayGroup);

// ---------------------------------------------------------------------------
// Quality settings & HUD wiring
// ---------------------------------------------------------------------------

const hudContainer = document.getElementById('hud-container');
const hudToggle = document.getElementById('hud-toggle');
const presetButtons = Array.from(document.querySelectorAll('[data-preset]'));
const qualityButtons = Array.from(document.querySelectorAll('[data-quality]'));
const zoneToggle = document.getElementById('toggle-zone-overlay');
const zoneLegend = document.getElementById('zone-legend');
const zoneFootprintsLabel = document.getElementById('zone-footprints-label');
if (zoneFootprintsLabel) {
  zoneFootprintsLabel.textContent = `Footprints (${buildingCount})`;
}
const fpsEl = document.getElementById('fps-value');
const drawCallsEl = document.getElementById('draw-calls-value');

let currentShadowSize = 0;

function applyQuality(level) {
  const cfg = QUALITY_PRESETS[level] ?? QUALITY_PRESETS.medium;
  const dpr = Math.min(window.devicePixelRatio || 1, cfg.dpr);
  renderer.setPixelRatio(Math.max(1.0, cfg.dpr <= 1.0 ? 1.0 : dpr));
  renderer.setSize(window.innerWidth, window.innerHeight, false);

  if (currentShadowSize !== cfg.shadowSize) {
    currentShadowSize = cfg.shadowSize;
    sunLight.shadow.mapSize.set(cfg.shadowSize, cfg.shadowSize);
    if (sunLight.shadow.map) {
      sunLight.shadow.map.dispose();
      sunLight.shadow.map = null;
    }
  }

  for (const btn of qualityButtons) {
    btn.classList.toggle('is-active', btn.dataset.quality === level);
  }
}

applyQuality(window.innerWidth < 768 ? 'medium' : 'high');

function setActivePresetButton(key) {
  for (const btn of presetButtons) {
    btn.classList.toggle('is-active', btn.dataset.preset === key);
  }
}

hudToggle.addEventListener('click', () => {
  const collapsed = hudContainer.classList.toggle('is-collapsed');
  hudToggle.setAttribute('aria-expanded', String(!collapsed));
});

for (const btn of presetButtons) {
  btn.addEventListener('click', () => {
    const key = btn.dataset.preset;
    setActivePresetButton(key);
    goToPreset(key, false);
  });
}

for (const btn of qualityButtons) {
  btn.addEventListener('click', () => {
    applyQuality(btn.dataset.quality);
  });
}

zoneToggle.addEventListener('change', () => {
  const visible = zoneToggle.checked;
  zoneOverlayGroup.visible = visible;
  zoneLegend.classList.toggle('is-visible', visible);
});

window.addEventListener('resize', () => {
  const aspect = window.innerWidth / window.innerHeight;
  camera.aspect = aspect;
  camera.fov = computeResponsiveFov(aspect);
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight, false);
});

// ---------------------------------------------------------------------------
// Animation loop & lightweight FPS / draw-call telemetry
// ---------------------------------------------------------------------------

const clock = new THREE.Clock();
let frameCount = 0;
let lastTelemetryTime = performance.now();

function animate(now) {
  requestAnimationFrame(animate);

  const elapsed = clock.getElapsedTime();

  if (activeTransition) {
    const progress = THREE.MathUtils.clamp(
      (now - activeTransition.startTime) / activeTransition.duration,
      0,
      1
    );
    const eased = easeInOutCubic(progress);

    camera.position.lerpVectors(activeTransition.startPos, activeTransition.endPos, eased);
    controls.target.lerpVectors(activeTransition.startTarget, activeTransition.endTarget, eased);
    camera.lookAt(controls.target);

    if (progress >= 1) {
      controls.maxPolarAngle = Math.max(BASE_MAX_POLAR, activeTransition.endPhi + 0.002);
      activeTransition = null;
    }
  } else {
    controls.update();
    if (controls.maxPolarAngle > BASE_MAX_POLAR) {
      const currentPhi = controls.getPolarAngle();
      if (currentPhi <= BASE_MAX_POLAR) {
        controls.maxPolarAngle = BASE_MAX_POLAR;
      } else {
        controls.maxPolarAngle = Math.min(controls.maxPolarAngle, currentPhi + 0.002);
      }
    }
  }

  updateTerrain(elapsed);
  updateBridgeAndWaterfront(elapsed);

  renderer.render(scene, camera);

  frameCount += 1;
  const dtMs = now - lastTelemetryTime;
  if (dtMs >= 400) {
    const fps = Math.round((frameCount * 1000) / dtMs);
    if (!fpsEl.parentElement.classList.contains('is-error')) {
      fpsEl.textContent = `${fps} FPS`;
    }
    drawCallsEl.textContent = `${renderer.info.render.calls} draws`;
    frameCount = 0;
    lastTelemetryTime = now;
  }
}

requestAnimationFrame(animate);

// Expose clean hook object for Stage 2B+ Hokage swaps, Stage 4 PBR hydration & verification
window.konohaStage1 = {
  scene,
  camera,
  controls,
  STAGE_ANCHORS,
  PBR_SLOTS,
  villageRoot,
  houseFootprints,
  buildingCount,
  towerGroup,
  cliffStructuresGroup,
  clearedMoorings,
  lanternCoreMaterial,
  lanternEmissiveMat,
  goToPreset,
  replaceHokageRock,
  createPBRMaterial,
  hydratePBRMaterial,
  getRegisteredPBRMaterials,
  loadTextureOptional,
  loadGLBOptional,
};
