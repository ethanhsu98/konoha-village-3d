import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const gltfLoader = new GLTFLoader();

/**
 * Optionally loads a texture from a URL without throwing or spamming console errors
 * if the external file has not been added yet (Stages 2–3).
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
 * if the file does not exist yet. Designed for Stage 2+ Hokage Rock & prop swaps.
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
