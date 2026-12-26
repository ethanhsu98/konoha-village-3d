import * as THREE from 'three';
import { STAGE_ANCHORS } from './terrain.js';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function hashPeriodic(ix, iy, px, py, seed) {
  const wx = ((ix % px) + px) % px;
  const wy = ((iy % py) + py) % py;
  const s = Math.sin(wx * 127.1 + wy * 311.7 + seed * 74.7) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * Tileable 2D value noise with exact integer periods (px, py) for seamless wrapping.
 */
function tileNoise(u, v, px, py, seed = 1) {
  const x = u * px;
  const y = v * py;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const a = hashPeriodic(ix, iy, px, py, seed);
  const b = hashPeriodic(ix + 1, iy, px, py, seed);
  const c = hashPeriodic(ix, iy + 1, px, py, seed);
  const d = hashPeriodic(ix + 1, iy + 1, px, py, seed);

  return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
}

/**
 * Generates a seamless directional wind-driven water normal map stretched horizontally
 * along the canal flow (X axis, ~4:1 elongation using layered directional fBM noise
 * rather than intersecting regular sine waves — eliminates polka-dot/honeycomb artifacts).
 */
function makeElongatedWaterNormalTexture(size = 256, seed = 11, repeatX = 16, repeatY = 2.6) {
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;

      // Gentle cross-flow domain warp so ripple bands undulate organically
      const warpV = (tileNoise(u, v, 3, 6, seed + 1.3) - 0.5) * 0.045;
      const vw = (v + warpV + 1.0) % 1.0;

      // ~4:1 horizontally elongated multi-octave directional fBM ripples (low freq X, higher freq Y)
      const o1 = tileNoise(u, vw, 4, 16, seed + 5.1) * 0.44;
      const o2 = tileNoise(u, vw, 8, 32, seed + 17.7) * 0.3;
      const o3 = tileNoise(u, vw, 16, 60, seed + 31.4) * 0.17;
      const o4 = tileNoise(u, vw, 28, 96, seed + 53.9) * 0.09;

      heights[y * size + x] = o1 + o2 + o3 + o4;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const strength = 1.65;

  const sample = (x, y) => heights[(((y % size) + size) % size) * size + (((x % size) + size) % size)];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const gx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const gy = (bl + 2 * b + br) - (tl + 2 * t + tr);

      // Emphasize cross-canal slope (gy) slightly over along-canal slope (gx) for calm horizontal shimmer
      const nx = -gx * strength * 0.65;
      const ny = gy * strength;
      const nz = 1.0;
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);

      const idx = (y * size + x) * 4;
      d[idx] = clamp(Math.round((nx * invLen * 0.5 + 0.5) * 255), 0, 255);
      d[idx + 1] = clamp(Math.round((ny * invLen * 0.5 + 0.5) * 255), 0, 255);
      d[idx + 2] = clamp(Math.round((nz * invLen * 0.5 + 0.5) * 255), 0, 255);
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

const FOAM_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const FOAM_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform vec3 uFoamTint;
  uniform vec4 uBoats[3];      // xyz = center (x, 0, z), w = halfLength
  uniform vec4 uDocks[4];      // x = centerX, y = innerZ, z = halfWidth, w = bankDir

  varying vec3 vWorldPos;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float sdBox2D(vec2 p, vec2 b) {
    vec2 d = abs(p) - b;
    return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
  }

  void main() {
    vec2 wp = vWorldPos.xz;

    // Horizontally elongated wind-driven noise for calm shimmering water & subtle edge foam
    float n1 = vnoise(vec2(wp.x * 0.35 + uTime * 0.16, wp.y * 1.45 + uTime * 0.05));
    float n2 = vnoise(vec2(wp.x * 0.72 - uTime * 0.11, wp.y * 2.85 - uTime * 0.04));
    float lacy = n1 * 0.62 + n2 * 0.38;

    // 1. Stone embankment walls at Z = 44.0 and Z = 62.0
    float dWall = min(abs(wp.y - 44.0), abs(wp.y - 62.0));
    float wallWave = sin(dWall * 7.2 - uTime * 1.8 + n1 * 2.4) * 0.5 + 0.5;
    float wallFoam = smoothstep(0.78, 0.05, dWall) * (0.42 + 0.58 * lacy)
                   + smoothstep(1.18, 0.18, dWall) * smoothstep(0.72, 0.96, wallWave) * 0.2;

    // 2. Main & side bridge abutments (X = 0, -58, +62 near bank walls)
    float abutFoam = 0.0;
    float bXs[3];
    bXs[0] = 0.0; bXs[1] = -58.0; bXs[2] = 62.0;
    float bHalfW[3];
    bHalfW[0] = 4.6; bHalfW[1] = 3.1; bHalfW[2] = 3.1;
    for (int i = 0; i < 3; i++) {
      float dN = sdBox2D(wp - vec2(bXs[i], 44.1), vec2(bHalfW[i], 0.92));
      float dS = sdBox2D(wp - vec2(bXs[i], 61.9), vec2(bHalfW[i], 0.92));
      float dA = min(dN, dS);
      abutFoam = max(abutFoam, smoothstep(1.05, 0.0, dA) * (0.45 + 0.55 * lacy));
    }

    // 3. Stone dock quays jutting into canal
    float dockFoam = 0.0;
    for (int i = 0; i < 4; i++) {
      vec4 dk = uDocks[i];
      float dD = sdBox2D(wp - vec2(dk.x, dk.y), vec2(dk.z, 1.25));
      float dWave = sin(dD * 6.4 - uTime * 1.7 + n2 * 2.2) * 0.5 + 0.5;
      dockFoam = max(dockFoam, smoothstep(0.76, 0.0, dD) * (0.42 + 0.58 * lacy) + smoothstep(1.25, 0.1, dD) * smoothstep(0.74, 0.97, dWave) * 0.18);
    }

    // 4. Subtle concentric hull-lap ripples & foam around all 3 moored wooden boats
    float boatFoam = 0.0;
    for (int i = 0; i < 3; i++) {
      vec4 bt = uBoats[i];
      vec2 rel = wp - vec2(bt.x, bt.z);
      vec2 scaled = rel / vec2(bt.w, 1.05);
      float ellDist = (length(scaled) - 1.0) * 1.45;
      float ring = sin(ellDist * 8.5 - uTime * 2.2 + n1 * 1.8) * 0.5 + 0.5;
      float hullBand = smoothstep(0.48, -0.04, ellDist) * smoothstep(-0.32, 0.02, ellDist) * (0.5 + 0.5 * lacy);
      float rippleRing = smoothstep(1.45, 0.14, ellDist) * smoothstep(-0.02, 0.08, ellDist) * smoothstep(0.74, 0.98, ring) * 0.28;
      boatFoam = max(boatFoam, hullBand + rippleRing);
    }

    // 5. Elongated calm sun-glint shimmer across rippled water (tracks live Afternoon / Sunset tint)
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    vec3 rippleN = normalize(vec3((n1 - 0.5) * 0.12, 1.0, (n2 - 0.5) * 0.22));
    vec3 halfVec = normalize(normalize(uSunDir) + viewDir);
    float specGlint = pow(max(dot(rippleN, halfVec), 0.0), 110.0) * 0.45;

    float foamAlpha = clamp(max(max(wallFoam, abutFoam), max(dockFoam, boatFoam)) * 0.4, 0.0, 0.46);
    vec3 glintCol = uSunColor * specGlint;

    float outAlpha = clamp(foamAlpha + specGlint * 0.48, 0.0, 0.6);
    if (outAlpha < 0.015) discard;

    vec3 color = mix(glintCol, uFoamTint, clamp(foamAlpha / max(outAlpha, 0.001), 0.0, 1.0));

    // Match scene FogExp2 cleanly so distant canal foam fades seamlessly into horizon haze
    float camDist = length(cameraPosition - vWorldPos);
    float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * camDist * camDist);
    color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));
    outAlpha *= (1.0 - clamp(fogFactor, 0.0, 1.0));

    gl_FragColor = vec4(color, outAlpha);
  }
`;

/**
 * Builds the Stage 4B calm shimmering canal water with ~4:1 horizontally elongated
 * directional fBM ripples (eliminating repeating polka-dot/honeycomb artifacts),
 * cooled #2D5A57 / #1E3F3E palette, live Afternoon/Sunset reflection sync, and subtle shoreline foam.
 * Total draw cost: 3 draw calls.
 *
 * @param {THREE.Scene} scene
 * @param {{ sunDirection?: THREE.Vector3, clearedMoorings?: Array<{x:number,z:number}>, fogColor?: string, fogDensity?: number }} [options]
 */
export function createCanalWater(scene, options = {}) {
  const waterGroup = new THREE.Group();
  waterGroup.name = 'CanalWaterSystem';

  const fullLength = 490;
  const canalWidth = STAGE_ANCHORS.canal.zMax - STAGE_ANCHORS.canal.zMin; // 18m
  const canalCenterZ = (STAGE_ANCHORS.canal.zMin + STAGE_ANCHORS.canal.zMax) * 0.5; // 53m

  // Dual horizontally elongated wind-driven fBM normal layers (different seeds & spatial scales)
  const rippleNormA = makeElongatedWaterNormalTexture(256, 13, 18, 2.6);
  const rippleNormB = makeElongatedWaterNormalTexture(256, 79, 13, 2.0);

  // Layer 1: Calm cooled shallow/mid canal water (#2D5A57, roughness 0.21, subtle normalScale 0.22)
  const waterMat = new THREE.MeshStandardMaterial({
    color: '#2D5A57',
    roughness: 0.21,
    metalness: 0.18,
    normalMap: rippleNormA,
    normalScale: new THREE.Vector2(0.2, 0.24),
    envMapIntensity: 1.2,
  });
  waterMat.name = 'CanalWaterPrimary';

  const waterGeo = new THREE.PlaneGeometry(fullLength, canalWidth, 64, 8);
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.rotation.x = -Math.PI / 2;
  waterMesh.position.set(0, STAGE_ANCHORS.canal.waterY, canalCenterZ);
  waterMesh.receiveShadow = true;
  waterMesh.name = 'CanalWaterBase';
  waterGroup.add(waterMesh);

  // Layer 2: Offset slower-drifting deep canal reflection layer (#1E3F3E, subtle normalScale 0.18)
  const sheenMat = new THREE.MeshStandardMaterial({
    color: '#1E3F3E',
    roughness: 0.19,
    metalness: 0.2,
    normalMap: rippleNormB,
    normalScale: new THREE.Vector2(0.16, 0.2),
    envMapIntensity: 1.35,
    transparent: true,
    opacity: 0.36,
    depthWrite: false,
  });
  sheenMat.name = 'CanalWaterSheenMat';

  const sheenMesh = new THREE.Mesh(waterGeo, sheenMat);
  sheenMesh.rotation.x = -Math.PI / 2;
  sheenMesh.position.set(0, STAGE_ANCHORS.canal.waterY + 0.014, canalCenterZ);
  sheenMesh.name = 'CanalWaterSheen';
  waterGroup.add(sheenMesh);

  // Layer 3: Subtle shoreline foam, boat hull ripples & live sun-glint overlay (1 draw call)
  const moorings = options.clearedMoorings ?? STAGE_ANCHORS.boatMoorings;
  const boatUniforms = [0, 1, 2].map((i) => {
    const b = moorings[i] ?? { x: -999, z: -999 };
    return new THREE.Vector4(b.x, 0, b.z, 3.55);
  });

  const dockSpecs = [
    ...STAGE_ANCHORS.boatMoorings.map((m) => ({ x: m.stepX, bank: m.bank })),
    { x: -12.0, bank: 'north' },
  ];
  const dockUniforms = [0, 1, 2, 3].map((i) => {
    const dk = dockSpecs[i] ?? { x: -999, bank: 'north' };
    const dir = dk.bank === 'north' ? 1 : -1;
    const innerZ = (dk.bank === 'north' ? STAGE_ANCHORS.canal.zMin : STAGE_ANCHORS.canal.zMax) + dir * 1.15;
    return new THREE.Vector4(dk.x, innerZ, 3.1, dir);
  });

  const foamMat = new THREE.ShaderMaterial({
    vertexShader: FOAM_VERTEX_SHADER,
    fragmentShader: FOAM_FRAGMENT_SHADER,
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: (options.sunDirection ?? new THREE.Vector3(-78, 92, 68).normalize()).clone() },
      uSunColor: { value: new THREE.Color('#FFF3D6') },
      uFogColor: { value: new THREE.Color(options.fogColor ?? '#D3D9D5') },
      uFogDensity: { value: options.fogDensity ?? 0.00155 },
      uFoamTint: { value: new THREE.Color('#DCE6E2') },
      uBoats: { value: boatUniforms },
      uDocks: { value: dockUniforms },
    },
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });

  const foamGeo = new THREE.PlaneGeometry(270, canalWidth);
  const foamMesh = new THREE.Mesh(foamGeo, foamMat);
  foamMesh.rotation.x = -Math.PI / 2;
  foamMesh.position.set(0, STAGE_ANCHORS.canal.waterY + 0.024, canalCenterZ);
  foamMesh.name = 'CanalShorelineFoam';
  waterGroup.add(foamMesh);

  scene.add(waterGroup);

  const _tmpFoamColor = new THREE.Color();
  const _afternoonFoam = new THREE.Color('#DCE6E2');

  return {
    waterGroup,
    updateWater(elapsedTime) {
      // Gentle differential X drift along canal flow (calm shimmering motion)
      rippleNormA.offset.x = (elapsedTime * 0.011) % 1;
      rippleNormA.offset.y = (elapsedTime * 0.0022) % 1;
      rippleNormB.offset.x = (elapsedTime * 0.0065 + 0.37) % 1;
      rippleNormB.offset.y = (-elapsedTime * 0.0018 + 0.21) % 1;
      foamMat.uniforms.uTime.value = elapsedTime;
    },
    syncLighting(lighting) {
      if (!lighting) return;
      foamMat.uniforms.uSunDir.value.copy(lighting.sunDirection);
      const state = lighting.liveState;
      if (state) {
        foamMat.uniforms.uSunColor.value.copy(state.waterGlintColor);
        foamMat.uniforms.uFogColor.value.copy(state.fogColor);
        foamMat.uniforms.uFogDensity.value = state.fogDensity;
        // Tint shoreline foam softly toward warm peach during sunset without washing out afternoon white
        _tmpFoamColor.copy(_afternoonFoam).lerp(state.waterGlintColor, 0.26);
        foamMat.uniforms.uFoamTint.value.copy(_tmpFoamColor);
      }
    },
    dispose() {
      rippleNormA.dispose();
      rippleNormB.dispose();
      waterGeo.dispose();
      foamGeo.dispose();
      waterMat.dispose();
      sheenMat.dispose();
      foamMat.dispose();
    },
  };
}
