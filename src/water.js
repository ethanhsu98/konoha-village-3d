import * as THREE from 'three';
import { STAGE_ANCHORS } from './terrain.js';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Generates a tileable multi-directional water ripple normal map using a 3x3 Sobel filter.
 */
function makeWaterNormalTexture(size = 256, seed = 0, repeatX = 36, repeatY = 3.2) {
  const heights = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const ny = (y / size) * Math.PI * 2;
    for (let x = 0; x < size; x++) {
      const nx = (x / size) * Math.PI * 2;
      const w1 = Math.sin(nx * 2 + ny * 3 + seed) * 0.36;
      const w2 = Math.sin(nx * 5 - ny * 4 + seed * 1.7) * 0.25;
      const w3 = Math.cos(nx * 8 + ny * 7 - seed * 0.9) * 0.16;
      const w4 = Math.sin(nx * 14 - ny * 11 + seed * 2.3) * 0.1;
      const w5 = Math.cos(nx * 20 + ny * 17 + seed * 3.1) * 0.06;
      heights[y * size + x] = w1 + w2 + w3 + w4 + w5;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const strength = 2.4;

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

      const nx = -gx * strength;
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

    // Animated organic water ripple noise for lacy shoreline foam
    float n1 = vnoise(wp * 0.95 + vec2(uTime * 0.28, uTime * 0.14));
    float n2 = vnoise(wp * 2.15 - vec2(uTime * 0.36, -uTime * 0.22));
    float lacy = n1 * 0.62 + n2 * 0.38;

    // 1. Stone embankment walls at Z = 44.0 and Z = 62.0
    float dWallN = abs(wp.y - 44.0);
    float dWallS = abs(wp.y - 62.0);
    float dWall = min(dWallN, dWallS);
    float wallWave = sin(dWall * 7.5 - uTime * 2.2 + n1 * 3.0) * 0.5 + 0.5;
    float wallFoam = smoothstep(0.92, 0.06, dWall) * (0.45 + 0.55 * lacy)
                   + smoothstep(1.35, 0.22, dWall) * smoothstep(0.68, 0.95, wallWave) * 0.25;

    // 2. Main & side bridge abutments (X = 0, -58, +62 near bank walls)
    float abutFoam = 0.0;
    float bXs[3];
    bXs[0] = 0.0; bXs[1] = -58.0; bXs[2] = 62.0;
    float bHalfW[3];
    bHalfW[0] = 4.6; bHalfW[1] = 3.1; bHalfW[2] = 3.1;
    for (int i = 0; i < 3; i++) {
      float dN = sdBox2D(wp - vec2(bXs[i], 44.1), vec2(bHalfW[i], 0.95));
      float dS = sdBox2D(wp - vec2(bXs[i], 61.9), vec2(bHalfW[i], 0.95));
      float dA = min(dN, dS);
      abutFoam = max(abutFoam, smoothstep(1.15, 0.0, dA) * (0.5 + 0.5 * lacy));
    }

    // 3. Stone dock quays jutting into canal
    float dockFoam = 0.0;
    for (int i = 0; i < 4; i++) {
      vec4 dk = uDocks[i];
      float dD = sdBox2D(wp - vec2(dk.x, dk.y), vec2(dk.z, 1.25));
      float dWave = sin(dD * 6.5 - uTime * 2.0 + n2 * 2.5) * 0.5 + 0.5;
      dockFoam = max(dockFoam, smoothstep(0.85, 0.0, dD) * (0.45 + 0.55 * lacy) + smoothstep(1.4, 0.1, dD) * smoothstep(0.7, 0.96, dWave) * 0.22);
    }

    // 4. Concentric hull-lap ripples & foam around all 3 moored wooden boats
    float boatFoam = 0.0;
    for (int i = 0; i < 3; i++) {
      vec4 bt = uBoats[i];
      vec2 rel = wp - vec2(bt.x, bt.z);
      // Elliptical hull distance approximation (3.55m x 1.04m)
      vec2 scaled = rel / vec2(bt.w, 1.05);
      float ellDist = (length(scaled) - 1.0) * 1.45;
      float ring = sin(ellDist * 9.0 - uTime * 2.6 + n1 * 2.0) * 0.5 + 0.5;
      float hullBand = smoothstep(0.55, -0.05, ellDist) * smoothstep(-0.35, 0.02, ellDist) * (0.55 + 0.45 * lacy);
      float rippleRing = smoothstep(1.65, 0.15, ellDist) * smoothstep(-0.02, 0.08, ellDist) * smoothstep(0.72, 0.98, ring) * 0.34;
      boatFoam = max(boatFoam, hullBand + rippleRing);
    }

    // 5. Subtle warm sun-glint shimmer across rippled open canal water
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    vec3 rippleN = normalize(vec3((n1 - 0.5) * 0.28, 1.0, (n2 - 0.5) * 0.28));
    vec3 halfVec = normalize(normalize(uSunDir) + viewDir);
    float specGlint = pow(max(dot(rippleN, halfVec), 0.0), 96.0) * 0.52;

    float foamAlpha = clamp(max(max(wallFoam, abutFoam), max(dockFoam, boatFoam)) * 0.46, 0.0, 0.55);
    vec3 foamCol = vec3(0.86, 0.91, 0.89);
    vec3 glintCol = uSunColor * specGlint;

    float outAlpha = clamp(foamAlpha + specGlint * 0.55, 0.0, 0.68);
    if (outAlpha < 0.015) discard;

    vec3 color = mix(glintCol, foamCol, clamp(foamAlpha / max(outAlpha, 0.001), 0.0, 1.0));

    // Match scene FogExp2 cleanly so distant canal foam fades seamlessly into horizon haze
    float camDist = length(cameraPosition - vWorldPos);
    float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * camDist * camDist);
    color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));
    outAlpha *= (1.0 - clamp(fogFactor, 0.0, 1.0));

    gl_FragColor = vec4(color, outAlpha);
  }
`;

/**
 * Builds the Stage 4A upgraded animated canal water (dual-layer scrolling procedural
 * normal maps reflecting the procedural PMREM sky + warm sun glint + shoreline foam
 * along stone walls, bridge abutments, docks, and all 3 moored boats).
 * Total draw cost: 3 draw calls.
 *
 * @param {THREE.Scene} scene
 * @param {{ sunDirection?: THREE.Vector3, clearedMoorings?: Array<{x:number,z:number}>, fogColor?: string, fogDensity?: number }} [options]
 */
export function createCanalWater(scene, options = {}) {
  const waterGroup = new THREE.Group();
  waterGroup.name = 'CanalWaterSystem';

  // Extend water plane out across [-245, +245] so high overviews never see abrupt ends
  const fullLength = 490;
  const canalWidth = STAGE_ANCHORS.canal.zMax - STAGE_ANCHORS.canal.zMin; // 18m
  const canalCenterZ = (STAGE_ANCHORS.canal.zMin + STAGE_ANCHORS.canal.zMax) * 0.5; // 53m

  const rippleNormA = makeWaterNormalTexture(256, 0.0, 44, 2.8);
  const rippleNormB = makeWaterNormalTexture(256, 2.7, 34, 2.2);

  // Layer 1: Deep teal-green reflective rippling water (#3A6661, roughness 0.14, metalness 0.2)
  const waterMat = new THREE.MeshStandardMaterial({
    color: '#3A6661',
    roughness: 0.14,
    metalness: 0.2,
    normalMap: rippleNormA,
    normalScale: new THREE.Vector2(0.42, 0.42),
    envMapIntensity: 1.45,
  });
  waterMat.name = 'CanalWaterPrimary';

  const waterGeo = new THREE.PlaneGeometry(fullLength, canalWidth, 64, 8);
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.rotation.x = -Math.PI / 2;
  waterMesh.position.set(0, STAGE_ANCHORS.canal.waterY, canalCenterZ);
  waterMesh.receiveShadow = true;
  waterMesh.name = 'CanalWaterBase';
  waterGroup.add(waterMesh);

  // Layer 2: Counter-scrolling specular sheen layer (#264744 deep tint + crisp sky/sun reflections)
  const sheenMat = new THREE.MeshStandardMaterial({
    color: '#264744',
    roughness: 0.1,
    metalness: 0.24,
    normalMap: rippleNormB,
    normalScale: new THREE.Vector2(0.32, 0.32),
    envMapIntensity: 1.6,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });
  sheenMat.name = 'CanalWaterSheenMat';

  const sheenMesh = new THREE.Mesh(waterGeo, sheenMat);
  sheenMesh.rotation.x = -Math.PI / 2;
  sheenMesh.position.set(0, STAGE_ANCHORS.canal.waterY + 0.014, canalCenterZ);
  sheenMesh.name = 'CanalWaterSheen';
  waterGroup.add(sheenMesh);

  // Layer 3: Shoreline foam, boat hull ripples & subtle afternoon sun-glint overlay (1 draw call)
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
      uSunColor: { value: new THREE.Color('#FFF2D2') },
      uFogColor: { value: new THREE.Color(options.fogColor ?? '#CAD2D0') },
      uFogDensity: { value: options.fogDensity ?? 0.0016 },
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
  foamMesh.position.set(0, STAGE_ANCHORS.canal.waterY + 0.025, canalCenterZ);
  foamMesh.name = 'CanalShorelineFoam';
  waterGroup.add(foamMesh);

  scene.add(waterGroup);

  return {
    waterGroup,
    updateWater(elapsedTime) {
      rippleNormA.offset.x = (elapsedTime * 0.024) % 1;
      rippleNormA.offset.y = (elapsedTime * 0.009) % 1;
      rippleNormB.offset.x = (-elapsedTime * 0.017) % 1;
      rippleNormB.offset.y = (elapsedTime * 0.014) % 1;
      foamMat.uniforms.uTime.value = elapsedTime;
    },
    syncLighting(lighting) {
      if (!lighting) return;
      foamMat.uniforms.uSunDir.value.copy(lighting.sunDirection);
      const cfg = lighting.presets[lighting.currentPreset];
      if (cfg) {
        foamMat.uniforms.uSunColor.value.set(cfg.sky.sunColor);
        foamMat.uniforms.uFogColor.value.set(cfg.fog.color);
        foamMat.uniforms.uFogDensity.value = cfg.fog.density;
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
