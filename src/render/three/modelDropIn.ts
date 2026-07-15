/**
 * ══════════════════════════════════════════════════════════════════
 * EXTENSION POINT: ASSETS — GLTF model drop-in channel
 * ══════════════════════════════════════════════════════════════════
 * A zero-config way to replace any placeholder prop with a real 3D model:
 * drop `<id>.glb` into `public/models/` and this loader swaps it in at
 * boot. No code changes, no per-model tuning — the model is auto-scaled
 * to the prop's footprint and grounded so its base sits on the desk (y=0),
 * centered on x/z. Fine positioning happens in Layout Mode afterward.
 *
 * The HEAD probe means a missing file is a silent no-op (no 404 error
 * spam in the console) — the placeholder primitive stays exactly as built.
 *
 * See public/models/README.md for the id list and behavior.
 */
import * as THREE from 'three';
// Primary path: `three/addons/*` is aliased to `three/examples/jsm/*` by
// three's package.json "exports" map (verified against three 0.166). If a
// future three drops that alias, fall back to the examples/jsm path.
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { bootProgress, PROGRESS_WEIGHTS } from '../../core/progress';

const loader = new GLTFLoader();

/** Optional hooks for a partial swap (e.g. the lamp keeps its SpotLight rig). */
export interface ModelSwapOptions {
  /**
   * Return true for a child that must SURVIVE the swap (not removed/disposed).
   * The lamp uses this to keep its SpotLight + target while its meshes go.
   */
  keepChild?: (child: THREE.Object3D) => boolean;
  /** Called after the model is added — e.g. to re-add a small emissive bulb. */
  onSwap?: (model: THREE.Group, group: THREE.Group) => void;
  /**
   * Yaw (radians about +y) applied to the loaded model BEFORE it is fitted,
   * grounded, and centered — so a model authored facing the wrong way can be
   * turned to face the camera (+z). Applied before every measurement, so the
   * footprint fit, grounding, and any onSwap front-face logic all see the
   * corrected orientation. Configured per model id via MODEL_ROT in
   * DeskEnvironment.ts. Undefined / 0 = no correction.
   */
  yaw?: number;
}

/**
 * Try to replace `group`'s placeholder children with `public/models/<id>.glb`.
 * Resolves silently whether the model loads or is simply absent. On success:
 *  - the model is uniform-scaled so its largest horizontal (x/z) dimension
 *    equals `footprint`,
 *  - translated so its bounding box bottom sits at y=0, centered on x/z,
 *  - all meshes cast + receive shadows,
 *  - the placeholder mesh children are removed (except any `keepChild` returns
 *    true for — used to preserve the lamp's light rig),
 *  - any `userData.hotspot` the group carried is re-applied to the new meshes,
 *  - `onSwap` runs last (e.g. to re-add the lamp's emissive bulb).
 */
export async function tryLoadModel(
  id: string,
  group: THREE.Group,
  footprint: number,
  opts: ModelSwapOptions = {},
): Promise<void> {
  // Report into the shared boot tracker so the loading UI can wait on this
  // model. A 404/absent/corrupt model still RESOLVES (finally) — an optional
  // channel that finished; the placeholder simply stays.
  const progressId = `model:${id}`;
  bootProgress.register(progressId, PROGRESS_WEIGHTS.model);
  try {
    await loadModelInner(id, group, footprint, opts);
  } finally {
    bootProgress.resolve(progressId);
  }
}

async function loadModelInner(
  id: string,
  group: THREE.Group,
  footprint: number,
  opts: ModelSwapOptions,
): Promise<void> {
  const url = `models/${id}.glb`;
  try {
    const head = await fetch(url, { method: 'HEAD' });
    if (!head.ok) return; // absent → keep the placeholder, no error
  } catch {
    return; // network/HEAD failure → silent no-op
  }

  let gltf: { scene: THREE.Group };
  try {
    gltf = await loader.loadAsync(url);
  } catch {
    return; // corrupt/unreadable model → keep the placeholder
  }

  const model = gltf.scene;

  // Per-model yaw correction (applied first, so all measurements below see the
  // corrected facing). A model authored sideways is turned to face the camera.
  if (opts.yaw) model.rotation.y = opts.yaw;

  // Fit + ground: measure, scale so the largest horizontal dimension equals
  // the footprint, then translate so the box bottom rests on y=0, centered x/z.
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const largestHoriz = Math.max(size.x, size.z) || 1;
  const s = footprint / largestHoriz;
  model.scale.setScalar(s);

  // Recompute the box after scaling to place it accurately.
  const box2 = new THREE.Box3().setFromObject(model);
  const center = box2.getCenter(new THREE.Vector3());
  model.position.x -= center.x;
  model.position.z -= center.z;
  model.position.y -= box2.min.y;

  model.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });

  // Preserve any hotspot tag the placeholder carried (e.g. the microscope),
  // then clear the placeholder meshes and add the real model. Children the
  // caller marks with keepChild (e.g. the lamp's SpotLight + target) survive.
  const hotspot = group.children.find((c) => typeof c.userData.hotspot === 'string')?.userData
    .hotspot as string | undefined;
  for (const child of [...group.children]) {
    if (opts.keepChild?.(child)) continue;
    child.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        const m = o.material;
        if (Array.isArray(m)) m.forEach((mm) => mm.dispose());
        else m.dispose();
      }
    });
    group.remove(child);
  }
  group.add(model);
  if (hotspot) model.traverse((o) => (o.userData.hotspot = hotspot));
  opts.onSwap?.(model, group);
}
