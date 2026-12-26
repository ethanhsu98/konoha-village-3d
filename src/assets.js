import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  configureProceduralTextures,
  disposeProceduralTextures,
  getProceduralTextureSet,
} from './proceduralTextures.js';

const gltfLoader = new GLTFLoader();

/**
 * Stage 4 PBR texture slot manifest.
 * Stage 4A binds seamless procedural PBR maps (map, normalMap, roughnessMap) automatically
 * with ZERO network requests. Dropping Poly Haven 1K JPGs under `./assets/textures/<slotName>/`
 * (`diff.jpg`, `nor_gl.jpg`, `arm.jpg`) overrides procedural maps via hydratePBRMaterial().
 */
export const PBR_SLOTS = Object.freeze({
  rock_06: {
    basePath: './assets/textures/rock_06/',
    files: { diff: 'diff.jpg', nor_gl: 'nor_gl.jpg', arm: 'arm.jpg' },
    defaultRepeat: [8, 4],
    normalScale: 0.72,
    aoMapIntensity: 0.85,
  },
  roof_tiles: {
    basePath: './assets/textures/roof_tiles/',
    files: { diff: 'diff.jpg', nor_gl: 'nor_gl.jpg', arm: 'arm.jpg' },
    defaultRepeat: [2, 2],
    normalScale: 0.8,
    aoMapIntensity: 0.75,
  },
  factory_wall: {
    basePath: './assets/textures/factory_wall/',
    files: { diff: 'diff.jpg', nor_gl: 'nor_gl.jpg', arm: 'arm.jpg' },
    defaultRepeat: [2, 2],
    normalScale: 0.75,
    aoMapIntensity: 0.7,
  },
  dark_planks: {
    basePath: './assets/textures/dark_planks/',
    files: { diff: 'diff.jpg', nor_gl: 'nor_gl.jpg', arm: 'arm.jpg' },
    defaultRepeat: [2, 2],
    normalScale: 0.65,
    aoMapIntensity: 0.75,
  },
  white_stucco: {
    basePath: './assets/textures/white_stucco/',
    files: { diff: 'diff.jpg', nor_gl: 'nor_gl.jpg', arm: 'arm.jpg' },
    defaultRepeat: [2, 2],
    normalScale: 0.45,
    aoMapIntensity: 0.65,
  },
  cobblestone_01: {
    basePath: './assets/textures/cobblestone_01/',
    files: { diff: 'diff.jpg', nor_gl: 'nor_gl.jpg', arm: 'arm.jpg' },
    defaultRepeat: [1, 1],
    normalScale: 0.85,
    aoMapIntensity: 0.8,
  },
  ground_soil: {
    basePath: './assets/textures/ground_soil/',
    files: { diff: 'diff.jpg', nor_gl: 'nor_gl.jpg', arm: 'arm.jpg' },
    defaultRepeat: [14, 10],
    normalScale: 0.6,
    aoMapIntensity: 0.7,
  },
});

const pbrMaterialRegistry = [];
let activeProceduralRes = 512;
let activeMaxAniso = 4;

function bindProceduralSetToMaterial(material, resolution, maxAniso) {
  const info = material?.userData?.pbrSlot;
  if (!info || info.hydrated || !PBR_SLOTS[info.slotName]) return;

  // Dispose any previously cloned texture wrappers owned solely by this material
  if (info.ownedProceduralClones && info.ownedProceduralClones.length > 0) {
    for (const tex of info.ownedProceduralClones) tex.dispose();
    info.ownedProceduralClones.length = 0;
  }

  const baseSet = getProceduralTextureSet(info.slotName, resolution, maxAniso);
  const [repX, repY] = info.repeat;
  const needsCustomRepeat = repX !== 1 || repY !== 1;
  const owned = [];

  const wrapTex = (src) => {
    if (!needsCustomRepeat) return src;
    const clone = src.clone();
    clone.repeat.set(repX, repY);
    clone.needsUpdate = true;
    owned.push(clone);
    return clone;
  };

  if (!info.hasCustomAlbedoMap) {
    material.map = wrapTex(baseSet.map);
  }
  if (!info.hasCustomNormalMap) {
    material.normalMap = wrapTex(baseSet.normalMap);
    const ns = info.normalScale ?? 0.65;
    material.normalScale.set(ns, ns);
  }
  if (!info.hasCustomRoughnessMap) {
    material.roughnessMap = wrapTex(baseSet.roughnessMap);
  }

  info.ownedProceduralClones = owned;
  info.proceduralResolution = resolution;
  material.needsUpdate = true;
}

/**
 * Sets global procedural PBR texture resolution (256 on Low quality, 512 on Medium/High),
 * updates all registered non-hydrated PBR materials, and disposes unused texture resolutions.
 *
 * @param {number} resolution
 * @param {number} [maxAnisotropy]
 */
export function setProceduralTextureResolution(resolution, maxAnisotropy = activeMaxAniso) {
  const res = resolution <= 256 ? 256 : 512;
  const aniso = Math.min(4, Math.max(1, maxAnisotropy || 4));
  const changed = res !== activeProceduralRes || aniso !== activeMaxAniso;
  activeProceduralRes = res;
  activeMaxAniso = aniso;
  configureProceduralTextures(res, aniso);

  if (!changed) return;

  for (const mat of pbrMaterialRegistry) {
    bindProceduralSetToMaterial(mat, res, aniso);
  }
  disposeProceduralTextures(res);
}

/**
 * Optionally loads a texture from a URL without throwing or spamming console errors
 * if the external file has not been added yet.
 *
 * @param {string | null | undefined} url
 * @param {Object} [options]
 * @param {string} [options.colorSpace]
 * @param {number} [options.wrapS]
 * @param {number} [options.wrapT]
 * @param {number} [options.repeatX]
 * @param {number} [options.repeatY]
 * @returns {Promise<THREE.Texture | null>}
 */
export async function loadTextureOptional(url, options = {}) {
  if (!url) return null;

  try {
    const response = await fetch(url);
    if (!response.ok) return null;

    const blob = await response.blob();
    const bitmap = await createImageBitmap(blob);

    const texture = new THREE.Texture(bitmap);
    texture.colorSpace = options.colorSpace ?? THREE.SRGBColorSpace;
    texture.wrapS = options.wrapS ?? THREE.RepeatWrapping;
    texture.wrapT = options.wrapT ?? THREE.RepeatWrapping;

    if (options.repeatX !== undefined || options.repeatY !== undefined) {
      texture.repeat.set(options.repeatX ?? 1, options.repeatY ?? 1);
    }

    texture.needsUpdate = true;
    return texture;
  } catch {
    return null;
  }
}

/**
 * Optionally loads a GLB/GLTF model without throwing or logging console errors
 * if the file does not exist yet. Designed for Stage 2B+ Hokage Rock & prop swaps.
 *
 * @param {string | null | undefined} url
 * @returns {Promise<import('three/addons/loaders/GLTFLoader.js').GLTF | null>}
 */
export async function loadGLBOptional(url) {
  if (!url) return null;

  try {
    const response = await fetch(url);
    if (!response.ok) return null;

    const buffer = await response.arrayBuffer();
    const basePath = url.includes('/') ? url.slice(0, url.lastIndexOf('/') + 1) : '';
    const gltf = await gltfLoader.parseAsync(buffer, basePath);
    return gltf;
  } catch {
    return null;
  }
}

/**
 * Creates a MeshStandardMaterial backed by Stage 4A procedural PBR maps (`map`, `normalMap`,
 * `roughnessMap`) with ZERO network fetches, while remaining ready for Poly Haven 1K JPG
 * drop-in hydration (`diff.jpg`, `nor_gl.jpg`, `arm.jpg`) in `./assets/textures/<slotName>/`.
 *
 * @param {keyof typeof PBR_SLOTS | string} slotName
 * @param {THREE.MeshStandardMaterialParameters & { repeat?: [number, number], normalScale?: number, aoMapIntensity?: number }} [fallbackParams]
 * @returns {THREE.MeshStandardMaterial}
 */
export function createPBRMaterial(slotName, fallbackParams = {}) {
  const { repeat, normalScale, ...matParams } = fallbackParams;
  const slotSpec = PBR_SLOTS[slotName] ?? null;

  const material = new THREE.MeshStandardMaterial({
    roughness: 0.85,
    metalness: 0.0,
    ...matParams,
  });

  if (matParams.aoMapIntensity !== undefined) {
    material.aoMapIntensity = matParams.aoMapIntensity;
  } else if (slotSpec) {
    material.aoMapIntensity = slotSpec.aoMapIntensity;
  }

  material.userData.pbrSlot = {
    slotName,
    basePath: slotSpec ? slotSpec.basePath : `./assets/textures/${slotName}/`,
    files: slotSpec ? slotSpec.files : { diff: 'diff.jpg', nor_gl: 'nor_gl.jpg', arm: 'arm.jpg' },
    repeat: repeat ?? (slotSpec ? slotSpec.defaultRepeat : [1, 1]),
    normalScale: normalScale ?? (slotSpec ? slotSpec.normalScale : 0.65),
    aoMapIntensity: material.aoMapIntensity,
    hasCustomAlbedoMap: Boolean(matParams.map),
    hasCustomNormalMap: Boolean(matParams.normalMap),
    hasCustomRoughnessMap: Boolean(matParams.roughnessMap),
    ownedProceduralClones: [],
    proceduralResolution: 0,
    hydrated: false,
  };

  if (slotSpec) {
    bindProceduralSetToMaterial(material, activeProceduralRes, activeMaxAniso);
  }

  pbrMaterialRegistry.push(material);
  return material;
}

/**
 * Optional Stage 4 external texture hydrator: overrides procedural maps from
 * `./assets/textures/<slotName>/` (`diff.jpg`, `nor_gl.jpg`, `arm.jpg`) if present,
 * cleanly disposing replaced procedural wrapper textures without 404 noise.
 *
 * @param {THREE.MeshStandardMaterial} material
 * @param {{ aoChannel?: number }} [options]
 * @returns {Promise<boolean>}
 */
export async function hydratePBRMaterial(material, options = {}) {
  const info = material?.userData?.pbrSlot;
  if (!info || info.hydrated) return false;

  const [repX, repY] = info.repeat;
  const [diffTex, norTex, armTex] = await Promise.all([
    loadTextureOptional(info.basePath + info.files.diff, {
      colorSpace: THREE.SRGBColorSpace,
      repeatX: repX,
      repeatY: repY,
    }),
    loadTextureOptional(info.basePath + info.files.nor_gl, {
      colorSpace: THREE.NoColorSpace,
      repeatX: repX,
      repeatY: repY,
    }),
    loadTextureOptional(info.basePath + info.files.arm, {
      colorSpace: THREE.NoColorSpace,
      repeatX: repX,
      repeatY: repY,
    }),
  ]);

  let applied = false;
  if (diffTex || norTex || armTex) {
    if (info.ownedProceduralClones?.length) {
      for (const tex of info.ownedProceduralClones) tex.dispose();
      info.ownedProceduralClones.length = 0;
    }
  }
  if (diffTex) {
    material.map = diffTex;
    applied = true;
  }
  if (norTex) {
    material.normalMap = norTex;
    applied = true;
  }
  if (armTex) {
    armTex.channel = options.aoChannel ?? 1;
    material.aoMap = armTex;
    material.aoMapIntensity = info.aoMapIntensity;
    material.roughnessMap = armTex;
    material.metalnessMap = armTex;
    applied = true;
  }

  if (applied) {
    info.hydrated = true;
    material.needsUpdate = true;
  }
  return applied;
}

/**
 * Returns all materials created through createPBRMaterial() for batch Stage 4 hydration.
 */
export function getRegisteredPBRMaterials() {
  return pbrMaterialRegistry;
}

// ---------------------------------------------------------------------------
// Shared geometry normalization & material-bucket merging helpers
// ---------------------------------------------------------------------------

/**
 * Ensures a BufferGeometry has `uv` and `uv1` attributes so future Stage 4 `aoMap`
 * textures work cleanly across both merged and standalone meshes.
 *
 * @param {THREE.BufferGeometry} geometry
 * @returns {THREE.BufferGeometry}
 */
export function ensureUV1(geometry) {
  const posCount = geometry.attributes.position.count;
  if (!geometry.attributes.uv) {
    geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(posCount * 2), 2));
  }
  if (!geometry.attributes.uv1) {
    geometry.setAttribute('uv1', geometry.attributes.uv.clone());
  }
  return geometry;
}

/**
 * Normalizes a geometry into a non-indexed clone with uniform `position`, `normal`,
 * `uv`, and `uv1` attributes, optionally baked by a 4x4 transform matrix.
 *
 * @param {THREE.BufferGeometry} sourceGeo
 * @param {THREE.Matrix4 | null} [matrix]
 * @returns {THREE.BufferGeometry}
 */
export function prepareGeometryForMerge(sourceGeo, matrix = null) {
  const g = sourceGeo.index ? sourceGeo.toNonIndexed() : sourceGeo.clone();
  if (matrix) {
    g.applyMatrix4(matrix);
  }
  if (!g.attributes.normal) {
    g.computeVertexNormals();
  }
  ensureUV1(g);

  // Strip non-uniform extra attributes (e.g., vertex colors or tangents) so mergeGeometries never fails
  for (const attrName of Object.keys(g.attributes)) {
    if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv' && attrName !== 'uv1') {
      g.deleteAttribute(attrName);
    }
  }
  return g;
}

/**
 * Collects geometries grouped by material and emits one merged Mesh per material bucket,
 * drastically reducing WebGL draw calls.
 */
export class GeometryBatcher {
  constructor() {
    /** @type {Map<THREE.Material, { geometries: THREE.BufferGeometry[], castShadow: boolean, receiveShadow: boolean, name: string }>} */
    this.buckets = new Map();
    this._tempMatrix = new THREE.Matrix4();
    this._tempQuat = new THREE.Quaternion();
    this._tempPos = new THREE.Vector3();
    this._tempScale = new THREE.Vector3();
  }

  /**
   * Adds a geometry transformed by position, euler rotation, and scale into a material bucket.
   *
   * @param {THREE.BufferGeometry} geometry
   * @param {THREE.Material} material
   * @param {Object} [opts]
   */
  add(geometry, material, opts = {}) {
    const {
      x = 0,
      y = 0,
      z = 0,
      rx = 0,
      ry = 0,
      rz = 0,
      sx = 1,
      sy = 1,
      sz = 1,
      matrix = null,
      castShadow = true,
      receiveShadow = true,
      name = 'MergedBatch',
    } = opts;

    let bakeMatrix = matrix;
    if (!bakeMatrix && (x || y || z || rx || ry || rz || sx !== 1 || sy !== 1 || sz !== 1)) {
      this._tempPos.set(x, y, z);
      this._tempQuat.setFromEuler(new THREE.Euler(rx, ry, rz));
      this._tempScale.set(sx, sy, sz);
      this._tempMatrix.compose(this._tempPos, this._tempQuat, this._tempScale);
      bakeMatrix = this._tempMatrix;
    }

    const prepared = prepareGeometryForMerge(geometry, bakeMatrix);
    let bucket = this.buckets.get(material);
    if (!bucket) {
      bucket = { geometries: [], castShadow, receiveShadow, name };
      this.buckets.set(material, bucket);
    } else {
      bucket.castShadow = bucket.castShadow || castShadow;
      bucket.receiveShadow = bucket.receiveShadow || receiveShadow;
    }
    bucket.geometries.push(prepared);
  }

  /**
   * Walks an existing Object3D hierarchy, bakes world/relative transforms of every Mesh,
   * and adds them into material buckets. Disposes temporary leaf geometries afterward.
   *
   * @param {THREE.Object3D} root
   * @param {{ disposeSources?: boolean, namePrefix?: string }} [opts]
   */
  addObjectTree(root, opts = {}) {
    const { disposeSources = true, namePrefix = 'Merged' } = opts;
    root.updateMatrixWorld(true);
    const seenGeos = new Set();

    root.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry || !obj.material) return;
      const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      this.add(obj.geometry, mat, {
        matrix: obj.matrixWorld,
        castShadow: obj.castShadow,
        receiveShadow: obj.receiveShadow,
        name: `${namePrefix}_${mat.name || 'Mat'}`,
      });
      if (disposeSources) seenGeos.add(obj.geometry);
    });

    if (disposeSources) {
      for (const g of seenGeos) g.dispose();
    }
  }

  /**
   * Merges every material bucket into a single Mesh and returns a Group containing them.
   *
   * @param {string} [groupName]
   * @returns {THREE.Group}
   */
  buildGroup(groupName = 'MergedGroup') {
    const group = new THREE.Group();
    group.name = groupName;

    let idx = 0;
    for (const [material, bucket] of this.buckets.entries()) {
      if (bucket.geometries.length === 0) continue;
      const merged = mergeGeometries(bucket.geometries, false);
      for (const g of bucket.geometries) g.dispose();
      if (!merged) continue;

      const mesh = new THREE.Mesh(merged, material);
      mesh.name = `${bucket.name}_${idx++}`;
      mesh.castShadow = bucket.castShadow;
      mesh.receiveShadow = bucket.receiveShadow;
      group.add(mesh);
    }

    this.buckets.clear();
    return group;
  }
}
