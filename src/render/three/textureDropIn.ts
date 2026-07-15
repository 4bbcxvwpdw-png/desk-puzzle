/**
 * ══════════════════════════════════════════════════════════════════
 * EXTENSION POINT: ASSETS — texture / normal / roughness drop-in channel
 * ══════════════════════════════════════════════════════════════════
 * Every major desk surface registers its material(s) under a stable id (see
 * DeskRefs.surfaces, built in DeskEnvironment.ts). This module paints real
 * PBR maps onto those materials — a zero-code way to skin the whole scene:
 * drop CC0 texture files + a `public/textures/textures.json` manifest and the
 * game loads them 404-tolerantly at boot. An optional HDRI drives the scene's
 * environment lighting (reflections + image-based fill).
 *
 * PRECEDENCE: DEV IndexedDB override (Asset Studio) > textures.json > the
 * procedural material color. The dev override path lives in
 * src/dev/textureStore.ts (loaded only in DEV so it never ships).
 *
 * See public/textures/README.md for the manifest format, the surface id list,
 * and where to source CC0 maps.
 */
import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import type { DeskRefs } from './DeskEnvironment';
import { bootProgress, PROGRESS_WEIGHTS } from '../../core/progress';

/** One texture-paintable surface: its id, a human label, and a sensible tiling. */
export interface TextureSurfaceDef {
  id: string;
  label: string;
  /** Default UV repeat [u, v] — bigger for large flat surfaces (desk/wall/floor). */
  defaultRepeat: [number, number];
}

/** The full registry, in a sensible display order (matches DeskRefs.surfaces ids). */
export const TEXTURE_SURFACES: TextureSurfaceDef[] = [
  { id: 'desk', label: 'Desk top', defaultRepeat: [4, 2.5] },
  { id: 'skirt', label: 'Desk skirt', defaultRepeat: [4, 1] },
  { id: 'wall', label: 'Wall', defaultRepeat: [6, 3] },
  { id: 'floor', label: 'Floor', defaultRepeat: [6, 6] },
  { id: 'cork', label: 'Corkboard', defaultRepeat: [3, 2] },
  { id: 'corkFrame', label: 'Cork frame', defaultRepeat: [2, 2] },
  { id: 'monitorShell', label: 'Monitor shell', defaultRepeat: [1, 1] },
  { id: 'keyboard', label: 'Keyboard', defaultRepeat: [2, 1] },
  { id: 'mug', label: 'Mug', defaultRepeat: [1, 1] },
  { id: 'slideBox', label: 'Slide box', defaultRepeat: [2, 1] },
  { id: 'tubeRack', label: 'Tube rack', defaultRepeat: [2, 1] },
  { id: 'microscopeBrass', label: 'Microscope', defaultRepeat: [1, 1] },
  { id: 'analyzerShell', label: 'Tube analyzer', defaultRepeat: [1, 1] },
];

/** The default repeat for a surface id (falls back to [1, 1]). */
export function defaultRepeatOf(id: string): [number, number] {
  return TEXTURE_SURFACES.find((s) => s.id === id)?.defaultRepeat ?? [1, 1];
}

/**
 * A texture set for one surface. A channel URL sets that map; `null` (or '')
 * CLEARS that channel and restores the procedural color; `undefined` leaves it
 * untouched (so a repeat-only call just re-tiles the current maps).
 */
export interface TextureSet {
  color?: string | null;
  normal?: string | null;
  roughness?: string | null;
  repeat?: [number, number];
}

const texLoader = new THREE.TextureLoader();

function loadMap(url: string, srgb: boolean, repeat: [number, number]): THREE.Texture {
  const tex = texLoader.load(url);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat[0], repeat[1]);
  tex.anisotropy = 4;
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Apply a texture set to a surface's materials. Captures each material's
 * ORIGINAL color the first time it is painted (userData.__origColor) so a
 * cleared color map can restore it. When a color map is set the material color
 * goes white so the map isn't tinted — UNLESS the material carries a
 * `userData.__mapTint` hex, which is used instead (e.g. the desk SKIRT tints
 * the shared walnut map mid-gray so it renders darker than the desk top and
 * the edge between them reads). Clearing the map restores the captured color.
 * The repeat is (re-)applied to every currently-set map so tiling edits are live.
 */
export function applyTextureSet(mats: THREE.MeshStandardMaterial[], set: TextureSet): void {
  const repeat = set.repeat ?? [1, 1];
  for (const m of mats) {
    if (m.userData.__origColor === undefined) m.userData.__origColor = m.color.getHex();

    if (set.color !== undefined) {
      if (set.color) {
        m.map?.dispose();
        m.map = loadMap(set.color, true, repeat);
        m.color.setHex((m.userData.__mapTint as number | undefined) ?? 0xffffff);
      } else {
        m.map?.dispose();
        m.map = null;
        m.color.setHex(m.userData.__origColor as number);
      }
    }
    if (set.normal !== undefined) {
      if (set.normal) {
        m.normalMap?.dispose();
        m.normalMap = loadMap(set.normal, false, repeat);
      } else {
        m.normalMap?.dispose();
        m.normalMap = null;
      }
    }
    if (set.roughness !== undefined) {
      if (set.roughness) {
        m.roughnessMap?.dispose();
        m.roughnessMap = loadMap(set.roughness, false, repeat);
      } else {
        m.roughnessMap?.dispose();
        m.roughnessMap = null;
      }
    }

    // Re-tile whatever maps are set now (covers repeat-only updates too).
    for (const map of [m.map, m.normalMap, m.roughnessMap]) {
      if (map) {
        map.wrapS = THREE.RepeatWrapping;
        map.wrapT = THREE.RepeatWrapping;
        map.repeat.set(repeat[0], repeat[1]);
        map.needsUpdate = true;
      }
    }
    m.needsUpdate = true;
  }
}

/** One surface entry in the manifest. Map paths are relative to `textures/`. */
export interface TextureManifestSurface {
  color?: string;
  normal?: string;
  roughness?: string;
  repeat?: [number, number];
}

export interface TextureManifest {
  surfaces?: Record<string, TextureManifestSurface>;
  /** Optional HDRI environment file (relative to `textures/`), e.g. "studio.hdr". */
  environment?: string;
  /** Optional scene.environmentIntensity (0..2ish). */
  environmentIntensity?: number;
}

/**
 * Load `textures/textures.json` (404-tolerant, silent) and paint each surface,
 * plus an optional HDRI environment. Call AFTER the environment is built. Async
 * pop-in is fine. Returns when done (or immediately when there is no manifest).
 */
export async function loadTextureManifest(
  refs: DeskRefs,
  scene: THREE.Scene,
  base = 'textures/',
): Promise<void> {
  // One heavy tracker item covers the whole manifest — every surface map AND the
  // HDRI environment — so the loading bar only counts textures "done" once the
  // last (slow) map + HDR have been painted. Resolves in `finally`, so a missing
  // or malformed manifest still completes the channel.
  bootProgress.register('textures', PROGRESS_WEIGHTS.textures);
  try {
    await loadTextureManifestInner(refs, scene, base);
  } finally {
    bootProgress.resolve('textures');
  }
}

async function loadTextureManifestInner(
  refs: DeskRefs,
  scene: THREE.Scene,
  base: string,
): Promise<void> {
  let manifest: TextureManifest;
  try {
    const res = await fetch(base + 'textures.json');
    if (!res.ok) return; // no manifest — procedural surfaces stay as-is
    manifest = (await res.json()) as TextureManifest;
  } catch {
    return; // offline / malformed — silent
  }

  for (const [id, entry] of Object.entries(manifest.surfaces ?? {})) {
    const mats = refs.surfaces.get(id);
    if (!mats) continue;
    applyTextureSet(mats, {
      color: entry.color ? base + entry.color : undefined,
      normal: entry.normal ? base + entry.normal : undefined,
      roughness: entry.roughness ? base + entry.roughness : undefined,
      repeat: entry.repeat ?? defaultRepeatOf(id),
    });
  }

  if (manifest.environment) {
    await applyEnvironment(scene, base + manifest.environment, manifest.environmentIntensity);
  }
}

/**
 * Load an .hdr with RGBELoader and set it as the scene environment (equirect
 * reflection mapping). Guards `environmentIntensity` for older three builds.
 * A failed load logs and leaves the scene environment untouched.
 */
export async function applyEnvironment(
  scene: THREE.Scene,
  url: string,
  intensity?: number,
): Promise<void> {
  const loader = new RGBELoader();
  try {
    const tex = await loader.loadAsync(url);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    scene.environment = tex;
    if (intensity !== undefined && 'environmentIntensity' in scene) {
      (scene as unknown as { environmentIntensity: number }).environmentIntensity = intensity;
    }
  } catch (e) {
    console.warn(`[textures] failed to load environment "${url}":`, e);
  }
}
