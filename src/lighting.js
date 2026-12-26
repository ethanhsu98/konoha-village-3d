import * as THREE from 'three';

/**
 * Modular Lighting & Atmosphere Preset Registry.
 * Stage 4B ships calibrated `afternoon` and golden-hour `sunset` presets while keeping
 * registerLightingPreset() clean for Stage 4C (`night`).
 */
export const LIGHTING_PRESETS = {
  afternoon: {
    id: 'afternoon',
    label: 'Afternoon',
    exposure: 1.08,
    sky: {
      horizon: '#E4E5DC',
      midSky: '#A8C4D8',
      zenith: '#6F9AC2',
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
      color: '#D3D9D5',
      density: 0.00155,
    },
    envIntensity: 0.72,
    waterGlintColor: '#FFF3D6',
    lanternEmissiveIntensity: 0.62,
  },
  sunset: {
    id: 'sunset',
    label: 'Sunset',
    exposure: 1.05,
    sky: {
      horizon: '#F29A63',
      midSky: '#C97E78',
      zenith: '#45547A',
      ground: '#6E463A',
      sunColor: '#FFC078',
      haloStrength: 0.72,
      haloExponent: 9.5,
      discExponent: 160.0,
    },
    sun: {
      color: '#FF9E57',
      intensity: 2.65,
      position: [-118, 28, 52],
      target: [0, 12, -8],
    },
    hemisphere: {
      skyColor: '#6D7CA8',
      groundColor: '#7D5242',
      intensity: 0.65,
    },
    backFill: {
      color: '#D99472',
      intensity: 0.25,
      position: [86, 36, 72],
    },
    fog: {
      color: '#C98C78',
      density: 0.0018,
    },
    envIntensity: 0.78,
    waterGlintColor: '#FFB370',
    lanternEmissiveIntensity: 1.55,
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
      float midT = smoothstep(0.0, 0.34, elev);
      float zenT = smoothstep(0.22, 0.88, elev);
      skyCol = mix(uHorizonColor, uMidSkyColor, midT);
      skyCol = mix(skyCol, uZenithColor, zenT);
    } else {
      float gndT = smoothstep(0.0, -0.25, elev);
      skyCol = mix(uHorizonColor, uGroundColor, gndT);
    }

    // Soft Mie solar scattering halo + sun disc aligned with live sun direction
    float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
    float broadGlow = pow(sunDot, 3.8) * (uHaloStrength * 0.42);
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
 * Bakes a lightweight procedural sky/ground PMREM environment map (zero external HDR download,
 * mobile-safe). Results are cached per preset in createLightingSystem() for instant swaps.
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

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function createStateFromConfig(cfg) {
  return {
    exposure: cfg.exposure,
    skyHorizon: new THREE.Color(cfg.sky.horizon),
    skyMid: new THREE.Color(cfg.sky.midSky),
    skyZenith: new THREE.Color(cfg.sky.zenith),
    skyGround: new THREE.Color(cfg.sky.ground),
    skySunColor: new THREE.Color(cfg.sky.sunColor),
    haloStrength: cfg.sky.haloStrength,
    haloExponent: cfg.sky.haloExponent,
    discExponent: cfg.sky.discExponent,
    sunColor: new THREE.Color(cfg.sun.color),
    sunIntensity: cfg.sun.intensity,
    sunPosition: new THREE.Vector3(...cfg.sun.position),
    sunTarget: new THREE.Vector3(...cfg.sun.target),
    hemiSky: new THREE.Color(cfg.hemisphere.skyColor),
    hemiGround: new THREE.Color(cfg.hemisphere.groundColor),
    hemiIntensity: cfg.hemisphere.intensity,
    backFillColor: new THREE.Color(cfg.backFill.color),
    backFillIntensity: cfg.backFill.intensity,
    backFillPosition: new THREE.Vector3(...cfg.backFill.position),
    fogColor: new THREE.Color(cfg.fog.color),
    fogDensity: cfg.fog.density,
    envIntensity: cfg.envIntensity,
    waterGlintColor: new THREE.Color(cfg.waterGlintColor ?? cfg.sky.sunColor),
    lanternEmissiveIntensity: cfg.lanternEmissiveIntensity,
  };
}

function cloneState(s) {
  return {
    exposure: s.exposure,
    skyHorizon: s.skyHorizon.clone(),
    skyMid: s.skyMid.clone(),
    skyZenith: s.skyZenith.clone(),
    skyGround: s.skyGround.clone(),
    skySunColor: s.skySunColor.clone(),
    haloStrength: s.haloStrength,
    haloExponent: s.haloExponent,
    discExponent: s.discExponent,
    sunColor: s.sunColor.clone(),
    sunIntensity: s.sunIntensity,
    sunPosition: s.sunPosition.clone(),
    sunTarget: s.sunTarget.clone(),
    hemiSky: s.hemiSky.clone(),
    hemiGround: s.hemiGround.clone(),
    hemiIntensity: s.hemiIntensity,
    backFillColor: s.backFillColor.clone(),
    backFillIntensity: s.backFillIntensity,
    backFillPosition: s.backFillPosition.clone(),
    fogColor: s.fogColor.clone(),
    fogDensity: s.fogDensity,
    envIntensity: s.envIntensity,
    waterGlintColor: s.waterGlintColor.clone(),
    lanternEmissiveIntensity: s.lanternEmissiveIntensity,
  };
}

/**
 * Extension hook for Stage 4C (night) or custom lighting presets.
 */
export function registerLightingPreset(id, config) {
  LIGHTING_PRESETS[id] = { id, ...config };
}

/**
 * Creates and attaches the modular Stage 4B lighting rig (`afternoon` & golden-hour `sunset`),
 * procedural sky shader dome, cached per-preset PMREM sky reflections, aerial perspective fog,
 * and smooth ~0.6s cross-fade transitions.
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
  sunDirection
    .set(...initialCfg.sun.position)
    .sub(new THREE.Vector3(...initialCfg.sun.target))
    .normalize();
  const skyGeo = new THREE.SphereGeometry(780, 32, 20);
  const skyMat = createSkyShaderMaterial(initialCfg.sky, sunDirection);
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.name = 'ProceduralSkyDome';
  scene.add(skyDome);

  // 2. Key DirectionalLight with widened shadow frustum for crisp long golden-hour sunset shadows
  const sunLight = new THREE.DirectionalLight(initialCfg.sun.color, initialCfg.sun.intensity);
  sunLight.name = 'SunKeyLight';
  sunLight.castShadow = true;
  sunLight.shadow.camera.near = 18;
  sunLight.shadow.camera.far = 360;
  sunLight.shadow.camera.left = -158;
  sunLight.shadow.camera.right = 158;
  sunLight.shadow.camera.top = 120;
  sunLight.shadow.camera.bottom = -108;
  sunLight.shadow.bias = -0.00045;
  sunLight.shadow.normalBias = 0.045;
  sunLight.shadow.radius = 2.0;
  scene.add(sunLight);
  scene.add(sunLight.target);

  // 3. Hemisphere fill + subtle directional bounce/back fill (no shadows)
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
  backFillLight.name = 'SecondaryBounceFillLight';
  backFillLight.castShadow = false;
  scene.add(backFillLight);

  const sceneBgColor = new THREE.Color(initialCfg.fog.color);
  const sceneFog = new THREE.FogExp2(initialCfg.fog.color, initialCfg.fog.density);
  scene.background = sceneBgColor;
  scene.fog = sceneFog;

  let currentPreset = initialId;
  let currentShadowSize = 0;
  const envCache = new Map();
  const liveState = createStateFromConfig(initialCfg);
  let transition = null;

  function getOrBakeEnvironment(presetId) {
    if (envCache.has(presetId)) {
      return envCache.get(presetId);
    }
    const cfg = LIGHTING_PRESETS[presetId];
    const dir = new THREE.Vector3(...cfg.sun.position)
      .sub(new THREE.Vector3(...cfg.sun.target))
      .normalize();
    const rt = bakeProceduralEnvironment(renderer, cfg.sky, dir);
    envCache.set(presetId, rt);
    return rt;
  }

  function applyLiveStateToScene() {
    renderer.toneMappingExposure = liveState.exposure;

    sunLight.color.copy(liveState.sunColor);
    sunLight.intensity = liveState.sunIntensity;
    sunLight.position.copy(liveState.sunPosition);
    sunLight.target.position.copy(liveState.sunTarget);
    sunLight.target.updateMatrixWorld();
    sunDirection.copy(sunLight.position).sub(sunLight.target.position).normalize();

    hemiLight.color.copy(liveState.hemiSky);
    hemiLight.groundColor.copy(liveState.hemiGround);
    hemiLight.intensity = liveState.hemiIntensity;

    backFillLight.color.copy(liveState.backFillColor);
    backFillLight.intensity = liveState.backFillIntensity;
    backFillLight.position.copy(liveState.backFillPosition);

    skyMat.uniforms.uHorizonColor.value.copy(liveState.skyHorizon);
    skyMat.uniforms.uMidSkyColor.value.copy(liveState.skyMid);
    skyMat.uniforms.uZenithColor.value.copy(liveState.skyZenith);
    skyMat.uniforms.uGroundColor.value.copy(liveState.skyGround);
    skyMat.uniforms.uSunDir.value.copy(sunDirection);
    skyMat.uniforms.uSunColor.value.copy(liveState.skySunColor);
    skyMat.uniforms.uHaloStrength.value = liveState.haloStrength;
    skyMat.uniforms.uHaloExponent.value = liveState.haloExponent;
    skyMat.uniforms.uDiscExponent.value = liveState.discExponent;

    sceneBgColor.copy(liveState.fogColor);
    sceneFog.color.copy(liveState.fogColor);
    sceneFog.density = liveState.fogDensity;

    scene.environmentIntensity = liveState.envIntensity;

    for (const mat of lanternMaterials) {
      if (mat && mat.userData?.nightLantern) {
        mat.emissiveIntensity = liveState.lanternEmissiveIntensity;
      }
    }
  }

  /**
   * Switches to `presetId`, either immediately (`duration <= 0`) or via a smooth
   * cubic ease-in-out cross-fade (default 600ms). Cached PMREM environment swaps cleanly
   * without frame stutter.
   *
   * @param {string} presetId
   * @param {{ duration?: number }} [opts]
   */
  function applyPreset(presetId, opts = {}) {
    const cfg = LIGHTING_PRESETS[presetId];
    if (!cfg) return;

    const duration = opts.duration ?? 0;
    currentPreset = presetId;

    const targetEnv = getOrBakeEnvironment(presetId);

    if (duration <= 0) {
      transition = null;
      const targetState = createStateFromConfig(cfg);
      Object.assign(liveState, targetState);
      scene.environment = targetEnv.texture;
      applyLiveStateToScene();
      return;
    }

    transition = {
      startTime: performance.now(),
      duration,
      from: cloneState(liveState),
      to: createStateFromConfig(cfg),
      targetEnv,
      envSwapped: false,
    };
  }

  /**
   * Advances any active lighting cross-fade. Returns true while transitioning so
   * dependent systems (such as canal water glint/fog uniforms) stay smoothly synced.
   */
  function update(now) {
    if (!transition) return false;

    const rawT = THREE.MathUtils.clamp((now - transition.startTime) / transition.duration, 0, 1);
    const t = easeInOutCubic(rawT);
    const { from, to } = transition;

    liveState.exposure = THREE.MathUtils.lerp(from.exposure, to.exposure, t);
    liveState.skyHorizon.copy(from.skyHorizon).lerp(to.skyHorizon, t);
    liveState.skyMid.copy(from.skyMid).lerp(to.skyMid, t);
    liveState.skyZenith.copy(from.skyZenith).lerp(to.skyZenith, t);
    liveState.skyGround.copy(from.skyGround).lerp(to.skyGround, t);
    liveState.skySunColor.copy(from.skySunColor).lerp(to.skySunColor, t);
    liveState.haloStrength = THREE.MathUtils.lerp(from.haloStrength, to.haloStrength, t);
    liveState.haloExponent = THREE.MathUtils.lerp(from.haloExponent, to.haloExponent, t);
    liveState.discExponent = THREE.MathUtils.lerp(from.discExponent, to.discExponent, t);

    liveState.sunColor.copy(from.sunColor).lerp(to.sunColor, t);
    liveState.sunIntensity = THREE.MathUtils.lerp(from.sunIntensity, to.sunIntensity, t);
    liveState.sunPosition.lerpVectors(from.sunPosition, to.sunPosition, t);
    liveState.sunTarget.lerpVectors(from.sunTarget, to.sunTarget, t);

    liveState.hemiSky.copy(from.hemiSky).lerp(to.hemiSky, t);
    liveState.hemiGround.copy(from.hemiGround).lerp(to.hemiGround, t);
    liveState.hemiIntensity = THREE.MathUtils.lerp(from.hemiIntensity, to.hemiIntensity, t);

    liveState.backFillColor.copy(from.backFillColor).lerp(to.backFillColor, t);
    liveState.backFillIntensity = THREE.MathUtils.lerp(from.backFillIntensity, to.backFillIntensity, t);
    liveState.backFillPosition.lerpVectors(from.backFillPosition, to.backFillPosition, t);

    liveState.fogColor.copy(from.fogColor).lerp(to.fogColor, t);
    liveState.fogDensity = THREE.MathUtils.lerp(from.fogDensity, to.fogDensity, t);
    liveState.envIntensity = THREE.MathUtils.lerp(from.envIntensity, to.envIntensity, t);
    liveState.waterGlintColor.copy(from.waterGlintColor).lerp(to.waterGlintColor, t);
    liveState.lanternEmissiveIntensity = THREE.MathUtils.lerp(
      from.lanternEmissiveIntensity,
      to.lanternEmissiveIntensity,
      t
    );

    if (!transition.envSwapped && t >= 0.35) {
      scene.environment = transition.targetEnv.texture;
      transition.envSwapped = true;
    }

    applyLiveStateToScene();

    if (rawT >= 1) {
      scene.environment = transition.targetEnv.texture;
      transition = null;
    }
    return true;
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
      if (mat.userData?.nightLantern) {
        mat.emissiveIntensity = liveState.lanternEmissiveIntensity;
      }
    }
  }

  function dispose() {
    for (const rt of envCache.values()) {
      rt.dispose();
    }
    envCache.clear();
    skyGeo.dispose();
    skyMat.dispose();
  }

  // Apply initial preset immediately & pre-cache PMREM
  applyPreset(initialId, { duration: 0 });

  return {
    presets: LIGHTING_PRESETS,
    get currentPreset() {
      return currentPreset;
    },
    liveState,
    sunLight,
    hemiLight,
    backFillLight,
    sunDirection,
    skyDome,
    applyPreset,
    update,
    setShadowMapSize,
    registerLanternMaterial,
    dispose,
  };
}
