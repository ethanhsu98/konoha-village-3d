import * as THREE from 'three';
import { STAGE_ANCHORS, getTerrainHeight, isCanal } from './terrain.js';

// ---------------------------------------------------------------------------
// Walk Mode constants & world collision geometry derived from STAGE_ANCHORS
// ---------------------------------------------------------------------------

const EYE_HEIGHT = 1.7;
const WALK_SPEED = 7.2;
const SPRINT_SPEED = 13.0;
const PLAYER_RADIUS = 0.75;

const START_POSE = Object.freeze({
  x: 0.0,
  z: 67.5,
  yaw: 0.0,    // Facing north (-Z) straight across the vermilion bridge toward Hokage Tower
  pitch: 0.08, // Slight pleasant upward tilt framing bridge, lanterns, tower, and 5 Hokage slots
});

const PITCH_MIN = -0.65;
const PITCH_MAX = 0.72;

const WORLD_BOUNDS = Object.freeze({
  xMin: -112.0,
  xMax: 112.0,
  zMin: -45.0, // Soft stop before the steep sandstone cliff toe
  zMax: 90.0,
});

const CANAL_BLOCK_Z_MIN = 43.4;
const CANAL_BLOCK_Z_MAX = 62.6;

const TOWER_CLEARANCE_RADIUS = 14.4;
const TOWER_ANNEX_BOX = Object.freeze({
  xMin: -15.2,
  xMax: 15.2,
  zMin: -30.5,
  zMax: -22.2,
});
const TOWER_STEPS = Object.freeze({
  halfWidth: 3.5,
  walkHalfWidth: 3.25, // Keeps player cleanly between the stone stair cheek walls
  zTop: -11.5,
  zBottom: -8.5,
  plinthY: 4.6,
});

const EXIT_TRANSITION_MS = 450;
const STYLE_ELEMENT_ID = 'walk-mode-injected-styles';

// Bridge descriptors for both elevation sampling and railing collision
const BRIDGE_SPANS = [
  {
    x: STAGE_ANCHORS.mainBridge.x,
    zStart: STAGE_ANCHORS.mainBridge.zStart,
    zEnd: STAGE_ANCHORS.mainBridge.zEnd,
    surfaceHalfWidth: 3.7,
    walkHalfWidth: 3.55,
    peakY: STAGE_ANCHORS.mainBridge.peakY,
  },
  ...STAGE_ANCHORS.sideBridges.map((sb) => ({
    x: sb.x,
    zStart: sb.zStart,
    zEnd: sb.zEnd,
    surfaceHalfWidth: 2.3,
    walkHalfWidth: 2.2,
    peakY: sb.peakY,
  })),
];

// ---------------------------------------------------------------------------
// Math & surface elevation helpers
// ---------------------------------------------------------------------------

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function computePolarAngle(position, target) {
  const dist = Math.max(0.0001, position.distanceTo(target));
  return Math.acos(clamp((position.y - target.y) / dist, -1, 1));
}

function findWalkableBridge(x) {
  for (let i = 0; i < BRIDGE_SPANS.length; i++) {
    const b = BRIDGE_SPANS[i];
    if (Math.abs(x - b.x) <= b.walkHalfWidth) {
      return b;
    }
  }
  return null;
}

/**
 * Computes the walkable ground/deck elevation Y (in meters) at world (x, z).
 * Smoothly follows the parabolic arch of the main vermilion bridge and both cedar
 * side bridges, climbs the Hokage Tower front stone steps up to plinth height (4.6m),
 * and tracks getTerrainHeight(x, z) everywhere else.
 *
 * @param {number} x
 * @param {number} z
 * @returns {number}
 */
export function getWalkSurfaceHeight(x, z) {
  const bankY = STAGE_ANCHORS.canal.bankY;

  // 1. Main vermilion bridge & both cedar side bridges (parabolic arch deck)
  for (let i = 0; i < BRIDGE_SPANS.length; i++) {
    const b = BRIDGE_SPANS[i];
    if (Math.abs(x - b.x) <= b.surfaceHalfWidth && z >= b.zStart && z <= b.zEnd) {
      const zMid = (b.zStart + b.zEnd) * 0.5;
      const halfSpan = (b.zEnd - b.zStart) * 0.5;
      const t = clamp((z - zMid) / halfSpan, -1, 1);
      const archY = bankY + (b.peakY - bankY) * (1 - t * t);

      // Blend smoothly with bank terrain across the approach lips outside canal water
      if (!isCanal(x, z)) {
        const northW = smoothstep(b.zStart, Math.min(STAGE_ANCHORS.canal.zMin, b.zStart + 0.8), z);
        const southW = 1 - smoothstep(Math.max(STAGE_ANCHORS.canal.zMax, b.zEnd - 0.8), b.zEnd, z);
        const blend = Math.min(northW, southW);
        return lerp(getTerrainHeight(x, z), archY, blend);
      }
      return archY;
    }
  }

  // 2. Hokage Tower front stone steps rising smoothly from plaza (3.6m) to plinth (4.6m)
  const towerX = STAGE_ANCHORS.hokageTower.x;
  if (Math.abs(x - towerX) <= TOWER_STEPS.halfWidth && z >= TOWER_STEPS.zTop - 0.35 && z <= TOWER_STEPS.zBottom) {
    const t = clamp((TOWER_STEPS.zBottom - z) / (TOWER_STEPS.zBottom - TOWER_STEPS.zTop), 0, 1);
    const baseY = getTerrainHeight(x, TOWER_STEPS.zBottom);
    return lerp(baseY, TOWER_STEPS.plinthY, t);
  }

  // 3. Everywhere else: follow terrain height (guard against canal bed dips if near edge)
  if (isCanal(x, z)) {
    return bankY;
  }
  return getTerrainHeight(x, z);
}

// ---------------------------------------------------------------------------
// Self-contained Walk Mode CSS & DOM overlay helpers (zero external assets)
// ---------------------------------------------------------------------------

function ensureWalkModeStyles() {
  if (typeof document === 'undefined') return null;
  let styleEl = document.getElementById(STYLE_ELEMENT_ID);
  if (styleEl) return styleEl;

  styleEl = document.createElement('style');
  styleEl.id = STYLE_ELEMENT_ID;
  styleEl.textContent = `
    #walk-joystick {
      position: fixed;
      left: max(18px, env(safe-area-inset-left));
      bottom: max(18px, env(safe-area-inset-bottom));
      z-index: 25;
      width: 108px;
      height: 108px;
      border-radius: 50%;
      display: none;
      align-items: center;
      justify-content: center;
      background: rgba(20, 23, 27, 0.72);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      border: 1px solid rgba(236, 231, 223, 0.2);
      box-shadow: 0 10px 28px rgba(10, 14, 18, 0.34), inset 0 0 0 1px rgba(255, 255, 255, 0.05);
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
      cursor: grab;
    }

    #walk-joystick.is-active {
      display: flex;
    }

    #walk-joystick.is-dragging {
      cursor: grabbing;
      border-color: rgba(236, 231, 223, 0.34);
    }

    #walk-joystick::before {
      content: '';
      position: absolute;
      inset: 16px;
      border-radius: 50%;
      border: 1px dashed rgba(236, 231, 223, 0.16);
      pointer-events: none;
    }

    #walk-joystick .walk-joy-knob {
      width: 44px;
      height: 44px;
      border-radius: 50%;
      background: radial-gradient(circle at 35% 30%, rgba(250, 246, 241, 0.92), rgba(214, 206, 194, 0.76));
      border: 1px solid rgba(255, 255, 255, 0.45);
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.38);
      transform: translate3d(0, 0, 0);
      transition: transform 120ms ease-out, background 120ms ease;
      pointer-events: none;
    }

    #walk-joystick.is-dragging .walk-joy-knob {
      transition: none;
      background: radial-gradient(circle at 35% 30%, #F4937A, #C84B31);
      border-color: rgba(255, 236, 226, 0.7);
    }

    #walk-mode-pill {
      position: fixed;
      left: 50%;
      bottom: max(18px, env(safe-area-inset-bottom));
      transform: translateX(-50%);
      z-index: 25;
      display: none;
      align-items: center;
      gap: 10px;
      padding: 6px 8px 6px 13px;
      border-radius: 999px;
      background: rgba(20, 23, 27, 0.84);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      border: 1px solid rgba(236, 231, 223, 0.16);
      box-shadow: 0 8px 24px rgba(10, 14, 18, 0.32);
      font-family: var(--font-sans, 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif);
      font-size: 11.5px;
      color: #ECE7DF;
      white-space: nowrap;
      user-select: none;
      -webkit-user-select: none;
    }

    #walk-mode-pill.is-active {
      display: inline-flex;
    }

    #walk-mode-pill .walk-pill-hint-mobile {
      display: none;
      color: rgba(236, 231, 223, 0.78);
      letter-spacing: 0.01em;
    }

    #walk-mode-pill .walk-pill-hint-desktop {
      display: inline;
      color: rgba(236, 231, 223, 0.78);
      letter-spacing: 0.01em;
    }

    #walk-mode-pill .walk-exit-btn {
      appearance: none;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: #C84B31;
      color: #FAF6F1;
      font-family: inherit;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.02em;
      padding: 5px 11px;
      border-radius: 999px;
      cursor: pointer;
      touch-action: manipulation;
      transition: background-color 140ms ease, transform 100ms ease;
    }

    #walk-mode-pill .walk-exit-btn:hover {
      background: #D8593E;
    }

    #walk-mode-pill .walk-exit-btn:active {
      transform: scale(0.97);
    }

    @media (max-width: 639px) {
      #walk-mode-pill {
        left: auto;
        right: max(14px, env(safe-area-inset-right));
        transform: none;
        gap: 8px;
        padding: 5px 7px 5px 11px;
        font-size: 10.5px;
      }

      #walk-mode-pill .walk-pill-hint-desktop {
        display: none;
      }

      #walk-mode-pill .walk-pill-hint-mobile {
        display: inline;
      }
    }
  `;
  document.head.appendChild(styleEl);
  return styleEl;
}

// ---------------------------------------------------------------------------
// WalkModeController
// ---------------------------------------------------------------------------

export class WalkModeController {
  /**
   * @param {Object} options
   * @param {THREE.PerspectiveCamera} options.camera
   * @param {import('three/addons/controls/OrbitControls.js').OrbitControls} options.controls
   * @param {HTMLElement} [options.domElement]
   * @param {Array<{ x: number, z: number, width: number, depth: number }>} [options.houseFootprints]
   * @param {(active: boolean) => void | null} [options.onModeChange]
   */
  constructor({ camera, controls, domElement, houseFootprints = [], onModeChange = null }) {
    this.camera = camera;
    this.controls = controls;
    this.domElement = domElement || (controls ? controls.domElement : null);
    this.houseFootprints = Array.isArray(houseFootprints) ? houseFootprints : [];
    this.onModeChange = typeof onModeChange === 'function' ? onModeChange : null;

    this._active = false;
    this._disposed = false;

    // Player kinematic state
    this._pos = new THREE.Vector3(
      START_POSE.x,
      getWalkSurfaceHeight(START_POSE.x, START_POSE.z) + EYE_HEIGHT,
      START_POSE.z
    );
    this._velX = 0;
    this._velZ = 0;
    this._yaw = START_POSE.yaw;
    this._pitch = START_POSE.pitch;
    this._euler = new THREE.Euler(this._pitch, this._yaw, 0, 'YXZ');

    // Saved OrbitControls pose for smooth restoration on exit
    this._savedOrbitPos = null;
    this._savedOrbitTarget = null;
    this._savedRotationOrder = camera ? camera.rotation.order : 'XYZ';
    this._savedMaxPolar = controls ? controls.maxPolarAngle : 1.48;

    // Smooth exit transition state (runs in update() and has a lightweight rAF fallback)
    this._exitTransition = null;
    this._exitRafId = 0;

    // Input states
    this._keys = new Set();
    this._lookPointerId = null;
    this._lastLookX = 0;
    this._lastLookY = 0;
    this._joyPointerId = null;
    this._joyX = 0;
    this._joyY = 0;
    this._joyMaxRadius = 32;

    // Injected DOM elements
    this._styleEl = null;
    this._joystickEl = null;
    this._joyKnobEl = null;
    this._pillEl = null;
    this._exitBtnEl = null;

    // Bound event handlers
    this._onKeyDown = this._handleKeyDown.bind(this);
    this._onKeyUp = this._handleKeyUp.bind(this);
    this._onWindowBlur = this._handleWindowBlur.bind(this);
    this._onCanvasPointerDown = this._handleCanvasPointerDown.bind(this);
    this._onCanvasPointerMove = this._handleCanvasPointerMove.bind(this);
    this._onCanvasPointerUp = this._handleCanvasPointerUp.bind(this);
    this._onCanvasDblClick = this._handleCanvasDblClick.bind(this);
    this._onPointerLockMouseMove = this._handlePointerLockMouseMove.bind(this);
    this._onJoyPointerDown = this._handleJoyPointerDown.bind(this);
    this._onJoyPointerMove = this._handleJoyPointerMove.bind(this);
    this._onJoyPointerUp = this._handleJoyPointerUp.bind(this);
    this._onExitBtnClick = this._handleExitBtnClick.bind(this);
    this._onControlsStart = this._handleControlsStart.bind(this);

    this._createOverlayUI();
    this._bindEvents();
  }

  /**
   * Returns true while first-person Walk Mode is active.
   * @returns {boolean}
   */
  isActive() {
    return this._active;
  }

  /**
   * Activates Walk Mode cleanly from the south bridgehead pose without breaking OrbitControls.
   */
  enter() {
    if (this._disposed || this._active) return;

    // If an exit lerp is still running, retain the original Orbit destination before canceling
    if (this._exitTransition) {
      this._savedOrbitPos = this._exitTransition.endPos.clone();
      this._savedOrbitTarget = this._exitTransition.endTarget.clone();
      this._savedMaxPolar = this._exitTransition.savedMaxPolar;
      this._cancelExitTransition();
    } else {
      if (this.camera) {
        this._savedOrbitPos = this.camera.position.clone();
        this._savedRotationOrder = this.camera.rotation.order || 'XYZ';
      }
      if (this.controls) {
        this._savedOrbitTarget = this.controls.target.clone();
        this._savedMaxPolar = this.controls.maxPolarAngle;
      }
    }

    this._active = true;
    this._clearInputState();

    // Disable OrbitControls so pointer/touch drag belongs cleanly to Walk Mode
    if (this.controls) {
      this.controls.enabled = false;
    }

    // Place player at the south bridgehead facing north across the arched vermilion bridge
    const startGroundY = getWalkSurfaceHeight(START_POSE.x, START_POSE.z);
    this._pos.set(START_POSE.x, startGroundY + EYE_HEIGHT, START_POSE.z);
    this._velX = 0;
    this._velZ = 0;
    this._yaw = START_POSE.yaw;
    this._pitch = START_POSE.pitch;

    if (this.camera) {
      this.camera.rotation.order = 'YXZ';
      this._syncCameraTransform();
    }

    this._setOverlayVisible(true);

    if (this.onModeChange) {
      this.onModeChange(true);
    }
  }

  /**
   * Exits Walk Mode, hides overlays, restores camera rotation order and OrbitControls,
   * and optionally smoothly restores the saved Orbit camera pose over 0.45s.
   *
   * @param {{ restoreCamera?: boolean, immediate?: boolean }} [opts]
   */
  exit(opts = { restoreCamera: true }) {
    if (this._disposed) return;

    const restoreCamera = opts?.restoreCamera !== false;
    const immediate = opts?.immediate === true;

    if (!this._active) {
      if (!restoreCamera || immediate) {
        this._cancelExitTransition();
      }
      return;
    }

    this._active = false;
    this._clearInputState();
    this._releasePointerLock();
    this._setOverlayVisible(false);

    // Compute current forward look direction before restoring Euler rotation order
    const forward = new THREE.Vector3(0, 0, -1).applyEuler(
      new THREE.Euler(this._pitch, this._yaw, 0, 'YXZ')
    );

    if (this.camera) {
      this.camera.rotation.order = this._savedRotationOrder || 'XYZ';
    }

    if (restoreCamera && this._savedOrbitPos && this._savedOrbitTarget && this.camera && this.controls) {
      if (immediate) {
        this._cancelExitTransition();
        this.camera.position.copy(this._savedOrbitPos);
        this.controls.target.copy(this._savedOrbitTarget);
        this.controls.maxPolarAngle = Math.max(
          this._savedMaxPolar,
          computePolarAngle(this._savedOrbitPos, this._savedOrbitTarget) + 0.002
        );
        this.camera.lookAt(this.controls.target);
        this.controls.enabled = true;
        this.controls.update();
      } else {
        // Seed OrbitControls target 24m ahead along current walk sightline so there is zero frame-0 snap
        const startPos = this.camera.position.clone();
        const startTarget = startPos.clone().addScaledVector(forward, 24.0);
        const startPhi = computePolarAngle(startPos, startTarget);

        this.controls.target.copy(startTarget);
        this.controls.maxPolarAngle = Math.max(this.controls.maxPolarAngle, startPhi + 0.002);
        this.camera.lookAt(startTarget);
        this.controls.enabled = true;

        const now = performance.now();
        this._exitTransition = {
          startTime: now,
          duration: EXIT_TRANSITION_MS,
          startPos,
          startTarget,
          endPos: this._savedOrbitPos.clone(),
          endTarget: this._savedOrbitTarget.clone(),
          endPhi: computePolarAngle(this._savedOrbitPos, this._savedOrbitTarget),
          savedMaxPolar: this._savedMaxPolar,
          lastCameraPos: startPos.clone(),
          lastSteppedAt: now,
        };
        this._scheduleExitFallbackTick();
      }
    } else {
      this._cancelExitTransition();
      if (this.controls) {
        this.controls.enabled = true;
      }
    }

    if (this.onModeChange) {
      this.onModeChange(false);
    }
  }

  /**
   * Per-frame update. Advances Walk Mode kinematics & collision when active,
   * or steps any smooth exit camera lerp if in progress; returns early otherwise.
   *
   * @param {number} dt Frame delta in seconds
   */
  update(dt) {
    if (this._disposed) return;

    if (!this._active) {
      if (this._exitTransition) {
        this._stepExitTransition(performance.now());
      }
      return;
    }

    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.05) : 1 / 60;

    // 1. Gather desktop keyboard + mobile virtual joystick movement axes
    let moveForward = 0;
    let moveRight = 0;

    if (this._keys.has('KeyW') || this._keys.has('ArrowUp')) moveForward += 1;
    if (this._keys.has('KeyS') || this._keys.has('ArrowDown')) moveForward -= 1;
    if (this._keys.has('KeyD') || this._keys.has('ArrowRight')) moveRight += 1;
    if (this._keys.has('KeyA') || this._keys.has('ArrowLeft')) moveRight -= 1;

    // Combine with analog virtual joystick (joyY < 0 means thumb pushed up -> forward)
    moveForward += -this._joyY;
    moveRight += this._joyX;

    const inputMag = Math.hypot(moveForward, moveRight);
    if (inputMag > 1.0) {
      moveForward /= inputMag;
      moveRight /= inputMag;
    }

    const isSprinting = this._keys.has('ShiftLeft') || this._keys.has('ShiftRight');
    const maxSpeed = isSprinting ? SPRINT_SPEED : WALK_SPEED;

    // Forward/right unit vectors on XZ plane from yaw (yaw = 0 faces -Z)
    const sinY = Math.sin(this._yaw);
    const cosY = Math.cos(this._yaw);
    const fwdX = -sinY;
    const fwdZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;

    const targetVelX = (fwdX * moveForward + rightX * moveRight) * maxSpeed;
    const targetVelZ = (fwdZ * moveForward + rightZ * moveRight) * maxSpeed;

    // Smooth horizontal velocity damping for responsive yet natural movement
    const horizAlpha = 1 - Math.exp(-14.0 * safeDt);
    this._velX += (targetVelX - this._velX) * horizAlpha;
    this._velZ += (targetVelZ - this._velZ) * horizAlpha;

    if (Math.abs(this._velX) < 1e-4) this._velX = 0;
    if (Math.abs(this._velZ) < 1e-4) this._velZ = 0;

    const prevX = this._pos.x;
    const prevZ = this._pos.z;
    const rawNextX = prevX + this._velX * safeDt;
    const rawNextZ = prevZ + this._velZ * safeDt;

    // 2. Resolve world bounds, canal/bridge railings, Hokage Tower, and building AABBs
    const resolved = this._resolveCollisions(prevX, prevZ, rawNextX, rawNextZ);
    this._pos.x = resolved.x;
    this._pos.z = resolved.z;

    // 3. Smooth vertical tracking across bridge arches, stone steps, and terraced terrain
    const targetEyeY = getWalkSurfaceHeight(this._pos.x, this._pos.z) + EYE_HEIGHT;
    const vertAlpha = 1 - Math.exp(-12.0 * safeDt);
    this._pos.y += (targetEyeY - this._pos.y) * vertAlpha;

    // 4. Sync camera position & clamped YXZ orientation
    this._syncCameraTransform();
  }

  /**
   * Removes all event listeners and injected DOM elements cleanly.
   */
  dispose() {
    if (this._disposed) return;

    if (this._active) {
      this.exit({ restoreCamera: false, immediate: true });
    }
    this._cancelExitTransition();
    this._disposed = true;

    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this._onKeyDown);
      window.removeEventListener('keyup', this._onKeyUp);
      window.removeEventListener('blur', this._onWindowBlur);
    }

    if (typeof document !== 'undefined') {
      document.removeEventListener('mousemove', this._onPointerLockMouseMove);
    }

    if (this.domElement) {
      this.domElement.removeEventListener('pointerdown', this._onCanvasPointerDown);
      this.domElement.removeEventListener('pointermove', this._onCanvasPointerMove);
      this.domElement.removeEventListener('pointerup', this._onCanvasPointerUp);
      this.domElement.removeEventListener('pointercancel', this._onCanvasPointerUp);
      this.domElement.removeEventListener('dblclick', this._onCanvasDblClick);
    }

    if (this.controls) {
      this.controls.removeEventListener('start', this._onControlsStart);
    }

    if (this._joystickEl) {
      this._joystickEl.removeEventListener('pointerdown', this._onJoyPointerDown);
      this._joystickEl.removeEventListener('pointermove', this._onJoyPointerMove);
      this._joystickEl.removeEventListener('pointerup', this._onJoyPointerUp);
      this._joystickEl.removeEventListener('pointercancel', this._onJoyPointerUp);
      this._joystickEl.remove();
      this._joystickEl = null;
      this._joyKnobEl = null;
    }

    if (this._exitBtnEl) {
      this._exitBtnEl.removeEventListener('click', this._onExitBtnClick);
      this._exitBtnEl = null;
    }

    if (this._pillEl) {
      this._pillEl.remove();
      this._pillEl = null;
    }

    if (this._styleEl && this._styleEl.parentNode) {
      this._styleEl.remove();
      this._styleEl = null;
    }
  }

  // -------------------------------------------------------------------------
  // Collision solver
  // -------------------------------------------------------------------------

  _resolveCollisions(prevX, prevZ, nextX, nextZ) {
    let x = clamp(nextX, WORLD_BOUNDS.xMin, WORLD_BOUNDS.xMax);
    let z = clamp(nextZ, WORLD_BOUNDS.zMin, WORLD_BOUNDS.zMax);

    // 1. Canal water exclusion & bridge railing confinement
    const canalRes = this._resolveCanalAndBridges(prevX, prevZ, x, z);
    x = canalRes.x;
    z = canalRes.z;

    // 2. Hokage Tower annex wings, circular plinth, and front stone steps corridor
    const towerRes = this._resolveHokageTower(prevX, prevZ, x, z);
    x = towerRes.x;
    z = towerRes.z;

    // 3. Soft circle-vs-AABB push-out against all village houseFootprints (2 iterations for tight alleys)
    const footprints = this.houseFootprints;
    if (footprints.length > 0) {
      for (let iter = 0; iter < 2; iter++) {
        for (let i = 0; i < footprints.length; i++) {
          const fp = footprints[i];
          const halfW = (fp.width || 0) * 0.5;
          const halfD = (fp.depth || 0) * 0.5;
          if (halfW <= 0 || halfD <= 0) continue;

          const dx = x - fp.x;
          const dz = z - fp.z;
          const boundX = halfW + PLAYER_RADIUS;
          const boundZ = halfD + PLAYER_RADIUS;
          if (Math.abs(dx) >= boundX || Math.abs(dz) >= boundZ) continue;

          const closestX = clamp(x, fp.x - halfW, fp.x + halfW);
          const closestZ = clamp(z, fp.z - halfD, fp.z + halfD);
          const vx = x - closestX;
          const vz = z - closestZ;
          const distSq = vx * vx + vz * vz;

          if (distSq < PLAYER_RADIUS * PLAYER_RADIUS) {
            if (distSq > 1e-8) {
              const dist = Math.sqrt(distSq);
              const push = PLAYER_RADIUS - dist;
              x += (vx / dist) * push;
              z += (vz / dist) * push;
            } else {
              // Inside AABB fallback: push out along minimum penetration axis
              const penX = boundX - Math.abs(dx);
              const penZ = boundZ - Math.abs(dz);
              if (penX < penZ) {
                x += dx >= 0 ? penX : -penX;
              } else {
                z += dz >= 0 ? penZ : -penZ;
              }
            }
          }
        }
      }
    }

    // 4. Final pass: re-enforce canal/bridge railings, tower, and outer world bounds
    const canalFinal = this._resolveCanalAndBridges(prevX, prevZ, x, z);
    x = clamp(canalFinal.x, WORLD_BOUNDS.xMin, WORLD_BOUNDS.xMax);
    z = clamp(canalFinal.z, WORLD_BOUNDS.zMin, WORLD_BOUNDS.zMax);

    return { x, z };
  }

  _resolveCanalAndBridges(prevX, prevZ, x, z) {
    const inCanalZ = z >= CANAL_BLOCK_Z_MIN && z <= CANAL_BLOCK_Z_MAX;
    if (!inCanalZ) {
      return { x, z };
    }

    const wasInCanalZ = prevZ >= CANAL_BLOCK_Z_MIN && prevZ <= CANAL_BLOCK_Z_MAX;
    if (wasInCanalZ) {
      // Already crossing one of the 3 bridges -> prevent walking sideways off bridge railings
      const bridge = findWalkableBridge(prevX) || findWalkableBridge(x);
      if (bridge) {
        return {
          x: clamp(x, bridge.x - bridge.walkHalfWidth, bridge.x + bridge.walkHalfWidth),
          z,
        };
      }
    } else {
      // Entering canal Z band from solid ground -> allow only through one of the 3 bridge decks
      const bridge = findWalkableBridge(x);
      if (bridge) {
        return {
          x: clamp(x, bridge.x - bridge.walkHalfWidth, bridge.x + bridge.walkHalfWidth),
          z,
        };
      }
    }

    // Blocked by canal embankment edge -> slide cleanly along whichever bank the player approached from
    const midCanalZ = (CANAL_BLOCK_Z_MIN + CANAL_BLOCK_Z_MAX) * 0.5;
    const clampedZ = prevZ <= midCanalZ ? CANAL_BLOCK_Z_MIN - 0.01 : CANAL_BLOCK_Z_MAX + 0.01;
    return { x, z: clampedZ };
  }

  _resolveHokageTower(prevX, prevZ, x, z) {
    const tx = STAGE_ANCHORS.hokageTower.x;
    const tz = STAGE_ANCHORS.hokageTower.z;

    // 1. Annex wings bounding box (|x| <= 15.2 && z ∈ [-30.5, -22.2])
    if (
      x >= TOWER_ANNEX_BOX.xMin &&
      x <= TOWER_ANNEX_BOX.xMax &&
      z >= TOWER_ANNEX_BOX.zMin &&
      z <= TOWER_ANNEX_BOX.zMax
    ) {
      const penLeft = x - TOWER_ANNEX_BOX.xMin;
      const penRight = TOWER_ANNEX_BOX.xMax - x;
      const penNorth = z - TOWER_ANNEX_BOX.zMin;
      const penSouth = TOWER_ANNEX_BOX.zMax - z;
      const minPen = Math.min(penLeft, penRight, penNorth, penSouth);

      if (minPen === penLeft) x = TOWER_ANNEX_BOX.xMin - 0.01;
      else if (minPen === penRight) x = TOWER_ANNEX_BOX.xMax + 0.01;
      else if (minPen === penNorth) z = TOWER_ANNEX_BOX.zMin - 0.01;
      else z = TOWER_ANNEX_BOX.zMax + 0.01;
    }

    // 2. Circular Hokage Tower plinth & crimson hall with carved-out front stone steps corridor
    const dx = x - tx;
    const dz = z - tz;
    const dist = Math.hypot(dx, dz);

    if (dist < TOWER_CLEARANCE_RADIUS) {
      const onFrontSteps =
        Math.abs(prevX - tx) <= TOWER_STEPS.walkHalfWidth + 0.1 &&
        prevZ >= TOWER_STEPS.zTop - 0.15 &&
        z >= TOWER_STEPS.zTop - 1.0;

      if (onFrontSteps) {
        // Allow walking smoothly up the front stone steps up to plinth edge (z = -11.5),
        // keeping the player cleanly between the flanking stone cheek walls
        x = clamp(x, tx - TOWER_STEPS.walkHalfWidth, tx + TOWER_STEPS.walkHalfWidth);
        z = Math.max(z, TOWER_STEPS.zTop);
      } else {
        const inv = dist > 1e-5 ? 1 / dist : 1;
        const nx = dist > 1e-5 ? dx * inv : 0;
        const nz = dist > 1e-5 ? dz * inv : 1;
        x = tx + nx * TOWER_CLEARANCE_RADIUS;
        z = tz + nz * TOWER_CLEARANCE_RADIUS;
      }
    }

    return { x, z };
  }

  // -------------------------------------------------------------------------
  // Camera sync & smooth Orbit exit restoration
  // -------------------------------------------------------------------------

  _syncCameraTransform() {
    if (!this.camera) return;
    this._pitch = clamp(this._pitch, PITCH_MIN, PITCH_MAX);
    this._euler.set(this._pitch, this._yaw, 0, 'YXZ');
    this.camera.position.copy(this._pos);
    this.camera.quaternion.setFromEuler(this._euler);
  }

  _stepExitTransition(now) {
    const tr = this._exitTransition;
    if (!tr || !this.camera || !this.controls) {
      this._cancelExitTransition();
      return;
    }

    // If external code (e.g., a camera preset click) moved the camera away, yield immediately
    if (this.camera.position.distanceToSquared(tr.lastCameraPos) > 0.25) {
      this._cancelExitTransition();
      return;
    }

    const progress = clamp((now - tr.startTime) / tr.duration, 0, 1);
    const eased = easeInOutCubic(progress);

    this.camera.position.lerpVectors(tr.startPos, tr.endPos, eased);
    this.controls.target.lerpVectors(tr.startTarget, tr.endTarget, eased);
    this.camera.lookAt(this.controls.target);

    tr.lastCameraPos.copy(this.camera.position);
    tr.lastSteppedAt = now;

    if (progress >= 1) {
      this.controls.maxPolarAngle = Math.max(tr.savedMaxPolar, tr.endPhi + 0.002);
      this._cancelExitTransition();
    }
  }

  _scheduleExitFallbackTick() {
    if (typeof requestAnimationFrame === 'undefined' || !this._exitTransition) return;
    if (this._exitRafId) cancelAnimationFrame(this._exitRafId);

    const tick = () => {
      this._exitRafId = 0;
      if (!this._exitTransition || this._active || this._disposed) return;

      const now = performance.now();
      // Only step here if update(dt) was not already invoked this animation frame
      if (now - this._exitTransition.lastSteppedAt >= 12) {
        this._stepExitTransition(now);
      }

      if (this._exitTransition) {
        this._exitRafId = requestAnimationFrame(tick);
      }
    };
    this._exitRafId = requestAnimationFrame(tick);
  }

  _cancelExitTransition() {
    this._exitTransition = null;
    if (this._exitRafId && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this._exitRafId);
    }
    this._exitRafId = 0;
  }

  // -------------------------------------------------------------------------
  // Overlay DOM injection (virtual thumbstick + Walk Mode status pill)
  // -------------------------------------------------------------------------

  _createOverlayUI() {
    if (typeof document === 'undefined' || !document.body) return;

    this._styleEl = ensureWalkModeStyles();

    // Remove any stale orphaned overlays before injecting fresh ones
    const existingJoy = document.getElementById('walk-joystick');
    if (existingJoy) existingJoy.remove();
    const existingPill = document.getElementById('walk-mode-pill');
    if (existingPill) existingPill.remove();

    // Bottom-left virtual thumbstick (visible only while Walk Mode is active)
    const joystick = document.createElement('div');
    joystick.id = 'walk-joystick';
    joystick.setAttribute('role', 'application');
    joystick.setAttribute('aria-label', 'Walk Mode movement joystick');

    const knob = document.createElement('div');
    knob.className = 'walk-joy-knob';
    joystick.appendChild(knob);
    document.body.appendChild(joystick);

    this._joystickEl = joystick;
    this._joyKnobEl = knob;

    // Unobtrusive bottom Walk Mode bar + Exit Walk button
    const pill = document.createElement('div');
    pill.id = 'walk-mode-pill';
    pill.setAttribute('role', 'status');
    pill.setAttribute('aria-live', 'polite');

    const hintDesktop = document.createElement('span');
    hintDesktop.className = 'walk-pill-hint-desktop';
    hintDesktop.textContent = 'WASD / Drag · Esc to exit';

    const hintMobile = document.createElement('span');
    hintMobile.className = 'walk-pill-hint-mobile';
    hintMobile.textContent = 'Stick / Drag to look';

    const exitBtn = document.createElement('button');
    exitBtn.type = 'button';
    exitBtn.className = 'walk-exit-btn';
    exitBtn.textContent = 'Exit Walk';

    pill.appendChild(hintDesktop);
    pill.appendChild(hintMobile);
    pill.appendChild(exitBtn);
    document.body.appendChild(pill);

    this._pillEl = pill;
    this._exitBtnEl = exitBtn;
  }

  _setOverlayVisible(visible) {
    if (this._joystickEl) {
      this._joystickEl.classList.toggle('is-active', visible);
      if (!visible) {
        this._resetJoystickVisual();
      }
    }
    if (this._pillEl) {
      this._pillEl.classList.toggle('is-active', visible);
    }
  }

  _resetJoystickVisual() {
    this._joyPointerId = null;
    this._joyX = 0;
    this._joyY = 0;
    if (this._joystickEl) {
      this._joystickEl.classList.remove('is-dragging');
    }
    if (this._joyKnobEl) {
      this._joyKnobEl.style.transform = 'translate3d(0px, 0px, 0px)';
    }
  }

  _updateJoystickFromClientPoint(clientX, clientY) {
    if (!this._joystickEl || !this._joyKnobEl) return;
    const rect = this._joystickEl.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    let dx = clientX - cx;
    let dy = clientY - cy;

    const maxR = this._joyMaxRadius;
    const dist = Math.hypot(dx, dy);
    if (dist > maxR) {
      const scale = maxR / dist;
      dx *= scale;
      dy *= scale;
    }

    this._joyKnobEl.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0px)`;

    // Apply subtle deadzone so resting thumb does not drift
    const norm = Math.min(1, dist / maxR);
    const deadzone = 0.12;
    if (norm <= deadzone) {
      this._joyX = 0;
      this._joyY = 0;
      return;
    }

    const scaled = (norm - deadzone) / (1 - deadzone);
    const dirX = dist > 1e-5 ? dx / dist : 0;
    const dirY = dist > 1e-5 ? dy / dist : 0;
    this._joyX = dirX * scaled;
    this._joyY = dirY * scaled;
  }

  // -------------------------------------------------------------------------
  // Event binding & handlers (Desktop WASD/Arrows/Drag/PointerLock + Multi-Touch)
  // -------------------------------------------------------------------------

  _bindEvents() {
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this._onKeyDown);
      window.addEventListener('keyup', this._onKeyUp);
      window.addEventListener('blur', this._onWindowBlur);
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('mousemove', this._onPointerLockMouseMove);
    }

    if (this.domElement) {
      this.domElement.addEventListener('pointerdown', this._onCanvasPointerDown);
      this.domElement.addEventListener('pointermove', this._onCanvasPointerMove);
      this.domElement.addEventListener('pointerup', this._onCanvasPointerUp);
      this.domElement.addEventListener('pointercancel', this._onCanvasPointerUp);
      this.domElement.addEventListener('dblclick', this._onCanvasDblClick);
    }

    if (this.controls) {
      this.controls.addEventListener('start', this._onControlsStart);
    }

    if (this._joystickEl) {
      this._joystickEl.addEventListener('pointerdown', this._onJoyPointerDown);
      this._joystickEl.addEventListener('pointermove', this._onJoyPointerMove);
      this._joystickEl.addEventListener('pointerup', this._onJoyPointerUp);
      this._joystickEl.addEventListener('pointercancel', this._onJoyPointerUp);
    }

    if (this._exitBtnEl) {
      this._exitBtnEl.addEventListener('click', this._onExitBtnClick);
    }
  }

  _clearInputState() {
    this._keys.clear();
    this._lookPointerId = null;
    this._resetJoystickVisual();
  }

  _releasePointerLock() {
    if (typeof document === 'undefined') return;
    if (document.pointerLockElement && document.pointerLockElement === this.domElement) {
      try {
        document.exitPointerLock();
      } catch (_) {
        // Ignore if pointer lock API is restricted
      }
    }
  }

  _handleControlsStart() {
    // User grabbed OrbitControls manually -> yield immediately
    if (this._exitTransition) {
      this._cancelExitTransition();
    }
  }

  _handleExitBtnClick(e) {
    e.stopPropagation();
    this.exit({ restoreCamera: true });
  }

  _handleKeyDown(e) {
    if (!this._active) return;

    const target = e.target;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
    ) {
      return;
    }

    if (e.code === 'Escape') {
      e.preventDefault();
      this.exit({ restoreCamera: true });
      return;
    }

    if (
      e.code === 'KeyW' ||
      e.code === 'KeyA' ||
      e.code === 'KeyS' ||
      e.code === 'KeyD' ||
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight' ||
      e.code === 'ShiftLeft' ||
      e.code === 'ShiftRight'
    ) {
      if (e.code.startsWith('Arrow')) {
        e.preventDefault();
      }
      this._keys.add(e.code);
    }
  }

  _handleKeyUp(e) {
    if (this._keys.size > 0) {
      this._keys.delete(e.code);
    }
  }

  _handleWindowBlur() {
    this._keys.clear();
    this._lookPointerId = null;
    this._resetJoystickVisual();
  }

  _handleCanvasPointerDown(e) {
    if (!this._active) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (typeof document !== 'undefined' && document.pointerLockElement === this.domElement) return;
    if (this._lookPointerId !== null) return;

    this._lookPointerId = e.pointerId;
    this._lastLookX = e.clientX;
    this._lastLookY = e.clientY;

    try {
      this.domElement.setPointerCapture(e.pointerId);
    } catch (_) {
      // Some synthetic or restricted pointer events cannot be captured
    }
  }

  _handleCanvasPointerMove(e) {
    if (!this._active || this._lookPointerId !== e.pointerId) return;

    const dx = e.clientX - this._lastLookX;
    const dy = e.clientY - this._lastLookY;
    this._lastLookX = e.clientX;
    this._lastLookY = e.clientY;

    const sens = e.pointerType === 'touch' ? 0.0044 : 0.0032;
    this._yaw -= dx * sens;
    this._pitch = clamp(this._pitch - dy * sens, PITCH_MIN, PITCH_MAX);
  }

  _handleCanvasPointerUp(e) {
    if (this._lookPointerId !== e.pointerId) return;
    this._lookPointerId = null;
    if (this.domElement) {
      try {
        if (this.domElement.hasPointerCapture(e.pointerId)) {
          this.domElement.releasePointerCapture(e.pointerId);
        }
      } catch (_) {
        // Ignore release errors
      }
    }
  }

  _handleCanvasDblClick(e) {
    if (!this._active || !this.domElement || typeof document === 'undefined') return;
    // Pointer lock is a desktop enhancement; ignore touch double-taps
    if (e.pointerType && e.pointerType !== 'mouse') return;

    if (document.pointerLockElement === this.domElement) {
      this._releasePointerLock();
      return;
    }

    if (typeof this.domElement.requestPointerLock === 'function') {
      try {
        const res = this.domElement.requestPointerLock();
        if (res && typeof res.catch === 'function') {
          res.catch(() => {
            // Graceful fallback to click-and-drag if pointer lock is denied or unsupported
          });
        }
      } catch (_) {
        // Graceful fallback to click-and-drag
      }
    }
  }

  _handlePointerLockMouseMove(e) {
    if (!this._active || typeof document === 'undefined') return;
    if (document.pointerLockElement !== this.domElement) return;

    const sens = 0.0022;
    this._yaw -= (e.movementX || 0) * sens;
    this._pitch = clamp(this._pitch - (e.movementY || 0) * sens, PITCH_MIN, PITCH_MAX);
  }

  _handleJoyPointerDown(e) {
    if (!this._active || this._joyPointerId !== null) return;
    e.preventDefault();
    e.stopPropagation();

    this._joyPointerId = e.pointerId;
    if (this._joystickEl) {
      this._joystickEl.classList.add('is-dragging');
      try {
        this._joystickEl.setPointerCapture(e.pointerId);
      } catch (_) {
        // Ignore if capture unsupported
      }
    }
    this._updateJoystickFromClientPoint(e.clientX, e.clientY);
  }

  _handleJoyPointerMove(e) {
    if (!this._active || this._joyPointerId !== e.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    this._updateJoystickFromClientPoint(e.clientX, e.clientY);
  }

  _handleJoyPointerUp(e) {
    if (this._joyPointerId !== e.pointerId) return;
    e.preventDefault();
    e.stopPropagation();

    if (this._joystickEl) {
      try {
        if (this._joystickEl.hasPointerCapture(e.pointerId)) {
          this._joystickEl.releasePointerCapture(e.pointerId);
        }
      } catch (_) {
        // Ignore release errors
      }
    }
    this._resetJoystickVisual();
  }
}
