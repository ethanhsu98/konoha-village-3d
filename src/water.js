import * as THREE from 'three';
import { STAGE_ANCHORS, getOuterCanalProfile } from './terrain.js';

// ---------------------------------------------------------------------------
// Seamless Periodic Cross-Wise / Gently Isotropic Liquid Ripple Normal Maps
// ---------------------------------------------------------------------------

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function hashPeriodic(ix, iy, px, py, seed) {
  const x = ((ix % px) + px) % px;
  const y = ((iy % py) + py) % py;
  const n = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

function tileNoise(u, v, freqX, freqY, seed) {
  const x = u * freqX;
  const y = v * freqY;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const a = hashPeriodic(ix, iy, freqX, freqY, seed);
  const b = hashPeriodic(ix + 1, iy, freqX, freqY, seed);
  const c = hashPeriodic(ix, iy + 1, freqX, freqY, seed);
  const d = hashPeriodic(ix + 1, iy + 1, freqX, freqY, seed);

  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function tileFbm(u, v, baseFreqX, baseFreqY, octaves, seed) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fx = baseFreqX;
  let fy = baseFreqY;
  for (let i = 0; i < octaves; i++) {
    sum += amp * tileNoise(u, v, fx, fy, seed + i * 31);
    norm += amp;
    fx *= 2;
    fy *= 2;
    amp *= 0.5;
  }
  return sum / norm;
}

/**
 * Generates a seamless liquid water normal map with cross-wise crests running roughly
 * across the canal width (Z axis, ~1:2 gentle width-to-length ratio perpendicular to the
 * Canal Boat +X sightline) blended with multi-scale non-periodic fBM capillary ripples.
 * Eliminates both radial speed-line smearing and polka-dot sine grids.
 */
function makeCrossRippleWaterNormalTexture(size = 256, seed = 17, repeatX = 76, repeatY = 3.0) {
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size; // Across canal width (Z)
    for (let x = 0; x < size; x++) {
      const u = x / size; // Along canal length (X)

      // Organic domain warp prevents straight parallel bands or grid interference
      const warpU = (tileFbm(u, v, 4, 4, 2, seed + 3) - 0.5) * 0.14;
      const warpV = (tileFbm(u, v, 4, 4, 2, seed + 19) - 0.5) * 0.14;
      const uW = (u + warpU + 1.0) % 1.0;
      const vW = (v + warpV + 1.0) % 1.0;

      // Cross-wise wind ripples (~1.8:1–2:1 wider along Z than X -> crests sit perpendicular to +X view)
      const swell = tileFbm(uW, vW, 8, 4, 3, seed + 7);
      const midRipples = tileFbm((uW + 0.31) % 1.0, (vW + 0.17) % 1.0, 14, 8, 3, seed + 41);
      // Nearly isotropic multi-scale capillary chop for crisp reflective liquid glints
      const capillary = tileFbm(u, v, 24, 18, 2, seed + 89);
      const micro = tileNoise(u, v, 44, 38, seed + 131);

      heights[y * size + x] =
        swell * 0.44 + midRipples * 0.32 + capillary * 0.17 + micro * 0.07;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const strength = 3.2;

  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;

      // 3x3 Sobel filter for smooth, artifact-free liquid normals
      const tl = heights[ym * size + xm];
      const tc = heights[ym * size + x];
      const tr = heights[ym * size + xp];
      const ml = heights[y * size + xm];
      const mr = heights[y * size + xp];
      const bl = heights[yp * size + xm];
      const bc = heights[yp * size + x];
      const br = heights[yp * size + xp];

      const gx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * strength;
      const gy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * strength;

      let nx = -gx;
      let ny = -gy;
      let nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1.0;
      nx /= len;
      ny /= len;
      nz /= len;

      const idx = (y * size + x) * 4;
      d[idx] = clamp(Math.round((nx * 0.5 + 0.5) * 255), 0, 255);
      d[idx + 1] = clamp(Math.round((ny * 0.5 + 0.5) * 255), 0, 255);
      d[idx + 2] = clamp(Math.round((nz * 0.5 + 0.5) * 255), 0, 255);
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
  return tex;
}

// ---------------------------------------------------------------------------
// Shoreline Foam, Crisp Sun/Moon Glint & Night Lantern Reflection Shimmer
// ---------------------------------------------------------------------------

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
  uniform float uFoamOpacity;
  uniform float uGlintStrength;
  uniform float uNightFactor;
  uniform vec4 uBoats[3];
  uniform vec4 uDocks[4];

  varying vec3 vWorldPos;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float vNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm2(vec2 p) {
    return vNoise(p) * 0.62 + vNoise(p * 2.13 + vec2(4.1, 2.7)) * 0.38;
  }

  void main() {
    float x = vWorldPos.x;
    float z = vWorldPos.z;

    // Cross-wise water motion noise (varies faster across X than Z so crests sit perpendicular to +X view)
    float n1 = fbm2(vec2(x * 0.72 - uTime * 0.32, z * 0.42 + uTime * 0.08));
    float n2 = fbm2(vec2(x * 1.35 + uTime * 0.22, z * 0.85 - uTime * 0.12));
    float lacy = smoothstep(0.28, 0.76, n1 * 0.6 + n2 * 0.4);

    // 1. Subtle shoreline ripples & foam hugging north (Z=44) and south (Z=62) stone embankments
    float wallDist = min(abs(z - 44.0), abs(z - 62.0));
    float wallWave = sin(wallDist * 7.8 - uTime * 2.2 + n1 * 2.6) * 0.5 + 0.5;
    float wallMask = smoothstep(1.3, 0.04, wallDist) * (0.45 + 0.55 * lacy);
    float wallLine = smoothstep(1.65, 0.2, wallDist) * smoothstep(0.7, 0.96, wallWave) * 0.24;
    float wallFadeX = smoothstep(140.0, 128.0, abs(x));
    float wallFoam = (wallMask + wallLine) * wallFadeX;

    // 2. Subtle foam around bridge stone abutments (Main X=0, Side X=-58, +62)
    float abutFoam = 0.0;
    float bx[3];
    bx[0] = 0.0; bx[1] = -58.0; bx[2] = 62.0;
    float bw[3];
    bw[0] = 4.9; bw[1] = 3.2; bw[2] = 3.2;
    for (int i = 0; i < 3; i++) {
      float dxA = max(abs(x - bx[i]) - bw[i], 0.0);
      float dzN = max(abs(z - 44.3) - 0.8, 0.0);
      float dzS = max(abs(z - 61.7) - 0.8, 0.0);
      float dA = min(length(vec2(dxA, dzN)), length(vec2(dxA, dzS)));
      abutFoam = max(abutFoam, smoothstep(1.1, 0.08, dA) * (0.45 + 0.55 * lacy));
    }

    // 3. Stone dock quays extending into water
    float dockFoam = 0.0;
    for (int i = 0; i < 4; i++) {
      vec4 dk = uDocks[i];
      float dxD = max(abs(x - dk.x) - dk.z, 0.0);
      float dzD = max(abs(z - dk.y) - 1.25, 0.0);
      float dD = length(vec2(dxD, dzD));
      dockFoam = max(dockFoam, smoothstep(0.95, 0.05, dD) * (0.45 + 0.55 * lacy));
    }

    // 4. Gently animated ripple halos around the 3 moored wooden boats
    float boatFoam = 0.0;
    for (int i = 0; i < 3; i++) {
      vec4 bt = uBoats[i];
      vec2 rel = vec2(x - bt.x, z - bt.z);
      vec2 scaled = rel / vec2(bt.w, 1.05);
      float ellDist = (length(scaled) - 1.0) * 1.45;
      float ring = sin(ellDist * 8.2 - uTime * 2.1 + n1 * 1.9) * 0.5 + 0.5;
      float hullBand = smoothstep(0.46, -0.04, ellDist) * smoothstep(-0.3, 0.02, ellDist) * (0.5 + 0.5 * lacy);
      float rippleRing = smoothstep(1.4, 0.14, ellDist) * smoothstep(-0.02, 0.08, ellDist) * smoothstep(0.74, 0.98, ring) * 0.26;
      boatFoam = max(boatFoam, hullBand + rippleRing);
    }

    // 5. Crisp directional sun/moon specular glint across cross-rippled water
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    vec3 rippleN = normalize(vec3((n1 - 0.5) * 0.24, 1.0, (n2 - 0.5) * 0.18));
    vec3 halfVec = normalize(normalize(uSunDir) + viewDir);
    float specGlint = pow(max(dot(rippleN, halfVec), 0.0), 96.0) * uGlintStrength;

    // 6. Night-mode warm lantern shimmer reflecting across dark mirror water under bridge & docks
    float lanternGlow = 0.0;
    if (uNightFactor > 0.01) {
      float ripMod = 0.58 + 0.42 * smoothstep(0.22, 0.84, n1 * 0.55 + n2 * 0.45);
      // 4 main bridge corner lanterns (X = +-3.86, Z = 43 / 63) + warm arch bounce
      vec2 lp[5];
      lp[0] = vec2(-3.86, 44.3);
      lp[1] = vec2(3.86, 44.3);
      lp[2] = vec2(-3.86, 61.7);
      lp[3] = vec2(3.86, 61.7);
      lp[4] = vec2(-12.2, 58.0); // subtle warm pool near covered foreground boat
      for (int i = 0; i < 5; i++) {
        vec2 dv = vec2(x - lp[i].x, z - lp[i].y);
        // Stretch specular reflection softly along view-projected axis
        float distSq = dv.x * dv.x * 0.045 + dv.y * dv.y * 0.075;
        float pool = exp(-distSq) * (i == 4 ? 0.55 : 0.92);
        lanternGlow += pool * ripMod;
      }
      // Subtle avenue lantern spill onto north canal edge near X=0
      float aveSpill = exp(-(x * x * 0.014 + (z - 44.0) * (z - 44.0) * 0.032)) * 0.55 * ripMod;
      lanternGlow = clamp((lanternGlow + aveSpill) * uNightFactor, 0.0, 1.25);
    }

    float foamAlpha = clamp(max(max(wallFoam, abutFoam), max(dockFoam, boatFoam)) * uFoamOpacity, 0.0, 0.44);
    vec3 glintCol = uSunColor * specGlint + vec3(1.0, 0.68, 0.30) * lanternGlow * 0.85;
    float lightAlpha = clamp(specGlint * 0.52 + lanternGlow * 0.58, 0.0, 0.72);

    float outAlpha = clamp(foamAlpha + lightAlpha, 0.0, 0.76);
    if (outAlpha < 0.012) discard;

    vec3 color = mix(glintCol, uFoamTint, clamp(foamAlpha / max(outAlpha, 0.001), 0.0, 1.0));

    // Match scene FogExp2 cleanly so distant canal foam & shimmer fade seamlessly into horizon haze
    float camDist = length(cameraPosition - vWorldPos);
    float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * camDist * camDist);
    color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));
    outAlpha *= (1.0 - clamp(fogFactor, 0.0, 1.0));

    gl_FragColor = vec4(color, outAlpha);
  }
`;

/**
 * Builds the Stage 4C reflective liquid canal water with cross-wise / gently isotropic
 * multi-scale fBM ripples (eliminating speed-line smearing and polka-dot grids), live
 * Afternoon / Sunset / Night tint & reflection sync, and night-time warm lantern shimmer.
 * Total draw cost: 3 draw calls.
 *
 * @param {THREE.Scene} scene
 * @param {{ sunDirection?: THREE.Vector3, clearedMoorings?: Array<{x:number,z:number}>, fogColor?: string, fogDensity?: number }} [options]
 */
export function createCanalWater(scene, options = {}) {
  const waterGroup = new THREE.Group();
  waterGroup.name = 'CanalWaterSystem';

  const fullLength = 516;
  const canalWidth = STAGE_ANCHORS.canal.zMax - STAGE_ANCHORS.canal.zMin; // 18m
  const canalCenterZ = (STAGE_ANCHORS.canal.zMin + STAGE_ANCHORS.canal.zMax) * 0.5; // 53m

  // Dual non-commensurate isotropic-world cross-ripple normal maps (zero radial stretching)
  const rippleNormA = makeCrossRippleWaterNormalTexture(256, 17, 78, 3.0);
  const rippleNormB = makeCrossRippleWaterNormalTexture(256, 83, 54, 2.2);

  // Layer 1: Reflective liquid jade-teal base (#1E4E4B Afternoon -> rose-indigo Sunset -> #0A1A26 Night)
  const waterMat = new THREE.MeshStandardMaterial({
    color: '#1E4E4B',
    roughness: 0.11,
    metalness: 0.22,
    normalMap: rippleNormA,
    normalScale: new THREE.Vector2(0.28, 0.28),
    envMapIntensity: 1.35,
  });
  waterMat.name = 'CanalWaterPrimary';

  const waterGeo = new THREE.PlaneGeometry(fullLength, canalWidth, 88, 8);
  // Gently bend & narrow outer canal ends (|x| > 148) to follow the wooded valley bend cleanly
  const wPos = waterGeo.attributes.position;
  for (let i = 0; i < wPos.count; i++) {
    const vx = wPos.getX(i);
    const vy = wPos.getY(i);
    const prof = getOuterCanalProfile(vx);
    const widthScale = prof.halfWidth / 9.0;
    const zOffset = prof.centerZ - canalCenterZ;
    wPos.setY(i, vy * widthScale - zOffset);
  }
  waterGeo.computeVertexNormals();

  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.rotation.x = -Math.PI / 2;
  waterMesh.position.set(0, STAGE_ANCHORS.canal.waterY, canalCenterZ);
  waterMesh.receiveShadow = true;
  waterMesh.name = 'CanalWaterBase';
  waterGroup.add(waterMesh);

  // Layer 2: Counter-drifting deeper reflective liquid sheen layer
  const sheenMat = new THREE.MeshStandardMaterial({
    color: '#103233',
    roughness: 0.09,
    metalness: 0.24,
    normalMap: rippleNormB,
    normalScale: new THREE.Vector2(0.26, 0.26),
    envMapIntensity: 1.45,
    transparent: true,
    opacity: 0.4,
    depthWrite: false,
  });
  sheenMat.name = 'CanalWaterSheenMat';

  const sheenMesh = new THREE.Mesh(waterGeo, sheenMat);
  sheenMesh.rotation.x = -Math.PI / 2;
  sheenMesh.position.set(0, STAGE_ANCHORS.canal.waterY + 0.014, canalCenterZ);
  sheenMesh.name = 'CanalWaterSheen';
  waterGroup.add(sheenMesh);

  // Layer 3: Subtle shoreline foam, boat hull ripples, sun/moon glint & night lantern shimmer (1 draw call)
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
      uFoamOpacity: { value: 0.36 },
      uGlintStrength: { value: 0.55 },
      uNightFactor: { value: 0.0 },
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
  const _nightFoam = new THREE.Color('#3C546E');

  return {
    waterGroup,
    updateWater(elapsedTime) {
      // Gentle multi-axis drift so cross-ripples shimmer organically like flowing water
      rippleNormA.offset.x = (elapsedTime * 0.024) % 1;
      rippleNormA.offset.y = (elapsedTime * 0.008) % 1;
      rippleNormB.offset.x = (-elapsedTime * 0.015 + 0.37) % 1;
      rippleNormB.offset.y = (elapsedTime * 0.011 + 0.21) % 1;
      foamMat.uniforms.uTime.value = elapsedTime;
    },
    syncLighting(lighting) {
      if (!lighting) return;
      foamMat.uniforms.uSunDir.value.copy(lighting.sunDirection);
      const state = lighting.liveState;
      if (state) {
        waterMat.color.copy(state.waterShallowColor);
        sheenMat.color.copy(state.waterDeepColor);

        foamMat.uniforms.uSunColor.value.copy(state.waterGlintColor);
        foamMat.uniforms.uFogColor.value.copy(state.fogColor);
        foamMat.uniforms.uFogDensity.value = state.fogDensity;
        foamMat.uniforms.uNightFactor.value = state.nightFactor;
        foamMat.uniforms.uGlintStrength.value = THREE.MathUtils.lerp(0.62, 0.42, state.nightFactor);
        foamMat.uniforms.uFoamOpacity.value = THREE.MathUtils.lerp(0.36, 0.16, state.nightFactor);

        // Blend shoreline foam from cool white (day) -> warm peach (sunset) -> dim slate-blue (night)
        _tmpFoamColor
          .copy(_afternoonFoam)
          .lerp(state.waterGlintColor, 0.28 * (1.0 - state.nightFactor))
          .lerp(_nightFoam, state.nightFactor * 0.82);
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
