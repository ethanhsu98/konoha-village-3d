import * as THREE from 'three';

/**
 * Modular Lighting & Atmosphere Preset Registry.
 * Stage 4A implements ONLY the `afternoon` preset; Stage 4B (`sunset`) and
 * Stage 4C (`night`) can register additional entries cleanly via registerLightingPreset()
 * or by extending LIGHTING_PRESETS without modifying Stage 4A logic.
 */
export const LIGHTING_PRESETS = {
  afternoon: {
    id: 'afternoon',
    label: 'Afternoon',
    exposure: 1.08,
    sky: {
      horizon: '#DCE0D8',
      midSky: '#8FB2CF',
      zenith: '#5D89B3',
      ground: '#8C775F',
      sunColor: '#FFF3D6',
      haloStrength: 0.44,
      haloExponent: 18.0,
      discExponent: 220.0,
    },
    sun: {
      color: '#FFE3B8',
      intensity: 2.8,
      position: [-78, 92, 68],
      target: [0, 12, -8],
    },
    hemisphere: {
      skyColor: '#B9CFE0',
      groundColor: '#8C775F',
      intensity: 0.85,
    },
    backFill: {
      color: '#9CB8D4',
      intensity: 0.35,
      position: [76, 46, -54],
    },
    fog: {
      color: '#CAD2D0',
      density: 0.0016,
    },
    envIntensity: 0.72,
    lanternEmissiveIntensity: 0.62,
  },
};

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uHorizonColor;
  uniform vec3 uMidSkyColor;
  uniform vec3 uZenithColor;
  uniform vec3 uGroundColor;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform float uHaloStrength;
  uniform float uHaloExponent;
  uniform float uDiscExponent;

  varying vec3 vWorldDir;

  void main() {
    vec3 dir = normalize(vWorldDir);
    float elev = dir.y;

    // Smooth atmospheric Rayleigh-like vertical sky gradient
    vec3 skyCol;
    if (elev >= 0.0) {
      float midT = smoothstep(0.0, 0.36, elev);
      float zenT = smoothstep(0.24, 0.92, elev);
      skyCol = mix(uHorizonColor, uMidSkyColor, midT);
      skyCol = mix(skyCol, uZenithColor, zenT);
    } else {
      float gndT = smoothstep(0.0, -0.25, elev);
      skyCol = mix(uHorizonColor, uGroundColor, gndT);
    }

    // Subtle soft Mie solar scattering halo + warm afternoon sun glow aligned with sun direction
    float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
    float broadGlow = pow(sunDot, 4.5) * (uHaloStrength * 0.36);
    float mieHalo = pow(sunDot, uHaloExponent) * uHaloStrength;
    float sunCore = pow(sunDot, uDiscExponent) * 0.55;
    float horizonFade = smoothstep(-0.08, 0.08, elev);

    skyCol += uSunColor * (broadGlow + mieHalo + sunCore) * horizonFade;

    gl_FragColor = vec4(skyCol, 1.0);
  }
`;

function createSkyShaderMaterial(skyCfg, sunDir) {
  return new THREE.ShaderMaterial({
    vertexShader: SKY_VERTEX_SHADER,
    fragmentShader: SKY_FRAGMENT_SHADER,
    uniforms: {
      uHorizonColor: { value: new THREE.Color(skyCfg.horizon) },
      uMidSkyColor: { value: new THREE.Color(skyCfg.midSky) },
      uZenithColor: { value: new THREE.Color(skyCfg.zenith) },
      uGroundColor: { value: new THREE.Color(skyCfg.ground) },
      uSunDir: { value: sunDir.clone() },
      uSunColor: { value: new THREE.Color(skyCfg.sunColor) },
      uHaloStrength: { value: skyCfg.haloStrength },
      uHaloExponent: { value: skyCfg.haloExponent },
      uDiscExponent: { value: skyCfg.discExponent },
    },
    side: THREE.BackSide,
    fog: false,
    depthWrite: false,
  });
}

/**
 * Bakes a lightweight procedural sky/ground PMREM environment map once on init
 * (zero external HDR download, mobile-safe) so water, brass finials, and roof tiles
 * reflect natural sky tones cleanly.
 */
function bakeProceduralEnvironment(renderer, skyCfg, sunDir) {
  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  pmremGenerator.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  const envGeo = new THREE.SphereGeometry(20, 24, 16);
  const envMat = createSkyShaderMaterial(skyCfg, sunDir);
  const envDome = new THREE.Mesh(envGeo, envMat);
  envScene.add(envDome);

  const renderTarget = pmremGenerator.fromScene(envScene, 0.04);

  envGeo.dispose();
  envMat.dispose();
  pmremGenerator.dispose();

  return renderTarget;
}

/**
 * Extension hook for Stage 4B (sunset) and Stage 4C (night) to register new presets.
 */
export function registerLightingPreset(id, config) {
  LIGHTING_PRESETS[id] = { id, ...config };
}

/**
 * Creates and attaches the modular Stage 4A afternoon lighting rig, procedural sky shader dome,
 * PMREM sky environment reflections, and aerial perspective fog.
 *
 * @param {THREE.Scene} scene
 * @param {THREE.WebGLRenderer} renderer
 * @param {{ initialPreset?: string, lanternMaterials?: THREE.MeshStandardMaterial[] }} [options]
 */
export function createLightingSystem(scene, renderer, options = {}) {
  const initialId = options.initialPreset ?? 'afternoon';
  const lanternMaterials = options.lanternMaterials ?? [];

  const sunDirection = new THREE.Vector3();

  // 1. Procedural sky dome (ShaderMaterial on large BackSide sphere)
  const initialCfg = LIGHTING_PRESETS[initialId] ?? LIGHTING_PRESETS.afternoon;
  sunDirection.set(...initialCfg.sun.position).normalize();
  const skyGeo = new THREE.SphereGeometry(780, 32, 20);
  const skyMat = createSkyShaderMaterial(initialCfg.sky, sunDirection);
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.name = 'ProceduralSkyDome';
  scene.add(skyDome);

  // 2. Warm late-afternoon key DirectionalLight with tightly fitted shadow frustum
  const sunLight = new THREE.DirectionalLight(initialCfg.sun.color, initialCfg.sun.intensity);
  sunLight.name = 'SunKeyLight';
  sunLight.castShadow = true;
  sunLight.shadow.camera.near = 20;
  sunLight.shadow.camera.far = 320;
  sunLight.shadow.camera.left = -138;
  sunLight.shadow.camera.right = 138;
  sunLight.shadow.camera.top = 112;
  sunLight.shadow.camera.bottom = -96;
  sunLight.shadow.bias = -0.0004;
  sunLight.shadow.normalBias = 0.04;
  sunLight.shadow.radius = 2.0;
  scene.add(sunLight);
  scene.add(sunLight.target);

  // 3. Balanced HemisphereLight + subtle cool back/side fill (no shadows)
  const hemiLight = new THREE.HemisphereLight(
    initialCfg.hemisphere.skyColor,
    initialCfg.hemisphere.groundColor,
    initialCfg.hemisphere.intensity
  );
  hemiLight.name = 'SkyGroundHemiLight';
  scene.add(hemiLight);

  const backFillLight = new THREE.DirectionalLight(
    initialCfg.backFill.color,
    initialCfg.backFill.intensity
  );
  backFillLight.name = 'CoolBackFillLight';
  backFillLight.castShadow = false;
  scene.add(backFillLight);

  let currentPreset = initialId;
  let envRenderTarget = null;
  let currentShadowSize = 0;

  function applyPreset(presetId) {
    const cfg = LIGHTING_PRESETS[presetId];
    if (!cfg) return;
    currentPreset = presetId;

    renderer.toneMappingExposure = cfg.exposure;

    // Update Sun key light & normalized sun direction
    sunLight.color.set(cfg.sun.color);
    sunLight.intensity = cfg.sun.intensity;
    sunLight.position.set(...cfg.sun.position);
    sunLight.target.position.set(...cfg.sun.target);
    sunLight.target.updateMatrixWorld();
    sunDirection.copy(sunLight.position).sub(sunLight.target.position).normalize();

    // Update Hemisphere & Cool Back/Side Fill lights
    hemiLight.color.set(cfg.hemisphere.skyColor);
    hemiLight.groundColor.set(cfg.hemisphere.groundColor);
    hemiLight.intensity = cfg.hemisphere.intensity;

    backFillLight.color.set(cfg.backFill.color);
    backFillLight.intensity = cfg.backFill.intensity;
    backFillLight.position.set(...cfg.backFill.position);

    // Update Procedural Sky Shader uniforms
    skyMat.uniforms.uHorizonColor.value.set(cfg.sky.horizon);
    skyMat.uniforms.uMidSkyColor.value.set(cfg.sky.midSky);
    skyMat.uniforms.uZenithColor.value.set(cfg.sky.zenith);
    skyMat.uniforms.uGroundColor.value.set(cfg.sky.ground);
    skyMat.uniforms.uSunDir.value.copy(sunDirection);
    skyMat.uniforms.uSunColor.value.set(cfg.sky.sunColor);
    skyMat.uniforms.uHaloStrength.value = cfg.sky.haloStrength;
    skyMat.uniforms.uHaloExponent.value = cfg.sky.haloExponent;
    skyMat.uniforms.uDiscExponent.value = cfg.sky.discExponent;

    // Update Aerial Perspective Fog & Background
    scene.background = new THREE.Color(cfg.fog.color);
    scene.fog = new THREE.FogExp2(cfg.fog.color, cfg.fog.density);

    // Bake lightweight PMREM environment reflections once per preset
    if (envRenderTarget) {
      envRenderTarget.dispose();
      envRenderTarget = null;
    }
    envRenderTarget = bakeProceduralEnvironment(renderer, cfg.sky, sunDirection);
    scene.environment = envRenderTarget.texture;
    scene.environmentIntensity = cfg.envIntensity;

    // Optional hook for lantern emissive scaling (ready for Stage 4B/4C sunset & night)
    for (const mat of lanternMaterials) {
      if (mat && mat.userData?.nightLantern) {
        mat.emissiveIntensity = cfg.lanternEmissiveIntensity;
      }
    }
  }

  function setShadowMapSize(size) {
    if (currentShadowSize === size) return;
    currentShadowSize = size;
    sunLight.shadow.mapSize.set(size, size);
    if (sunLight.shadow.map) {
      sunLight.shadow.map.dispose();
      sunLight.shadow.map = null;
    }
  }

  function registerLanternMaterial(mat) {
    if (mat && !lanternMaterials.includes(mat)) {
      lanternMaterials.push(mat);
      const cfg = LIGHTING_PRESETS[currentPreset];
      if (cfg && mat.userData?.nightLantern) {
        mat.emissiveIntensity = cfg.lanternEmissiveIntensity;
      }
    }
  }

  function dispose() {
    if (envRenderTarget) {
      envRenderTarget.dispose();
      envRenderTarget = null;
    }
    skyGeo.dispose();
    skyMat.dispose();
  }

  // Apply initial afternoon preset immediately
  applyPreset(initialId);

  return {
    presets: LIGHTING_PRESETS,
    get currentPreset() {
      return currentPreset;
    },
    sunLight,
    hemiLight,
    backFillLight,
    sunDirection,
    skyDome,
    applyPreset,
    setShadowMapSize,
    registerLanternMaterial,
    dispose,
  };
}
