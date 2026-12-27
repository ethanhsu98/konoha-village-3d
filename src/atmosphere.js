import * as THREE from 'three';
import { STAGE_ANCHORS } from './terrain.js';

const LEAF_COUNT = 96;
const DUST_COUNT = 110;
const FIREFLY_COUNT = 80;

// Corridor bounds for Layer 1 (Drifting Konoha Leaves)
const LEAF_BOUNDS = Object.freeze({
  xMin: -46.0,
  xMax: 46.0,
  yMin: 0.8,
  yMax: 22.0,
  zMin: -18.0,
  zMax: 78.0,
});

// Corridor bounds for Layer 2 (Warm Sunlit Dust Motes)
const DUST_BOUNDS = Object.freeze({
  xMin: -32.0,
  xMax: 32.0,
  yMin: 1.4,
  yMax: 16.0,
  zMin: -24.0,
  zMax: 72.0,
});

// Low-altitude range for Layer 3 (Canal & Forest Fireflies)
const FIREFLY_Y_MIN = 0.35;
const FIREFLY_Y_MAX = 4.2;

const LEAF_PALETTE = [
  '#6B9345',
  '#86A64E',
  '#547D3E',
  '#B9A052',
  '#C78F4A',
];

// Preset tint multipliers for leaves (multiplies per-instance colors via material.color)
const LEAF_TINT_AFTERNOON = new THREE.Color(1.0, 1.0, 1.0);
const LEAF_TINT_SUNSET = new THREE.Color(1.0, 0.88, 0.74);
const LEAF_TINT_NIGHT = new THREE.Color(0.38, 0.46, 0.58);

// Preset colors for sunlit dust motes
const DUST_COLOR_AFTERNOON = new THREE.Color('#FFF3C8');
const DUST_COLOR_SUNSET = new THREE.Color('#FFC978');

// ---------------------------------------------------------------------------
// Deterministic PRNG & helpers
// ---------------------------------------------------------------------------

function createSeededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function wrapRange(value, min, max) {
  const span = max - min;
  const wrapped = ((value - min) % span + span) % span;
  return min + wrapped;
}

function getSafePixelRatio() {
  if (typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number') {
    return Math.min(Math.max(window.devicePixelRatio, 1.0), 2.0);
  }
  return 1.0;
}

// ---------------------------------------------------------------------------
// Layer 1 Geometry: Custom curved tapered Konoha leaf BufferGeometry
// ---------------------------------------------------------------------------

function createCurvedLeafGeometry() {
  // 4 length segments x 2 width segments -> compact 16-triangle tapered curved leaf
  const lengthSegs = 4;
  const widthSegs = 2;
  const cols = widthSegs + 1;
  const rows = lengthSegs + 1;
  const vertCount = cols * rows;

  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices = [];

  const leafLength = 0.36;
  const leafMaxHalfWidth = 0.095;

  for (let iy = 0; iy <= lengthSegs; iy++) {
    const v = iy / lengthSegs; // 0 = stem base, 1 = pointed leaf tip
    // Tapered botanical oval profile (slightly fuller near base-middle, pointed apex)
    const sinProfile = Math.sin(v * Math.PI);
    const halfWidth = leafMaxHalfWidth * Math.pow(Math.max(0.0, sinProfile), 0.78) * (1.08 - 0.18 * v);

    // Longitudinal gentle camber arc along length + slight tip droop
    const zPos = (v - 0.5) * leafLength;
    const longitudinalArch = Math.sin(v * Math.PI) * 0.032 - v * v * 0.014;
    // Gentle organic S-twist along the blade
    const twist = (v - 0.5) * 0.018;

    for (let ix = 0; ix <= widthSegs; ix++) {
      const u = ix / widthSegs; // 0 = left edge, 0.5 = midrib, 1 = right edge
      const across = (u - 0.5) * 2.0; // -1 .. +1
      const xPos = across * halfWidth;

      // Transverse V-cup camber lifting leaf edges slightly above central midrib
      const cupLift = across * across * 0.016 * sinProfile;
      const yPos = longitudinalArch + cupLift + across * twist;

      const idx = iy * cols + ix;
      positions[idx * 3] = xPos;
      positions[idx * 3 + 1] = yPos;
      positions[idx * 3 + 2] = zPos;

      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;
    }
  }

  for (let iy = 0; iy < lengthSegs; iy++) {
    for (let ix = 0; ix < widthSegs; ix++) {
      const a = iy * cols + ix;
      const b = a + 1;
      const c = (iy + 1) * cols + ix + 1;
      const d = (iy + 1) * cols + ix;
      indices.push(a, b, d, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// ---------------------------------------------------------------------------
// Layer 2 Shaders: Warm Sunlit Dust Motes (WebGL2 & mobile Safari safe)
// ---------------------------------------------------------------------------

const DUST_VERTEX_SHADER = /* glsl */ `
  attribute float aSize;
  attribute float aPhase;
  attribute float aSpeed;

  uniform float uTime;
  uniform float uPixelRatio;

  varying float vAlpha;

  void main() {
    float t = uTime * aSpeed + aPhase;

    // Gentle floating drift inside the sunlit village corridor
    vec3 displaced = position;
    displaced.x += sin(t * 0.42 + position.z * 0.06) * 1.15 + cos(t * 0.21) * 0.45;
    displaced.y += sin(t * 0.55 + position.x * 0.08) * 0.65;
    displaced.z += cos(t * 0.36 + position.y * 0.12) * 1.05;

    vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
    float dist = max(1.0, -mvPos.z);

    // Subtle shimmer + soft near/far distance attenuation
    float shimmer = 0.48 + 0.52 * sin(uTime * (0.95 * aSpeed) + aPhase * 1.73);
    float nearFade = smoothstep(3.0, 10.0, -mvPos.z);
    float farFade = 1.0 - smoothstep(78.0, 145.0, dist);
    vAlpha = shimmer * nearFade * farFade;

    float sizeScale = 0.85 + 0.3 * shimmer;
    gl_PointSize = clamp(aSize * sizeScale * uPixelRatio * (88.0 / dist), 1.4, 8.5);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const DUST_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;

  varying float vAlpha;

  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float d = length(uv) * 2.0;
    if (d >= 1.0) discard;

    float edge = 1.0 - d;
    float softHalo = edge * edge * edge * 0.72;
    float warmCore = exp(-d * d * 6.0) * 0.32;
    float alpha = clamp(softHalo + warmCore, 0.0, 1.0) * vAlpha * uOpacity * 0.72;

    gl_FragColor = vec4(uColor, alpha);
  }
`;

// ---------------------------------------------------------------------------
// Layer 3 Shaders: Canal & Forest Fireflies (WebGL2 & mobile Safari safe)
// ---------------------------------------------------------------------------

const FIREFLY_VERTEX_SHADER = /* glsl */ `
  attribute float aSize;
  attribute float aPhase;
  attribute float aFreq;
  attribute vec3 aWander;

  uniform float uTime;
  uniform float uPixelRatio;

  varying float vPulse;

  void main() {
    float t = uTime * aFreq + aPhase;

    // Gentle 3D wandering bob above water banks, boats, bridges & forest edges
    vec3 displaced = position;
    displaced.x += sin(t * 0.68) * aWander.x + cos(t * 0.31 + aPhase) * (aWander.x * 0.45);
    displaced.y += sin(t * 0.92 + 1.1) * aWander.y + cos(t * 0.47) * (aWander.y * 0.35);
    displaced.z += cos(t * 0.62 + 0.6) * aWander.z + sin(t * 0.29 + aPhase) * (aWander.z * 0.45);
    displaced.y = clamp(displaced.y, 0.35, 4.2);

    // Asynchronous organic bioluminescent pulse (lingering dim trough -> bright warm flash)
    float wave = 0.5 + 0.5 * sin(uTime * (aFreq * 1.35) + aPhase * 2.13);
    float pulse = 0.14 + 0.86 * (wave * wave * wave);

    vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
    float dist = max(1.0, -mvPos.z);

    float nearFade = smoothstep(0.9, 3.8, -mvPos.z);
    float farFade = 1.0 - smoothstep(95.0, 175.0, dist);
    vPulse = pulse * nearFade * farFade;

    float pulseSize = aSize * (0.72 + 0.48 * pulse);
    gl_PointSize = clamp(pulseSize * uPixelRatio * (215.0 / dist), 2.0, 28.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const FIREFLY_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uCoreColor;
  uniform vec3 uHaloColor;
  uniform float uOpacity;

  varying float vPulse;

  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float d = length(uv) * 2.0;
    if (d >= 1.0) discard;

    float edge = 1.0 - d;
    float core = exp(-d * d * 13.5);
    float halo = edge * edge * 0.74;

    vec3 col = mix(uHaloColor, uCoreColor, clamp(core * 1.15, 0.0, 1.0));
    float alpha = clamp(core + halo, 0.0, 1.0) * vPulse * uOpacity;

    gl_FragColor = vec4(col, alpha);
  }
`;

// ---------------------------------------------------------------------------
// AtmosphereSystem
// ---------------------------------------------------------------------------

/**
 * Stage 5 Living Atmosphere System for Konoha Village.
 * Strictly zero external assets and <= 3 total draw calls:
 *  - Layer 1: 96 drifting curved Konoha leaves (1 InstancedMesh draw call, all presets)
 *  - Layer 2: 110 warm sunlit dust motes (1 Points draw call, Afternoon & Sunset only)
 *  - Layer 3: 80 canal & forest fireflies (1 Points draw call, Night only)
 */
export class AtmosphereSystem {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.name = 'KonohaAtmosphereSystem';

    // Pre-allocated scratch helpers (zero per-frame GC allocations)
    this._dummy = new THREE.Object3D();
    this._scratchColor = new THREE.Color();
    this._targetLeafTint = new THREE.Color().copy(LEAF_TINT_AFTERNOON);
    this._targetDustColor = new THREE.Color().copy(DUST_COLOR_AFTERNOON);

    // Preset cross-fade state
    this._hasInitializedPreset = false;
    this._internalElapsed = 0;
    this._dustOpacity = 0.56;
    this._fireflyOpacity = 0.0;

    // Build all 3 GPU-budgeted atmospheric layers
    this._initLeaves();
    this._initDustMotes();
    this._initFireflies();

    if (this.scene) {
      this.scene.add(this.group);
    }
  }

  _initLeaves() {
    const rand = createSeededRandom(5101999);

    this.leafGeo = createCurvedLeafGeometry();
    this.leafMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      roughness: 0.72,
      metalness: 0.02,
    });
    this.leafMat.name = 'KonohaDriftingLeavesMat';

    this.leafMesh = new THREE.InstancedMesh(this.leafGeo, this.leafMat, LEAF_COUNT);
    this.leafMesh.name = 'KonohaDriftingLeaves';
    this.leafMesh.castShadow = false;
    this.leafMesh.receiveShadow = false;
    this.leafMesh.frustumCulled = false;

    // Structure-of-arrays storage for zero-GC per-frame updates
    this._leafX = new Float32Array(LEAF_COUNT);
    this._leafY = new Float32Array(LEAF_COUNT);
    this._leafZ = new Float32Array(LEAF_COUNT);
    this._leafVx = new Float32Array(LEAF_COUNT);
    this._leafVy = new Float32Array(LEAF_COUNT);
    this._leafVz = new Float32Array(LEAF_COUNT);
    this._leafRx = new Float32Array(LEAF_COUNT);
    this._leafRy = new Float32Array(LEAF_COUNT);
    this._leafRz = new Float32Array(LEAF_COUNT);
    this._leafSpinX = new Float32Array(LEAF_COUNT);
    this._leafSpinY = new Float32Array(LEAF_COUNT);
    this._leafSpinZ = new Float32Array(LEAF_COUNT);
    this._leafScale = new Float32Array(LEAF_COUNT);
    this._leafPhase = new Float32Array(LEAF_COUNT);
    this._leafSwirlFreq = new Float32Array(LEAF_COUNT);
    this._leafSwirlAmp = new Float32Array(LEAF_COUNT);

    // Weighted palette selection favoring lush green/olive with warm golden leaf accents
    const paletteColors = LEAF_PALETTE.map((hex) => new THREE.Color(hex));
    const paletteWeights = [0.28, 0.25, 0.22, 0.14, 0.11];

    const pickLeafColor = (r) => {
      let acc = 0;
      for (let k = 0; k < paletteWeights.length; k++) {
        acc += paletteWeights[k];
        if (r <= acc) return paletteColors[k];
      }
      return paletteColors[0];
    };

    const spanX = LEAF_BOUNDS.xMax - LEAF_BOUNDS.xMin;
    const spanY = LEAF_BOUNDS.yMax - LEAF_BOUNDS.yMin;
    const spanZ = LEAF_BOUNDS.zMax - LEAF_BOUNDS.zMin;

    for (let i = 0; i < LEAF_COUNT; i++) {
      // Bias slightly toward the central avenue/bridge corridor while covering full X:[-46, 46]
      const biasedX = (rand() - 0.5) * 0.55 + (rand() - 0.5) * 0.45;
      this._leafX[i] =
        i < LEAF_COUNT * 0.6
          ? biasedX * spanX
          : LEAF_BOUNDS.xMin + rand() * spanX;
      this._leafY[i] = LEAF_BOUNDS.yMin + rand() * spanY;
      this._leafZ[i] = LEAF_BOUNDS.zMin + rand() * spanZ;

      // Gentle cross-village autumn-spring breeze + slow floating descent
      this._leafVx[i] = 0.75 + rand() * 1.15;
      this._leafVy[i] = -(0.32 + rand() * 0.48);
      this._leafVz[i] = 0.22 + rand() * 0.68;

      this._leafRx[i] = rand() * Math.PI * 2;
      this._leafRy[i] = rand() * Math.PI * 2;
      this._leafRz[i] = rand() * Math.PI * 2;

      this._leafSpinX[i] = (rand() - 0.5) * 2.1;
      this._leafSpinY[i] = (rand() - 0.5) * 2.4;
      this._leafSpinZ[i] = (rand() - 0.5) * 1.9;

      this._leafScale[i] = 0.78 + rand() * 0.58;
      this._leafPhase[i] = rand() * Math.PI * 2;
      this._leafSwirlFreq[i] = 0.55 + rand() * 0.85;
      this._leafSwirlAmp[i] = 0.45 + rand() * 0.95;

      // Subtle per-leaf variation around base Konoha leaf palette
      this._scratchColor.copy(pickLeafColor(rand()));
      const shade = 0.92 + rand() * 0.16;
      this._scratchColor.multiplyScalar(shade);
      this.leafMesh.setColorAt(i, this._scratchColor);

      this._dummy.position.set(this._leafX[i], this._leafY[i], this._leafZ[i]);
      this._dummy.rotation.set(this._leafRx[i], this._leafRy[i], this._leafRz[i]);
      const s = this._leafScale[i];
      this._dummy.scale.set(s, s, s);
      this._dummy.updateMatrix();
      this.leafMesh.setMatrixAt(i, this._dummy.matrix);
    }

    this.leafMesh.instanceMatrix.needsUpdate = true;
    if (this.leafMesh.instanceColor) {
      this.leafMesh.instanceColor.needsUpdate = true;
    }

    this.group.add(this.leafMesh);
  }

  _initDustMotes() {
    const rand = createSeededRandom(7734121);

    const positions = new Float32Array(DUST_COUNT * 3);
    const sizes = new Float32Array(DUST_COUNT);
    const phases = new Float32Array(DUST_COUNT);
    const speeds = new Float32Array(DUST_COUNT);

    const spanX = DUST_BOUNDS.xMax - DUST_BOUNDS.xMin;
    const spanY = DUST_BOUNDS.yMax - DUST_BOUNDS.yMin;
    const spanZ = DUST_BOUNDS.zMax - DUST_BOUNDS.zMin;

    for (let i = 0; i < DUST_COUNT; i++) {
      // Favor the central cobblestone avenue, plaza, and vermilion bridge sightlines
      let x;
      if (i < DUST_COUNT * 0.62) {
        x = ((rand() + rand()) * 0.5 - 0.5) * 34.0;
      } else {
        x = DUST_BOUNDS.xMin + rand() * spanX;
      }
      // Slight lower-mid altitude preference where sunlit dust catches roofs & street air
      const yT = Math.pow(rand(), 1.15);
      const y = DUST_BOUNDS.yMin + yT * spanY;
      const z = DUST_BOUNDS.zMin + rand() * spanZ;

      positions[i * 3] = x;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = z;

      sizes[i] = 1.9 + Math.pow(rand(), 1.5) * 2.5;
      phases[i] = rand() * Math.PI * 2;
      speeds[i] = 0.65 + rand() * 0.7;
    }

    this.dustGeo = new THREE.BufferGeometry();
    this.dustGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.dustGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    this.dustGeo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    this.dustGeo.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));

    this.dustMat = new THREE.ShaderMaterial({
      vertexShader: DUST_VERTEX_SHADER,
      fragmentShader: DUST_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: this._dustOpacity },
        uColor: { value: DUST_COLOR_AFTERNOON.clone() },
        uPixelRatio: { value: getSafePixelRatio() },
      },
      transparent: true,
      depthWrite: false,
      fog: false,
      blending: THREE.AdditiveBlending,
    });
    this.dustMat.name = 'SunlitDustMotesMat';

    this.dustPoints = new THREE.Points(this.dustGeo, this.dustMat);
    this.dustPoints.name = 'SunlitDustMotes';
    this.dustPoints.frustumCulled = false;
    this.dustPoints.visible = true;

    this.group.add(this.dustPoints);
  }

  _initFireflies() {
    const rand = createSeededRandom(9281743);

    const positions = new Float32Array(FIREFLY_COUNT * 3);
    const sizes = new Float32Array(FIREFLY_COUNT);
    const phases = new Float32Array(FIREFLY_COUNT);
    const freqs = new Float32Array(FIREFLY_COUNT);
    const wanders = new Float32Array(FIREFLY_COUNT * 3);

    const moorings = STAGE_ANCHORS?.boatMoorings ?? [
      { x: -11.5, y: 0.0, z: 58.6 },
      { x: 15.0, y: 0.0, z: 46.5 },
      { x: 31.0, y: 0.0, z: 58.7 },
    ];
    const mainBridge = STAGE_ANCHORS?.mainBridge ?? { x: 0, zStart: 43, zEnd: 63, width: 8 };
    const sideBridges = STAGE_ANCHORS?.sideBridges ?? [
      { x: -58, zStart: 43.5, zEnd: 62.5, width: 5.2 },
      { x: 62, zStart: 43.5, zEnd: 62.5, width: 5.2 },
    ];

    let idx = 0;
    const placeFirefly = (x, y, z, sizeMin, sizeMax, wanderScale = 1.0) => {
      if (idx >= FIREFLY_COUNT) return;
      const clampedY = THREE.MathUtils.clamp(y, FIREFLY_Y_MIN + 0.15, FIREFLY_Y_MAX - 0.25);
      positions[idx * 3] = x;
      positions[idx * 3 + 1] = clampedY;
      positions[idx * 3 + 2] = z;

      sizes[idx] = sizeMin + rand() * (sizeMax - sizeMin);
      phases[idx] = rand() * Math.PI * 2;
      freqs[idx] = 0.62 + rand() * 0.92;

      wanders[idx * 3] = (0.55 + rand() * 0.95) * wanderScale;
      wanders[idx * 3 + 1] = (0.22 + rand() * 0.42) * wanderScale;
      wanders[idx * 3 + 2] = (0.55 + rand() * 0.95) * wanderScale;
      idx++;
    };

    // 1. Around the 3 moored canal boats (18 fireflies: 6 per boat)
    for (let b = 0; b < moorings.length; b++) {
      const m = moorings[b];
      for (let k = 0; k < 6; k++) {
        const angle = (k / 6) * Math.PI * 2 + (rand() - 0.5) * 0.7;
        const radius = 1.8 + rand() * 5.2;
        const x = m.x + Math.cos(angle) * radius;
        const z = THREE.MathUtils.clamp(m.z + Math.sin(angle) * (radius * 0.7), 41.2, 65.2);
        const y = 0.55 + rand() * 2.15;
        placeFirefly(x, y, z, 2.9, 4.9, 0.85);
      }
    }

    // 2. Main vermilion bridge edges (8 fireflies) + side bridge edges (6 fireflies)
    for (let i = 0; i < 8; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const x = mainBridge.x + side * (mainBridge.width * 0.5 + 1.0 + rand() * 4.2);
      const z = mainBridge.zStart - 1.2 + rand() * (mainBridge.zEnd - mainBridge.zStart + 2.4);
      const y = 0.7 + rand() * 3.1;
      placeFirefly(x, y, z, 2.8, 4.8, 0.9);
    }
    for (let s = 0; s < sideBridges.length; s++) {
      const sb = sideBridges[s];
      for (let k = 0; k < 3; k++) {
        const side = k % 2 === 0 ? -1 : 1;
        const x = sb.x + side * (sb.width * 0.5 + 1.0 + rand() * 3.8);
        const z = sb.zStart - 1.0 + rand() * (sb.zEnd - sb.zStart + 2.0);
        const y = 0.65 + rand() * 2.8;
        placeFirefly(x, y, z, 2.7, 4.5, 0.95);
      }
    }

    // 3. Along north & south canal banks (Z: 40.5..65.5) (28 fireflies)
    for (let i = 0; i < 28; i++) {
      const northBank = i % 2 === 0;
      const x = -74.0 + rand() * 148.0;
      const z = northBank
        ? 40.5 + rand() * 6.2 // North embankment & water edge (40.5..46.7)
        : 59.3 + rand() * 6.2; // South embankment & water edge (59.3..65.5)
      const y = 0.45 + rand() * 2.75;
      placeFirefly(x, y, z, 2.6, 4.7, 1.05);
    }

    // 4. Outer forest perimeter edges (remaining 20 fireflies)
    while (idx < FIREFLY_COUNT) {
      const zone = idx % 3;
      let x;
      let z;
      if (zone === 0) {
        // West forest perimeter edge
        x = -96.0 + rand() * 42.0;
        z = -18.0 + rand() * 94.0;
      } else if (zone === 1) {
        // East forest perimeter edge
        x = 54.0 + rand() * 42.0;
        z = -18.0 + rand() * 94.0;
      } else {
        // South woodland edge beyond south village bank
        x = -66.0 + rand() * 132.0;
        z = 67.5 + rand() * 20.5;
      }
      const y = 0.9 + rand() * 3.0;
      placeFirefly(x, y, z, 2.8, 5.0, 1.2);
    }

    this.fireflyGeo = new THREE.BufferGeometry();
    this.fireflyGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.fireflyGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    this.fireflyGeo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    this.fireflyGeo.setAttribute('aFreq', new THREE.BufferAttribute(freqs, 1));
    this.fireflyGeo.setAttribute('aWander', new THREE.BufferAttribute(wanders, 3));

    this.fireflyMat = new THREE.ShaderMaterial({
      vertexShader: FIREFLY_VERTEX_SHADER,
      fragmentShader: FIREFLY_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0 },
        uCoreColor: { value: new THREE.Color('#F7FFBE') },
        uHaloColor: { value: new THREE.Color('#D9FF7A') },
        uPixelRatio: { value: getSafePixelRatio() },
      },
      transparent: true,
      depthWrite: false,
      fog: false,
      blending: THREE.AdditiveBlending,
    });
    this.fireflyMat.name = 'CanalForestFirefliesMat';

    this.fireflyPoints = new THREE.Points(this.fireflyGeo, this.fireflyMat);
    this.fireflyPoints.name = 'CanalForestFireflies';
    this.fireflyPoints.frustumCulled = false;
    this.fireflyPoints.visible = false;

    this.group.add(this.fireflyPoints);
  }

  /**
   * Advances leaf motion, dust shimmer, firefly pulse/bob, and smooth preset cross-fades.
   * @param {number} dt Frame delta time in seconds (clamped <= 0.05s)
   * @param {number} elapsed Total elapsed time in seconds
   * @param {'afternoon'|'sunset'|'night'|{id: string}} [lightingPreset='afternoon']
   */
  update(dt, elapsed, lightingPreset = 'afternoon') {
    const safeDt = Math.min(Math.max(Number.isFinite(dt) ? dt : 0, 0), 0.05);
    this._internalElapsed += safeDt;
    const t = Number.isFinite(elapsed) ? elapsed : this._internalElapsed;

    const presetId =
      typeof lightingPreset === 'string'
        ? lightingPreset
        : lightingPreset && typeof lightingPreset.id === 'string'
          ? lightingPreset.id
          : 'afternoon';

    const isNight = presetId === 'night';
    const isSunset = presetId === 'sunset';

    // Target atmospheric parameters per preset
    const targetDustOpacity = isNight ? 0.0 : isSunset ? 0.72 : 0.56;
    const targetFireflyOpacity = isNight ? 0.96 : 0.0;

    if (isNight) {
      this._targetLeafTint.copy(LEAF_TINT_NIGHT);
    } else if (isSunset) {
      this._targetLeafTint.copy(LEAF_TINT_SUNSET);
    } else {
      this._targetLeafTint.copy(LEAF_TINT_AFTERNOON);
    }

    if (isSunset) {
      this._targetDustColor.copy(DUST_COLOR_SUNSET);
    } else if (!isNight) {
      this._targetDustColor.copy(DUST_COLOR_AFTERNOON);
    }

    // Snap cleanly on first update; smoothly cross-fade (~0.6s) on preset switches
    const blend = !this._hasInitializedPreset
      ? 1.0
      : 1.0 - Math.exp(-safeDt * 6.5);
    this._hasInitializedPreset = true;

    // 1. Update Layer 1: Drifting Konoha Leaves (visible in all 3 modes)
    this.leafMat.color.lerp(this._targetLeafTint, blend);
    this._updateLeaves(safeDt, t);

    // 2. Update Layer 2: Sunlit Dust Motes (Afternoon & Sunset only; 0 draw calls at Night)
    this._dustOpacity += (targetDustOpacity - this._dustOpacity) * blend;
    if (this._dustOpacity < 0.005 && targetDustOpacity === 0.0) {
      this._dustOpacity = 0.0;
    }
    this.dustMat.uniforms.uColor.value.lerp(this._targetDustColor, blend);
    this.dustMat.uniforms.uOpacity.value = this._dustOpacity;
    const showDust = this._dustOpacity > 0.005;
    this.dustPoints.visible = showDust;
    if (showDust) {
      this.dustMat.uniforms.uTime.value = t;
    }

    // 3. Update Layer 3: Canal & Forest Fireflies (Night only; 0 draw calls in Daytime)
    this._fireflyOpacity += (targetFireflyOpacity - this._fireflyOpacity) * blend;
    if (this._fireflyOpacity < 0.005 && targetFireflyOpacity === 0.0) {
      this._fireflyOpacity = 0.0;
    }
    this.fireflyMat.uniforms.uOpacity.value = this._fireflyOpacity;
    const showFireflies = this._fireflyOpacity > 0.005;
    this.fireflyPoints.visible = showFireflies;
    if (showFireflies) {
      this.fireflyMat.uniforms.uTime.value = t;
    }
  }

  _updateLeaves(dt, elapsed) {
    const dummy = this._dummy;
    const lx = this._leafX;
    const ly = this._leafY;
    const lz = this._leafZ;
    const vx = this._leafVx;
    const vy = this._leafVy;
    const vz = this._leafVz;
    const rx = this._leafRx;
    const ry = this._leafRy;
    const rz = this._leafRz;
    const sx = this._leafSpinX;
    const sy = this._leafSpinY;
    const sz = this._leafSpinZ;
    const sc = this._leafScale;
    const ph = this._leafPhase;
    const freq = this._leafSwirlFreq;
    const amp = this._leafSwirlAmp;

    // Slow macro breeze gust modulating across the village
    const gustX = Math.sin(elapsed * 0.27) * 0.55;
    const gustZ = Math.cos(elapsed * 0.21 + 0.8) * 0.35;

    for (let i = 0; i < LEAF_COUNT; i++) {
      const phase = ph[i];
      const f = freq[i];
      const a = amp[i];
      const angle = elapsed * f + phase;

      const swirlX = Math.sin(angle) * a + gustX;
      const swirlY = Math.cos(angle * 1.35 + phase) * 0.24;
      const swirlZ = Math.cos(angle * 0.85) * (a * 0.72) + gustZ;

      const nx = wrapRange(lx[i] + (vx[i] + swirlX) * dt, LEAF_BOUNDS.xMin, LEAF_BOUNDS.xMax);
      const ny = wrapRange(ly[i] + (vy[i] + swirlY) * dt, LEAF_BOUNDS.yMin, LEAF_BOUNDS.yMax);
      const nz = wrapRange(lz[i] + (vz[i] + swirlZ) * dt, LEAF_BOUNDS.zMin, LEAF_BOUNDS.zMax);

      lx[i] = nx;
      ly[i] = ny;
      lz[i] = nz;

      // Natural fluttering tumble
      rx[i] += (sx[i] + Math.sin(angle * 1.6) * 0.75) * dt;
      ry[i] += (sy[i] + Math.cos(angle * 1.2) * 0.65) * dt;
      rz[i] += (sz[i] + Math.sin(angle * 1.9 + 1.0) * 0.85) * dt;

      const scale = sc[i];
      dummy.position.set(nx, ny, nz);
      dummy.rotation.set(rx[i], ry[i], rz[i]);
      dummy.scale.set(scale, scale, scale);
      dummy.updateMatrix();
      this.leafMesh.setMatrixAt(i, dummy.matrix);
    }

    this.leafMesh.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    if (this.group && this.group.parent) {
      this.group.parent.remove(this.group);
    }
    if (this.leafGeo) this.leafGeo.dispose();
    if (this.leafMat) this.leafMat.dispose();
    if (this.dustGeo) this.dustGeo.dispose();
    if (this.dustMat) this.dustMat.dispose();
    if (this.fireflyGeo) this.fireflyGeo.dispose();
    if (this.fireflyMat) this.fireflyMat.dispose();
  }
}

export function createAtmosphere(scene) {
  return new AtmosphereSystem(scene);
}
