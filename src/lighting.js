import * as THREE from 'three';

/**
 * Modular Lighting & Atmosphere Preset Registry.
 * Stage 4C ships calibrated `afternoon`, refined anime golden-haze `sunset`,
 * and dedicated moonlit `night` presets with twinkling stars, glowing moon disc,
 * cached per-preset PMREM maps, and 6 budgeted shadowless practical point lights.
 */
export const LIGHTING_PRESETS = {
  afternoon: {
    id: 'afternoon',
    label: 'Afternoon',
    exposure: 1.08,
    nightFactor: 0.0,
    sky: {
      horizon: '#E4E5DC',
      midSky: '#A8C4D8',
      zenith: '#6F9AC2',
      ground: '#6E6655',
      sunColor: '#FFF3D6',
      haloStrength: 0.44,
      haloExponent: 18.0,
      discExponent: 220.0,
      discIntensity: 0.55,
      midStop: 0.34,
      zenithStop: 0.88,
      celestialDir: null, // Align directly with sun light vector
      cloudColor: '#FFFDF7',
      cloudShade: '#AFC4D9',
      cloudOpacity: 0.72,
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
      intensity: 0.95,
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
    mountainTint: '#506964',
    waterShallowColor: '#1E4E4B',
    waterDeepColor: '#103233',
    waterGlintColor: '#FFF3D6',
    envIntensity: 0.72,
    lanternEmissiveIntensity: 0.62,
  },
  sunset: {
    id: 'sunset',
    label: 'Sunset',
    exposure: 1.06,
    nightFactor: 0.0,
    sky: {
      // Anime golden-haze low-elevation gradient (0.0 -> 0.32): peach-amber -> dusty rose-lilac -> slate-lavender
      horizon: '#F2B06B',
      midSky: '#9A7B8E',
      zenith: '#45537A',
      ground: '#5A4346',
      sunColor: '#FFD89A',
      haloStrength: 0.68,
      haloExponent: 6.5,
      discExponent: 110.0,
      discIntensity: 0.52,
      midStop: 0.16,
      zenithStop: 0.34,
      celestialDir: [-0.72, 0.14, -0.68], // Soft warm solar haze glowing left of the Hokage cliff
      cloudColor: '#FFD8A2',
      cloudShade: '#9B5F74',
      cloudOpacity: 0.74,
    },
    sun: {
      color: '#FF9E57',
      intensity: 2.65,
      position: [-118, 28, 52],
      target: [0, 12, -8],
    },
    hemisphere: {
      skyColor: '#757FA8',
      groundColor: '#7D5242',
      intensity: 0.68,
    },
    backFill: {
      color: '#D99472',
      intensity: 0.28,
      position: [86, 36, 72],
    },
    fog: {
      color: '#C99582',
      density: 0.00175,
    },
    mountainTint: '#4F4054',
    waterShallowColor: '#364457',
    waterDeepColor: '#232B42',
    waterGlintColor: '#FFD28E',
    envIntensity: 0.82,
    lanternEmissiveIntensity: 1.55,
  },
  night: {
    id: 'night',
    label: 'Night',
    exposure: 1.15,
    nightFactor: 1.0,
    sky: {
      // Lifted horizon haze (#1A2B4A) blending smoothly into midnight zenith (#091124) for crisp mountain separation
      horizon: '#1A2B4A',
      midSky: '#152440',
      zenith: '#091124',
      ground: '#0B101C',
      sunColor: '#DDEBFF',
      haloStrength: 0.34,
      haloExponent: 20.0,
      discExponent: 660.0,
      discIntensity: 2.2,
      midStop: 0.36,
      zenithStop: 0.78,
      celestialDir: [-0.36, 0.31, -0.88], // Soft glowing moon disc visible high upper-left above cliff spires
      cloudColor: '#6D8BC2',
      cloudShade: '#1D2E4F',
      cloudOpacity: 0.36,
    },
    sun: {
      // Cool silver-blue moonlight sculpting cliff spires, slabs & rooftops cleanly
      color: '#95B9F0',
      intensity: 1.2,
      position: [-84, 88, 62],
      target: [0, 12, -8],
    },
    hemisphere: {
      // Stage 5C: Slight ambient lift (+0.20) so high side-angle Night overviews keep legible trees & banks
      skyColor: '#36507D',
      groundColor: '#232635',
      intensity: 0.62,
    },
    backFill: {
      // Subtle moonlight silver rim (#6E8FC4) sculpting outer-bank silhouettes without washing out Hero Aerial glow
      color: '#6E8FC4',
      intensity: 0.44,
      position: [86, 54, -62],
    },
    fog: {
      color: '#132038',
      density: 0.0019,
    },
    mountainTint: '#17233B',
    waterShallowColor: '#0A1A26',
    waterDeepColor: '#06111B',
    waterGlintColor: '#B8D4FA',
    envIntensity: 0.56,
    lanternEmissiveIntensity: 2.5,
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
  uniform float uDiscIntensity;
  uniform float uMidStop;
  uniform float uZenithStop;
  uniform vec3 uCloudColor;
  uniform vec3 uCloudShade;
  uniform float uCloudOpacity;
  uniform float uTime;

  varying vec3 vWorldDir;

  float cloudHash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float cloudNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = cloudHash(i);
    float b = cloudHash(i + vec2(1.0, 0.0));
    float c = cloudHash(i + vec2(0.0, 1.0));
    float d = cloudHash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float cloudFbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
    for (int i = 0; i < 4; i++) {
      v += a * cloudNoise(p);
      p = rot * p * 2.03 + vec2(13.7, 9.2);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    float elev = dir.y;

    // Smooth atmospheric vertical sky gradient with preset-calibrated elevation stops
    vec3 skyCol;
    if (elev >= 0.0) {
      float midT = smoothstep(0.0, max(0.04, uMidStop), elev);
      float zenT = smoothstep(uMidStop * 0.68, max(uMidStop + 0.08, uZenithStop), elev);
      skyCol = mix(uHorizonColor, uMidSkyColor, midT);
      skyCol = mix(skyCol, uZenithColor, zenT);
    } else {
      float gndT = smoothstep(0.0, -0.25, elev);
      skyCol = mix(uHorizonColor, uGroundColor, gndT);
    }

    // Soft Mie solar/lunar scattering halo + crisp sun/moon disc
    vec3 sunDirN = normalize(uSunDir);
    float sunDot = max(dot(dir, sunDirN), 0.0);
    float broadGlow = pow(sunDot, 2.8) * (uHaloStrength * 0.44);
    float mieHalo = pow(sunDot, uHaloExponent) * uHaloStrength;
    float sunCore = pow(sunDot, uDiscExponent) * uDiscIntensity;
    float horizonFade = smoothstep(-0.08, 0.06, elev);

    skyCol += uSunColor * (broadGlow + mieHalo + sunCore) * horizonFade;

    // Subtle wispy procedural cirrus & soft cumulus clouds (zero external textures)
    if (elev > 0.012 && uCloudOpacity > 0.005) {
      vec2 drift = vec2(uTime * 0.0042, uTime * 0.0014);
      vec2 skyPlane = dir.xz / (elev + 0.20);

      // Soft billowing cumulus puffs + delicate stretched high-altitude cirrus streaks
      float cumulusBase = cloudFbm(skyPlane * 0.54 + drift + vec2(2.4, -1.7));
      float cumulusMask = smoothstep(0.40, 0.70, cumulusBase);

      vec2 cirrusUV = vec2(skyPlane.x * 0.28, skyPlane.y * 1.05) + drift * 1.35 + vec2(-4.1, 3.3);
      float cirrusBase = cloudFbm(cirrusUV);
      float cirrusMask = smoothstep(0.44, 0.72, cirrusBase) * 0.72;

      float cloudDensity = clamp(cumulusMask * 0.86 + cirrusMask * 0.60, 0.0, 1.0);
      float elevFade = smoothstep(0.015, 0.11, elev) * (1.0 - smoothstep(0.84, 0.99, elev) * 0.28);

      // Directional sun-lit rim & warm underside glow (cream-white Afternoon, peach-gold Sunset, silver-blue Night)
      float sunOffsetSample = cloudFbm(skyPlane * 0.54 + drift + vec2(2.4, -1.7) + sunDirN.xz * 0.18);
      float litFactor = clamp(0.48 + (cumulusBase - sunOffsetSample) * 2.15 + pow(sunDot, 1.9) * 0.55, 0.0, 1.0);
      vec3 cloudCol = mix(uCloudShade, uCloudColor, smoothstep(0.16, 0.86, litFactor));
      cloudCol += uSunColor * pow(sunDot, 3.4) * 0.28;

      skyCol = mix(skyCol, cloudCol, cloudDensity * elevFade * uCloudOpacity);
    }

    gl_FragColor = vec4(skyCol, 1.0);
  }
`;

const STAR_VERTEX_SHADER = /* glsl */ `
  attribute float aSize;
  attribute float aPhase;
  attribute vec3 aColor;
  uniform float uTime;
  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    vColor = aColor;
    float twinkle = 0.76 + 0.24 * sin(uTime * 1.9 + aPhase);
    vAlpha = twinkle;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = clamp(aSize * (440.0 / max(1.0, -mvPos.z)), 1.6, 5.2);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const STAR_FRAGMENT_SHADER = /* glsl */ `
  uniform float uOpacity;
  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    vec2 uv = gl_PointCoord - 0.5;
    float r = length(uv) * 2.0;
    if (r > 1.0) discard;
    float soft = pow(max(0.0, 1.0 - r), 1.65);
    gl_FragColor = vec4(vColor * 1.25, soft * vAlpha * uOpacity);
  }
`;

function createSkyShaderMaterial(skyCfg, celestialDir, cloudScale = 1.0) {
  return new THREE.ShaderMaterial({
    vertexShader: SKY_VERTEX_SHADER,
    fragmentShader: SKY_FRAGMENT_SHADER,
    uniforms: {
      uHorizonColor: { value: new THREE.Color(skyCfg.horizon) },
      uMidSkyColor: { value: new THREE.Color(skyCfg.midSky) },
      uZenithColor: { value: new THREE.Color(skyCfg.zenith) },
      uGroundColor: { value: new THREE.Color(skyCfg.ground) },
      uSunDir: { value: celestialDir.clone().normalize() },
      uSunColor: { value: new THREE.Color(skyCfg.sunColor) },
      uHaloStrength: { value: skyCfg.haloStrength },
      uHaloExponent: { value: skyCfg.haloExponent },
      uDiscExponent: { value: skyCfg.discExponent },
      uDiscIntensity: { value: skyCfg.discIntensity },
      uMidStop: { value: skyCfg.midStop },
      uZenithStop: { value: skyCfg.zenithStop },
      uCloudColor: { value: new THREE.Color(skyCfg.cloudColor ?? '#FAF7F0') },
      uCloudShade: { value: new THREE.Color(skyCfg.cloudShade ?? '#B6C9DA') },
      uCloudOpacity: { value: (skyCfg.cloudOpacity ?? 0.4) * cloudScale },
      uTime: { value: 0.0 },
    },
    side: THREE.BackSide,
    fog: false,
    depthWrite: false,
  });
}

/**
 * Creates a procedural seeded twinkling starfield dome (1 draw call, hidden in Afternoon & Sunset).
 */
function createStarfield() {
  const starCount = 420;
  const positions = new Float32Array(starCount * 3);
  const sizes = new Float32Array(starCount);
  const phases = new Float32Array(starCount);
  const colors = new Float32Array(starCount * 3);

  let seed = 420420;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const palette = [
    new THREE.Color('#DCE9FF'),
    new THREE.Color('#FFFFFF'),
    new THREE.Color('#FFF2D6'),
    new THREE.Color('#B7D0FF'),
  ];

  const radius = 740;
  for (let i = 0; i < starCount; i++) {
    const theta = rand() * Math.PI * 2;
    const elev = 0.08 + Math.pow(rand(), 0.72) * 0.9; // Upper hemisphere above horizon mist
    const cosPhi = Math.sqrt(Math.max(0, 1 - elev * elev));
    positions[i * 3] = Math.cos(theta) * cosPhi * radius;
    positions[i * 3 + 1] = elev * radius;
    positions[i * 3 + 2] = Math.sin(theta) * cosPhi * radius;

    sizes[i] = 2.4 + Math.pow(rand(), 2.2) * 4.8;
    phases[i] = rand() * Math.PI * 2;

    const c = palette[Math.floor(rand() * palette.length)];
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
  geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.ShaderMaterial({
    vertexShader: STAR_VERTEX_SHADER,
    fragmentShader: STAR_FRAGMENT_SHADER,
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    fog: false,
    blending: THREE.AdditiveBlending,
  });

  const points = new THREE.Points(geo, mat);
  points.name = 'NightStarfield';
  points.visible = false;
  points.frustumCulled = false;
  return { points, geo, mat };
}

/**
 * Creates 6 budgeted shadowless practical point lights active ONLY in Night mode
 * (intensity = 0 and visible = false in Afternoon & Sunset for zero daytime overhead).
 */
function createNightPracticalLights(scene) {
  const specs = [
    { name: 'NightLightHokageEntrance', color: '#FFB45C', maxIntensity: 52, distance: 30, pos: [0, 8.2, -10.2] },
    { name: 'NightLightAvenueNorth', color: '#FFA245', maxIntensity: 46, distance: 26, pos: [0, 6.2, 8.5] },
    { name: 'NightLightAvenueSouth', color: '#FFA245', maxIntensity: 46, distance: 26, pos: [0, 6.0, 31.5] },
    { name: 'NightLightBridgeWater', color: '#FFB256', maxIntensity: 60, distance: 34, pos: [0, 6.2, 53.0] },
    { name: 'NightLightIchiraku', color: '#FFAA4C', maxIntensity: 36, distance: 20, pos: [7.4, 5.2, 19.2] },
    { name: 'NightLightCanalBoats', color: '#FFA552', maxIntensity: 28, distance: 20, pos: [-11.5, 3.2, 57.5] },
  ];

  return specs.map((s) => {
    const light = new THREE.PointLight(s.color, 0, s.distance, 2);
    light.name = s.name;
    light.castShadow = false;
    light.position.set(...s.pos);
    light.visible = false;
    scene.add(light);
    return { light, maxIntensity: s.maxIntensity };
  });
}

function resolveCelestialDirection(cfg) {
  if (cfg.sky.celestialDir) {
    return new THREE.Vector3(...cfg.sky.celestialDir).normalize();
  }
  return new THREE.Vector3(...cfg.sun.position)
    .sub(new THREE.Vector3(...cfg.sun.target))
    .normalize();
}

/**
 * Bakes a lightweight procedural sky/ground PMREM environment map (zero external HDR download,
 * mobile-safe). Results are cached per preset in createLightingSystem() for instant swaps.
 */
function bakeProceduralEnvironment(renderer, cfg) {
  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  pmremGenerator.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  const envGeo = new THREE.SphereGeometry(20, 24, 16);
  const envMat = createSkyShaderMaterial(cfg.sky, resolveCelestialDirection(cfg), 0.55);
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
    nightFactor: cfg.nightFactor ?? 0.0,
    skyHorizon: new THREE.Color(cfg.sky.horizon),
    skyMid: new THREE.Color(cfg.sky.midSky),
    skyZenith: new THREE.Color(cfg.sky.zenith),
    skyGround: new THREE.Color(cfg.sky.ground),
    skySunColor: new THREE.Color(cfg.sky.sunColor),
    celestialDir: resolveCelestialDirection(cfg),
    haloStrength: cfg.sky.haloStrength,
    haloExponent: cfg.sky.haloExponent,
    discExponent: cfg.sky.discExponent,
    discIntensity: cfg.sky.discIntensity ?? 0.55,
    midStop: cfg.sky.midStop ?? 0.34,
    zenithStop: cfg.sky.zenithStop ?? 0.88,
    cloudColor: new THREE.Color(cfg.sky.cloudColor ?? '#FAF7F0'),
    cloudShade: new THREE.Color(cfg.sky.cloudShade ?? '#B6C9DA'),
    cloudOpacity: cfg.sky.cloudOpacity ?? 0.4,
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
    mountainTint: new THREE.Color(cfg.mountainTint ?? '#506964'),
    waterShallowColor: new THREE.Color(cfg.waterShallowColor ?? '#1E4E4B'),
    waterDeepColor: new THREE.Color(cfg.waterDeepColor ?? '#103233'),
    waterGlintColor: new THREE.Color(cfg.waterGlintColor ?? cfg.sky.sunColor),
    envIntensity: cfg.envIntensity,
    lanternEmissiveIntensity: cfg.lanternEmissiveIntensity,
  };
}

function cloneState(s) {
  return {
    exposure: s.exposure,
    nightFactor: s.nightFactor,
    skyHorizon: s.skyHorizon.clone(),
    skyMid: s.skyMid.clone(),
    skyZenith: s.skyZenith.clone(),
    skyGround: s.skyGround.clone(),
    skySunColor: s.skySunColor.clone(),
    celestialDir: s.celestialDir.clone(),
    haloStrength: s.haloStrength,
    haloExponent: s.haloExponent,
    discExponent: s.discExponent,
    discIntensity: s.discIntensity,
    midStop: s.midStop,
    zenithStop: s.zenithStop,
    cloudColor: s.cloudColor.clone(),
    cloudShade: s.cloudShade.clone(),
    cloudOpacity: s.cloudOpacity,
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
    mountainTint: s.mountainTint.clone(),
    waterShallowColor: s.waterShallowColor.clone(),
    waterDeepColor: s.waterDeepColor.clone(),
    waterGlintColor: s.waterGlintColor.clone(),
    envIntensity: s.envIntensity,
    lanternEmissiveIntensity: s.lanternEmissiveIntensity,
  };
}

/**
 * Extension hook for registering custom lighting presets.
 */
export function registerLightingPreset(id, config) {
  LIGHTING_PRESETS[id] = { id, ...config };
}

/**
 * Creates and attaches the Stage 4C modular lighting rig (`afternoon`, `sunset`, `night`),
 * procedural sky shader dome, twinkling starfield, cached per-preset PMREM sky reflections,
 * 6 budgeted night-only shadowless point lights, emissive/halo registry, and ~0.6s cross-fades.
 *
 * @param {THREE.Scene} scene
 * @param {THREE.WebGLRenderer} renderer
 * @param {{ initialPreset?: string }} [options]
 */
export function createLightingSystem(scene, renderer, options = {}) {
  const initialId = options.initialPreset ?? 'afternoon';
  const emissiveEntries = [];
  const haloEntries = [];

  const sunDirection = new THREE.Vector3();

  // 1. Procedural sky dome + Night twinkling starfield
  const initialCfg = LIGHTING_PRESETS[initialId] ?? LIGHTING_PRESETS.afternoon;
  const initialCelestialDir = resolveCelestialDirection(initialCfg);
  sunDirection
    .set(...initialCfg.sun.position)
    .sub(new THREE.Vector3(...initialCfg.sun.target))
    .normalize();

  const skyGeo = new THREE.SphereGeometry(780, 32, 20);
  const skyMat = createSkyShaderMaterial(initialCfg.sky, initialCelestialDir);
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.name = 'ProceduralSkyDome';
  scene.add(skyDome);

  const starfield = createStarfield();
  scene.add(starfield.points);

  // 2. Key DirectionalLight (Sun / Moonlight) with widened shadow frustum & soft PCF edges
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
  sunLight.shadow.radius = 3.8;
  scene.add(sunLight);
  scene.add(sunLight.target);

  // 3. Hemisphere fill + subtle secondary bounce/rim fill (no shadows)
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

  // 4. 6 budgeted shadowless practical point lights (strictly Night mode only)
  const nightPointLights = createNightPracticalLights(scene);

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
    const rt = bakeProceduralEnvironment(renderer, cfg);
    envCache.set(presetId, rt);
    return rt;
  }

  function applyEmissiveAndNightEffects(presetBlend) {
    const nf = liveState.nightFactor;

    // Update twinkling starfield visibility & opacity (0 draws in Afternoon/Sunset)
    starfield.mat.uniforms.uOpacity.value = nf * 0.92;
    starfield.points.visible = nf > 0.015;

    // Update 6 budgeted practical point lights (strictly off outside Night)
    for (const pl of nightPointLights) {
      const intensity = pl.maxIntensity * nf;
      pl.light.intensity = intensity;
      pl.light.visible = nf > 0.005;
    }

    // Update registered emissive materials (lanterns, ~70% lit village windows, tower, Ichiraku, cliff pavilions)
    for (const entry of emissiveEntries) {
      const { mat, levels } = entry;
      if (!mat) continue;
      if (presetBlend) {
        const fromVal = levels[presetBlend.fromId] ?? 0;
        const toVal = levels[presetBlend.toId] ?? 0;
        mat.emissiveIntensity = THREE.MathUtils.lerp(fromVal, toVal, presetBlend.t);
      } else {
        mat.emissiveIntensity = levels[currentPreset] ?? 0;
      }
    }

    // Update additive lantern glow halo groups (hidden during daytime, soft glow in sunset/night)
    for (const halo of haloEntries) {
      const targetOpacity = halo.sunsetOpacity
        ? THREE.MathUtils.lerp(
            presetBlend
              ? THREE.MathUtils.lerp(
                  presetBlend.fromId === 'sunset' ? halo.sunsetOpacity : presetBlend.fromId === 'night' ? halo.nightOpacity : 0,
                  presetBlend.toId === 'sunset' ? halo.sunsetOpacity : presetBlend.toId === 'night' ? halo.nightOpacity : 0,
                  presetBlend.t
                )
              : currentPreset === 'sunset'
                ? halo.sunsetOpacity
                : currentPreset === 'night'
                  ? halo.nightOpacity
                  : 0,
            halo.nightOpacity,
            0
          )
        : halo.nightOpacity * nf;

      halo.material.opacity = targetOpacity;
      halo.group.visible = targetOpacity > 0.015;
    }
  }

  function applyLiveStateToScene(presetBlend = null) {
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
    skyMat.uniforms.uSunDir.value.copy(liveState.celestialDir).normalize();
    skyMat.uniforms.uSunColor.value.copy(liveState.skySunColor);
    skyMat.uniforms.uHaloStrength.value = liveState.haloStrength;
    skyMat.uniforms.uHaloExponent.value = liveState.haloExponent;
    skyMat.uniforms.uDiscExponent.value = liveState.discExponent;
    skyMat.uniforms.uDiscIntensity.value = liveState.discIntensity;
    skyMat.uniforms.uMidStop.value = liveState.midStop;
    skyMat.uniforms.uZenithStop.value = liveState.zenithStop;
    skyMat.uniforms.uCloudColor.value.copy(liveState.cloudColor);
    skyMat.uniforms.uCloudShade.value.copy(liveState.cloudShade);
    skyMat.uniforms.uCloudOpacity.value = liveState.cloudOpacity;

    sceneBgColor.copy(liveState.fogColor);
    sceneFog.color.copy(liveState.fogColor);
    sceneFog.density = liveState.fogDensity;

    scene.environmentIntensity = liveState.envIntensity;

    applyEmissiveAndNightEffects(presetBlend);
  }

  /**
   * Switches to `presetId`, either immediately (`duration <= 0`) or via a smooth
   * cubic ease-in-out cross-fade (default 600ms). Cached PMREM environment swaps cleanly.
   */
  function applyPreset(presetId, opts = {}) {
    const cfg = LIGHTING_PRESETS[presetId];
    if (!cfg) return;

    const prevId = currentPreset;
    const duration = opts.duration ?? 0;
    currentPreset = presetId;

    const targetEnv = getOrBakeEnvironment(presetId);

    if (duration <= 0) {
      transition = null;
      const targetState = createStateFromConfig(cfg);
      Object.assign(liveState, targetState);
      scene.environment = targetEnv.texture;
      applyLiveStateToScene(null);
      return;
    }

    transition = {
      startTime: performance.now(),
      duration,
      fromId: prevId,
      toId: presetId,
      from: cloneState(liveState),
      to: createStateFromConfig(cfg),
      targetEnv,
      envSwapped: false,
    };
  }

  /**
   * Advances any active lighting cross-fade, cloud drift, and starfield twinkle animation.
   * Returns true while a preset transition is active so dependent modules sync uniforms.
   */
  function update(now, elapsed = 0) {
    skyMat.uniforms.uTime.value = elapsed;
    if (starfield.points.visible) {
      starfield.mat.uniforms.uTime.value = elapsed;
    }

    if (!transition) return false;

    const rawT = THREE.MathUtils.clamp((now - transition.startTime) / transition.duration, 0, 1);
    const t = easeInOutCubic(rawT);
    const { from, to } = transition;

    liveState.exposure = THREE.MathUtils.lerp(from.exposure, to.exposure, t);
    liveState.nightFactor = THREE.MathUtils.lerp(from.nightFactor, to.nightFactor, t);
    liveState.skyHorizon.copy(from.skyHorizon).lerp(to.skyHorizon, t);
    liveState.skyMid.copy(from.skyMid).lerp(to.skyMid, t);
    liveState.skyZenith.copy(from.skyZenith).lerp(to.skyZenith, t);
    liveState.skyGround.copy(from.skyGround).lerp(to.skyGround, t);
    liveState.skySunColor.copy(from.skySunColor).lerp(to.skySunColor, t);
    liveState.celestialDir.lerpVectors(from.celestialDir, to.celestialDir, t).normalize();
    liveState.haloStrength = THREE.MathUtils.lerp(from.haloStrength, to.haloStrength, t);
    liveState.haloExponent = THREE.MathUtils.lerp(from.haloExponent, to.haloExponent, t);
    liveState.discExponent = THREE.MathUtils.lerp(from.discExponent, to.discExponent, t);
    liveState.discIntensity = THREE.MathUtils.lerp(from.discIntensity, to.discIntensity, t);
    liveState.midStop = THREE.MathUtils.lerp(from.midStop, to.midStop, t);
    liveState.zenithStop = THREE.MathUtils.lerp(from.zenithStop, to.zenithStop, t);
    liveState.cloudColor.copy(from.cloudColor).lerp(to.cloudColor, t);
    liveState.cloudShade.copy(from.cloudShade).lerp(to.cloudShade, t);
    liveState.cloudOpacity = THREE.MathUtils.lerp(from.cloudOpacity, to.cloudOpacity, t);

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
    liveState.mountainTint.copy(from.mountainTint).lerp(to.mountainTint, t);
    liveState.waterShallowColor.copy(from.waterShallowColor).lerp(to.waterShallowColor, t);
    liveState.waterDeepColor.copy(from.waterDeepColor).lerp(to.waterDeepColor, t);
    liveState.waterGlintColor.copy(from.waterGlintColor).lerp(to.waterGlintColor, t);
    liveState.envIntensity = THREE.MathUtils.lerp(from.envIntensity, to.envIntensity, t);
    liveState.lanternEmissiveIntensity = THREE.MathUtils.lerp(
      from.lanternEmissiveIntensity,
      to.lanternEmissiveIntensity,
      t
    );

    if (!transition.envSwapped && t >= 0.35) {
      scene.environment = transition.targetEnv.texture;
      transition.envSwapped = true;
    }

    applyLiveStateToScene({ fromId: transition.fromId, toId: transition.toId, t });

    if (rawT >= 1) {
      scene.environment = transition.targetEnv.texture;
      transition = null;
      applyLiveStateToScene(null);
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

  /**
   * Registers an emissive material whose emissiveIntensity scales per preset
   * (`afternoon`, `sunset`, `night`) cleanly during cross-fades.
   */
  function registerEmissiveMaterial(mat, levels) {
    if (!mat) return;
    const existing = emissiveEntries.find((e) => e.mat === mat);
    if (existing) {
      existing.levels = { ...existing.levels, ...levels };
    } else {
      emissiveEntries.push({ mat, levels });
    }
    mat.emissiveIntensity = levels[currentPreset] ?? 0;
  }

  /**
   * Backwards-compatible lantern helper for Stage 4A/4B callers.
   */
  function registerLanternMaterial(mat, nightLevel = 2.5) {
    if (!mat) return;
    registerEmissiveMaterial(mat, {
      afternoon: LIGHTING_PRESETS.afternoon.lanternEmissiveIntensity,
      sunset: LIGHTING_PRESETS.sunset.lanternEmissiveIntensity,
      night: nightLevel,
    });
  }

  /**
   * Registers a group of additive glow halo sprites that appear smoothly in Night (and faintly in Sunset).
   */
  function registerHaloGroup(group, material, opts = {}) {
    if (!group || !material) return;
    const entry = {
      group,
      material,
      nightOpacity: opts.nightOpacity ?? 0.68,
      sunsetOpacity: opts.sunsetOpacity ?? 0.16,
    };
    haloEntries.push(entry);
    applyEmissiveAndNightEffects(null);
  }

  function dispose() {
    for (const rt of envCache.values()) {
      rt.dispose();
    }
    envCache.clear();
    skyGeo.dispose();
    skyMat.dispose();
    starfield.geo.dispose();
    starfield.mat.dispose();
    for (const pl of nightPointLights) {
      scene.remove(pl.light);
    }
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
    nightPointLights,
    sunDirection,
    skyDome,
    starfield: starfield.points,
    applyPreset,
    update,
    setShadowMapSize,
    registerEmissiveMaterial,
    registerLanternMaterial,
    registerHaloGroup,
    dispose,
  };
}
