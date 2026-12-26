import * as THREE from 'three';
import { createPBRMaterial, ensureUV1 } from './assets.js';
import { STAGE_ANCHORS } from './terrain.js';

/**
 * Isolated Stage 2B-ready placeholder module:
 * Keeps ONLY the 5 plain, featureless matte-sandstone Hokage Rock placeholder slabs
 * (`SLOT 1`–`SLOT 5`) and the clean `replaceHokageRock(newGroup)` swap hook.
 * All village buildings & street life now live in src/village.js.
 */

// Shared anchor container for Stage 2B+ Hokage Rock GLB / sculpture swap hook
const hokageRockAnchor = new THREE.Group();
hokageRockAnchor.name = 'HokageRockAnchor';

function disposeObjectTree(root) {
  root.traverse((obj) => {
    if (obj.geometry) {
      obj.geometry.dispose();
    }
    if (obj.material) {
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of materials) {
        if (mat.map) mat.map.dispose();
        if (mat.normalMap) mat.normalMap.dispose();
        if (mat.bumpMap) mat.bumpMap.dispose();
        mat.dispose();
      }
    }
  });
}

/**
 * Clean swap hook for Stage 2B+ to replace the 5 plain placeholder sandstone slabs
 * with accurate canon sculpted Hokage Rock geometry or loaded GLB models.
 *
 * @param {THREE.Object3D} newGroup
 */
export function replaceHokageRock(newGroup) {
  while (hokageRockAnchor.children.length > 0) {
    const child = hokageRockAnchor.children[0];
    hokageRockAnchor.remove(child);
    disposeObjectTree(child);
  }
  if (!newGroup) return;

  newGroup.traverse((obj) => {
    if (obj.isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
  hokageRockAnchor.add(newGroup);
}

// ---------------------------------------------------------------------------
// 5 plain, featureless Hokage Rock placeholder slabs (ZERO facial features)
// ---------------------------------------------------------------------------

function buildHokagePlaceholderSlabs() {
  const slabsGroup = new THREE.Group();
  slabsGroup.name = 'HokagePlaceholderSlabs';

  const slabMat = createPBRMaterial('rock_06', {
    color: '#B8A68E',
    roughness: 0.92,
    metalness: 0.0,
  });
  slabMat.name = 'HokageSlabMat';

  const backingMat = createPBRMaterial('rock_06', {
    color: '#95846E',
    roughness: 0.95,
    metalness: 0.0,
  });
  backingMat.name = 'HokageSlabBackingMat';

  for (const slot of STAGE_ANCHORS.hokageSlots) {
    const { width, height, depth } = slot.size;
    const halfBot = width * 0.5;
    const halfTop = width * 0.455; // Subtle trapezoidal silhouette (~14.6m top on 16m slot)
    const halfH = height * 0.5;
    const bevel = 0.25;
    const extrudeDepth = Math.max(1.0, depth - bevel * 2);

    const shape = new THREE.Shape();
    shape.moveTo(-halfBot, -halfH);
    shape.lineTo(halfBot, -halfH);
    shape.lineTo(halfTop, halfH);
    shape.lineTo(-halfTop, halfH);
    shape.closePath();

    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: extrudeDepth,
      bevelEnabled: true,
      bevelSegments: 2,
      steps: 1,
      bevelSize: bevel,
      bevelThickness: bevel,
    });
    geo.translate(0, 0, -extrudeDepth * 0.5);
    geo.computeVertexNormals();
    ensureUV1(geo);

    const slabMesh = new THREE.Mesh(geo, slabMat);
    slabMesh.name = `HokageSlotSlab_${slot.index + 1}`;
    slabMesh.castShadow = true;
    slabMesh.receiveShadow = true;

    const slotGroup = new THREE.Group();
    slotGroup.position.set(slot.position.x, slot.position.y, slot.position.z);
    slotGroup.rotation.set(slot.rotation.x, slot.rotation.y, slot.rotation.z);
    slotGroup.add(slabMesh);

    const plinthGeo = new THREE.BoxGeometry(width + 0.6, height + 0.6, 0.8);
    ensureUV1(plinthGeo);
    const plinth = new THREE.Mesh(plinthGeo, backingMat);
    plinth.position.set(0, 0, -depth * 0.5 + 0.2);
    plinth.receiveShadow = true;
    slotGroup.add(plinth);

    slabsGroup.add(slotGroup);
  }

  return slabsGroup;
}

/**
 * Mounts the 5 featureless Hokage Rock placeholder slabs into the scene.
 *
 * @param {THREE.Scene} scene
 */
export function createPlaceholders(scene) {
  const root = new THREE.Group();
  root.name = 'PlaceholdersRoot';

  replaceHokageRock(buildHokagePlaceholderSlabs());
  root.add(hokageRockAnchor);

  scene.add(root);

  return {
    placeholdersRoot: root,
    hokageRockAnchor,
  };
}
