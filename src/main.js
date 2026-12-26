import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { loadGLBOptional, loadTextureOptional } from './assets.js';
import {
  STAGE_ANCHORS,
  createTerrain,
  getTerrainHeight,
  isRoadOrPlaza,
} from './terrain.js';
import { createPlaceholders, replaceHokageRock } from './placeholders.js';

// ---------------------------------------------------------------------------
// Configuration constants
// ---------------------------------------------------------------------------

const BASE_MIN_POLAR = 0.15;
const BASE_MAX_POLAR = 1.48;
const PRESET_LERP_MS = 900; // 0.9s smooth camera transitions

const CAMERA_PRESETS = {
  heroAerial: {
    position: new THREE.Vector3(0, 34, 88),
    target: new THREE.Vector3(0, 24, -30),
  },
  bridgeStreet: {
    position: new THREE.Vector3(0, 5.8, 56),
    target: new THREE.Vector3(0, 14, -28),
  },
  canalBoat: {
    position: new THREE.Vector3(-24, 2.2, 53),
    target: new THREE.Vector3(18, 5.5, 53),
  },
  cliffCloseup: {
    position: new THREE.Vector3(0, 42, 36),
    target: new THREE.Vector3(0, 44, -56),
  },
};

const QUALITY_PRESETS = {
  low: { dpr: 1.0, shadowSize: 1024 },
  medium: { dpr: 1.5, shadowSize: 2048 },
  high: { dpr: 2.0, shadowSize: 2048 },
};

// ---------------------------------------------------------------------------
// Scene, renderer, sky gradient & lighting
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
scene.background = new THREE.Color('#C6D1D8');
scene.fog = new THREE.FogExp2(0xC6D1D8, 0.0026);

// Pale sky gradient dome seamlessly meeting FogExp2 color at horizon
function createSkyDome() {
  const skyGeo = new THREE.SphereGeometry(520, 32, 20);
  const posAttr = skyGeo.attributes.position;
  const colors = new Float32Array(posAttr.count * 3);

  const cHorizon = new THREE.Color('#C6D1D8');
  const cMid = new THREE.Color('#DAE1E5');
  const cZenith = new THREE.Color('#9AB5CB');
  const tmp = new THREE.Color();

  for (let i = 0; i < posAttr.count; i++) {
    const y = posAttr.getY(i);
    const t = THREE.MathUtils.clamp(y / 380, 0, 1);
    if (t < 0.25) {
      tmp.copy(cHorizon).lerp(cMid, t / 0.25);
    } else {
      tmp.copy(cMid).lerp(cZenith, Math.pow((t - 0.25) / 0.75, 0.85));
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

// Lighting: warm late-afternoon key from upper-left (-75, 95, 65) + cool-sky fill
const sunLight = new THREE.DirectionalLight(0xFFF0D4, 2.65);
sunLight.position.set(-75, 95, 65);
sunLight.target.position.set(0, 10, 0);
sunLight.castShadow = true;
sunLight.shadow.camera.near = 20;
sunLight.shadow.camera.far = 310;
sunLight.shadow.camera.left = -135;
sunLight.shadow.camera.right = 135;
sunLight.shadow.camera.top = 115;
sunLight.shadow.camera.bottom = -95;
sunLight.shadow.bias = -0.0004;
sunLight.shadow.normalBias = 0.035;
sunLight.shadow.radius = 2.2;
scene.add(sunLight);
scene.add(sunLight.target);

const hemiLight = new THREE.HemisphereLight(0xB8CFE5, 0x8C7B65, 0.88);
scene.add(hemiLight);

// Subtle bounce fill so shadowed cliff crevices and east-facing walls stay readable
const fillLight = new THREE.DirectionalLight(0xC8D8E6, 0.32);
fillLight.position.set(60, 40, 80);
fillLight.castShadow = false;
scene.add(fillLight);

// ---------------------------------------------------------------------------
// Camera & OrbitControls (polar-angle-safe for upward preset sightlines)
// ---------------------------------------------------------------------------

const camera = new THREE.PerspectiveCamera(
  42,
  window.innerWidth / window.innerHeight,
  0.5,
  950
);
camera.position.copy(CAMERA_PRESETS.heroAerial.position);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.minPolarAngle = BASE_MIN_POLAR;
controls.maxPolarAngle = BASE_MAX_POLAR;
controls.minDistance = 18;
controls.maxDistance = 240;
controls.touches = {
  ONE: THREE.TOUCH.ROTATE,
  TWO: THREE.TOUCH.DOLLY_PAN,
};
controls.target.copy(CAMERA_PRESETS.heroAerial.target);

function computePolarAngle(position, target) {
  const dist = Math.max(0.0001, position.distanceTo(target));
  return Math.acos(THREE.MathUtils.clamp((position.y - target.y) / dist, -1, 1));
}

// Match initial polar envelope strictly to Hero Aerial without snapping
controls.maxPolarAngle = Math.max(
  BASE_MAX_POLAR,
  computePolarAngle(camera.position, controls.target) + 0.002
);
camera.lookAt(controls.target);

// Smooth preset transition state
let activeTransition = null;

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function goToPreset(presetKey, immediate = false) {
  const preset = CAMERA_PRESETS[presetKey];
  if (!preset) return;

  const targetPhi = computePolarAngle(preset.position, preset.target);

  if (immediate) {
    activeTransition = null;
    camera.position.copy(preset.position);
    controls.target.copy(preset.target);
    controls.maxPolarAngle = Math.max(BASE_MAX_POLAR, targetPhi + 0.002);
    camera.lookAt(controls.target);
    return;
  }

  activeTransition = {
    startTime: performance.now(),
    duration: PRESET_LERP_MS,
    startPos: camera.position.clone(),
    startTarget: controls.target.clone(),
    endPos: preset.position.clone(),
    endTarget: preset.target.clone(),
    endPhi: targetPhi,
  };
}

// User interaction immediately cancels any active camera lerp
controls.addEventListener('start', () => {
  activeTransition = null;
});

// ---------------------------------------------------------------------------
// Build Stage 1 world modules
// ---------------------------------------------------------------------------

const { updateTerrain } = createTerrain(scene);
const { houseFootprints, updatePlaceholders } = createPlaceholders(scene);

// ---------------------------------------------------------------------------
// Zone Overlay (road/plaza, canal, house footprints, Hokage slot bounds)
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

  // 1. Road & Plaza clearance mesh sampled across terrain where isRoadOrPlaza(x, z)
  const buildRoadMaskOverlay = (xMin, xMax, zMin, zMax, step) => {
    const positions = [];
    const indices = [];
    const mat = new THREE.MeshBasicMaterial({
      color: '#F59E0B',
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });

    let vBase = 0;
    for (let z = zMin; z < zMax; z += step) {
      for (let x = xMin; x < xMax; x += step) {
        const cx = x + step * 0.5;
        const cz = z + step * 0.5;
        if (!isRoadOrPlaza(cx, cz)) continue;

        const x0 = x;
        const x1 = x + step;
        const z0 = z;
        const z1 = z + step;
        positions.push(
          x0, getTerrainHeight(x0, z0) + 0.16, z0,
          x1, getTerrainHeight(x1, z0) + 0.16, z0,
          x1, getTerrainHeight(x1, z1) + 0.16, z1,
          x0, getTerrainHeight(x0, z1) + 0.16, z1
        );
        indices.push(vBase, vBase + 3, vBase + 1, vBase + 1, vBase + 3, vBase + 2);
        vBase += 4;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    return new THREE.Mesh(geo, mat);
  };

  overlay.add(buildRoadMaskOverlay(-116, 116, -44, 44, 2.0));
  overlay.add(buildRoadMaskOverlay(-116, 116, 62, 96, 2.0));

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

  // 2. Canal clearance plane (X: [-130, 130], Z: [44, 62])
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

  const canalBorderMat = new THREE.LineBasicMaterial({ color: '#7DD3FC' });
  for (const bz of [44, 62]) {
    const pts = [new THREE.Vector3(-130, 2.25, bz), new THREE.Vector3(130, 2.25, bz)];
    overlay.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), canalBorderMat));
  }

  // 3. Buildable house footprints (36 emerald pads + 3D wireframe bounds)
  const padMat = new THREE.MeshBasicMaterial({
    color: '#22C55E',
    transparent: true,
    opacity: 0.32,
    depthWrite: false,
  });
  const wireMat = new THREE.LineBasicMaterial({ color: '#4ADE80' });

  for (const fp of footprints) {
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(fp.width, fp.depth), padMat);
    pad.rotation.x = -Math.PI / 2;
    pad.position.set(fp.x, fp.y + 0.22, fp.z);
    overlay.add(pad);

    const boxGeo = new THREE.BoxGeometry(fp.width, fp.height, fp.depth);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(boxGeo), wireMat);
    edges.position.set(fp.x, fp.y + fp.height * 0.5, fp.z);
    overlay.add(edges);
  }

  // 4. Hokage Rock recess strip bounds + individual slot wireframes & labels
  const rb = STAGE_ANCHORS.recessBounds;
  const stripW = rb.xMax - rb.xMin;
  const stripH = rb.yMax - rb.yMin;
  const stripEdges = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(stripW, stripH, 4.4)),
    new THREE.LineBasicMaterial({ color: '#FDE047' })
  );
  stripEdges.position.set((rb.xMin + rb.xMax) * 0.5, (rb.yMin + rb.yMax) * 0.5, rb.z);
  overlay.add(stripEdges);

  const slotWireMat = new THREE.LineBasicMaterial({ color: '#FB7185' });
  for (const slot of STAGE_ANCHORS.hokageSlots) {
    const sEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(
        new THREE.BoxGeometry(slot.size.width + 0.4, slot.size.height + 0.4, slot.size.depth + 0.4)
      ),
      slotWireMat
    );
    sEdges.position.set(slot.position.x, slot.position.y, slot.position.z);
    overlay.add(sEdges);

    const label = makeTextSprite(slot.label, 'rgba(20, 23, 27, 0.88)', '#FB7185');
    label.position.set(slot.position.x, slot.position.y + slot.size.height * 0.5 + 3.0, slot.position.z + 2.8);
    overlay.add(label);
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
const fpsEl = document.getElementById('fps-value');
const drawCallsEl = document.getElementById('draw-calls-value');

let currentShadowSize = 0;

function applyQuality(level) {
  const cfg = QUALITY_PRESETS[level] ?? QUALITY_PRESETS.medium;
  // Cap DPR to preset level (never below 1.0)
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

// Default to Medium on mobile (< 768px), High on desktop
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
  camera.aspect = window.innerWidth / window.innerHeight;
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
    // Once user orbits upward toward <= 1.48 rad, smoothly tighten maxPolarAngle back to 1.48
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
  updatePlaceholders(elapsed);

  renderer.render(scene, camera);

  // Measure draw calls immediately after render and update HUD every 400ms
  frameCount += 1;
  const dtMs = now - lastTelemetryTime;
  if (dtMs >= 400) {
    const fps = Math.round((frameCount * 1000) / dtMs);
    fpsEl.textContent = `${fps} FPS`;
    drawCallsEl.textContent = `${renderer.info.render.calls} draws`;
    frameCount = 0;
    lastTelemetryTime = now;
  }
}

requestAnimationFrame(animate);

// Expose clean hook object for Stage 2+ GLB swaps and console verification
window.konohaStage1 = {
  scene,
  camera,
  controls,
  STAGE_ANCHORS,
  houseFootprints,
  goToPreset,
  replaceHokageRock,
  loadTextureOptional,
  loadGLBOptional,
};
