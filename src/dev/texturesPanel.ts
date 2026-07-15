/**
 * ══════════════════════════════════════════════════════════════════
 * DEV TOOL: Asset Studio — Textures tab
 * ══════════════════════════════════════════════════════════════════
 * LEFT: one row per texture-paintable surface (see TEXTURE_SURFACES), each with
 * color / normal / roughness drop slots, tiling U/V inputs, a status chip and a
 * size readout — plus an HDRI environment row at the top. RIGHT: a live game
 * preview pane (a real bootGame instance) so every drop/tiling edit shows in
 * real time on the actual materials.
 *
 * Overrides persist in IndexedDB (src/dev/textureStore.ts) and re-apply on both
 * studio load and DEV game boot. Export renames each file `<surface>.<type>.<ext>`
 * (+ `env.hdr`) and writes a `textures.json` manifest to drop into public/textures/.
 *
 * DEV-ONLY — imported by the Asset Studio, itself behind `import.meta.env.DEV`.
 */
import { bootGame, type GameInstance } from '../game/bootGame';
import { samplePuzzle } from '../content/samplePuzzle';
import { loadDraftPuzzle } from '../content/puzzleLoader';
import { AudioManager } from '../audio/AudioManager';
import type { ThreeSceneRenderer } from '../render/three/ThreeSceneRenderer';
import type { DeskRefs } from '../render/three/DeskEnvironment';
import {
  TEXTURE_SURFACES,
  applyTextureSet,
  applyEnvironment,
  defaultRepeatOf,
  type TextureManifest,
} from '../render/three/textureDropIn';
import {
  allRecords,
  putRecord,
  getRecord,
  deleteRecord,
  surfaceKey,
  ENV_KEY,
  type TexRecord,
  type TextureType,
} from './textureStore';

const CHANNELS: TextureType[] = ['color', 'normal', 'roughness'];
const ROW_WARN_BYTES = 4 * 1024 * 1024;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}

function fmtMB(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(2);
}

function extOfBlob(blob: Blob, fallback = 'bin'): string {
  const table: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/avif': 'avif',
    'image/x-hdr': 'hdr',
    'image/vnd.radiance': 'hdr',
  };
  return table[blob.type] ?? fallback;
}

async function dataUriToBlob(dataUri: string): Promise<Blob> {
  return (await fetch(dataUri)).blob();
}

export interface TexturesPanel {
  dispose(): void;
}

/** Build the Textures tab into `host`, booting a live preview instance. */
export function startTexturesPanel(host: HTMLElement): TexturesPanel {
  const root = el('div', 'tx-root');
  const left = el('div', 'tx-left');
  const right = el('div', 'tx-right');
  root.append(left, right);
  host.appendChild(root);

  // ── live preview ────────────────────────────────────────────────────
  const audio = new AudioManager();
  audio.setMuted(true);
  const puzzle = loadDraftPuzzle() ?? samplePuzzle;
  const pane = el('div', 'tx-preview-pane');
  right.appendChild(pane);
  let preview: GameInstance | null = bootGame(pane, puzzle, {
    persist: false,
    crtMenu: false,
    showIntro: false,
    audio,
    handleName: '__assetPreview',
  });

  const dev = (): { refs: DeskRefs; scene: import('three').Scene } => {
    const d = (preview!.renderer as ThreeSceneRenderer).devInternals();
    return { refs: d.refs, scene: d.scene };
  };
  const matsOf = (surface: string) => dev().refs.surfaces.get(surface) ?? null;

  // ── header ──────────────────────────────────────────────────────────
  const header = el('div', 'tx-header');
  const totals = el('div', 'tx-totals');
  const exportBtn = el('button', 'hud-btn primary tx-export', 'Export textures');
  const hint = el('div', 'tx-hint', 'Drop maps onto a surface. Export, then drop the files into public/textures/ and commit.');
  header.append(exportBtn, totals);
  left.append(header, hint);

  const rowRefreshers: (() => void)[] = [];

  // ── environment (HDRI) row ──────────────────────────────────────────
  const envRow = el('div', 'tx-row tx-env-row');
  envRow.append(el('div', 'tx-row-label', 'Environment (HDRI)'));
  const envSlot = buildEnvSlot();
  envRow.append(envSlot.wrap);
  left.append(envRow);

  // ── surface rows ────────────────────────────────────────────────────
  for (const surf of TEXTURE_SURFACES) left.append(buildSurfaceRow(surf.id, surf.label));

  exportBtn.addEventListener('click', () => void exportTextures());

  // Reflect any already-stored overrides in the row UI (the preview itself
  // applies them via the DEV boot path in ThreeSceneRenderer.mount).
  void refreshAll();

  // ── surface row builder ─────────────────────────────────────────────
  function buildSurfaceRow(surface: string, label: string): HTMLElement {
    const row = el('div', 'tx-row');
    row.dataset.surface = surface;
    const head = el('div', 'tx-row-head');
    head.append(el('div', 'tx-row-label', label));
    const chip = el('span', 'tx-chip', 'procedural');
    const size = el('span', 'tx-size', '');
    head.append(chip, size);
    row.append(head);

    const slots = el('div', 'tx-slots');
    const thumbs = new Map<TextureType, HTMLImageElement>();
    for (const type of CHANNELS) {
      const slot = buildDropSlot(
        type,
        (blob) => void assign(surface, type, blob),
        () => void revert(surface, type),
      );
      thumbs.set(type, slot.thumb);
      slots.append(slot.wrap);
    }
    row.append(slots);

    // Tiling U/V.
    const [du, dv] = defaultRepeatOf(surface);
    const tiling = el('div', 'tx-tiling');
    const uIn = numInput(du);
    const vIn = numInput(dv);
    tiling.append(el('span', '', 'tile U'), uIn, el('span', '', 'V'), vIn);
    const applyRepeat = (): void => {
      const mats = matsOf(surface);
      const repeat: [number, number] = [Number(uIn.value) || 1, Number(vIn.value) || 1];
      if (mats) applyTextureSet(mats, { repeat });
      // Persist the new repeat onto any existing channel records.
      void CHANNELS.forEach(async (type) => {
        const rec = await getRecord(surfaceKey(surface, type));
        if (rec) await putRecord(surfaceKey(surface, type), { ...rec, repeat });
      });
    };
    uIn.addEventListener('input', applyRepeat);
    vIn.addEventListener('input', applyRepeat);
    row.append(tiling);

    const refresh = async (): Promise<void> => {
      let bytes = 0;
      let custom = false;
      for (const type of CHANNELS) {
        const rec = await getRecord(surfaceKey(surface, type));
        const thumb = thumbs.get(type)!;
        if (rec) {
          custom = true;
          bytes += rec.blob.size;
          thumb.src = URL.createObjectURL(rec.blob);
          thumb.style.display = '';
          if (rec.repeat) {
            uIn.value = String(rec.repeat[0]);
            vIn.value = String(rec.repeat[1]);
          }
        } else {
          thumb.removeAttribute('src');
          thumb.style.display = 'none';
        }
        thumb.closest('.tx-slot')?.classList.toggle('has', !!rec);
      }
      chip.textContent = custom ? 'custom' : 'procedural';
      chip.classList.toggle('custom', custom);
      size.textContent = bytes ? `${fmtMB(bytes)} MB` : '';
      row.classList.toggle('over', bytes > ROW_WARN_BYTES);
      size.title = bytes > ROW_WARN_BYTES ? 'consider 1–2K JPGs' : '';
    };
    rowRefreshers.push(() => void refresh());
    return row;
  }

  // ── environment slot builder ────────────────────────────────────────
  function buildEnvSlot(): { wrap: HTMLElement; refresh: () => void } {
    const wrap = el('div', 'tx-env');
    const slot = buildDropSlot('color', (blob) => void assignEnv(blob), () => void revertEnv(), '.hdr');
    slot.wrap.querySelector('.tx-slot-text')!.textContent = 'drop .hdr';
    const intensity = el('input', 'tx-intensity') as HTMLInputElement;
    intensity.type = 'range';
    intensity.min = '0';
    intensity.max = '2';
    intensity.step = '0.05';
    intensity.value = '1';
    intensity.title = 'environment intensity';
    intensity.addEventListener('input', () => {
      const { scene } = dev();
      if ('environmentIntensity' in scene) {
        (scene as unknown as { environmentIntensity: number }).environmentIntensity = Number(intensity.value);
      }
      void (async () => {
        const rec = await getRecord(ENV_KEY);
        if (rec) await putRecord(ENV_KEY, { ...rec, intensity: Number(intensity.value) });
      })();
    });
    wrap.append(slot.wrap, el('span', '', 'intensity'), intensity);
    const refresh = async (): Promise<void> => {
      const rec = await getRecord(ENV_KEY);
      slot.thumb.style.display = 'none'; // HDR has no cheap thumbnail
      slot.wrap.querySelector('.tx-slot')?.classList.toggle('has', !!rec);
      if (rec?.intensity !== undefined) intensity.value = String(rec.intensity);
    };
    rowRefreshers.push(() => void refresh());
    return { wrap, refresh: () => void refresh() };
  }

  // ── a single drop slot ──────────────────────────────────────────────
  function buildDropSlot(
    type: TextureType,
    onFile: (blob: Blob) => void,
    onClear: () => void,
    accept = 'image/*',
  ): { wrap: HTMLElement; thumb: HTMLImageElement } {
    const wrap = el('div', 'tx-slot-wrap');
    const slot = el('label', 'tx-slot');
    slot.append(el('span', 'tx-slot-text', type));
    const thumb = el('img', 'tx-thumb');
    thumb.style.display = 'none';
    slot.append(thumb);
    const file = el('input') as HTMLInputElement;
    file.type = 'file';
    file.accept = accept;
    file.style.display = 'none';
    slot.append(file);
    const clear = el('button', 'tx-clear', '✕');
    clear.title = 'clear';
    wrap.append(slot, clear);

    file.addEventListener('change', () => {
      const f = file.files?.[0];
      if (f) onFile(f);
      file.value = '';
    });
    slot.addEventListener('dragover', (e) => {
      e.preventDefault();
      slot.classList.add('drag');
    });
    slot.addEventListener('dragleave', () => slot.classList.remove('drag'));
    slot.addEventListener('drop', (e) => {
      e.preventDefault();
      slot.classList.remove('drag');
      const f = e.dataTransfer?.files?.[0];
      if (f) onFile(f);
    });
    clear.addEventListener('click', (e) => {
      e.preventDefault();
      onClear();
    });
    return { wrap, thumb };
  }

  function numInput(v: number): HTMLInputElement {
    const i = el('input', 'tx-num') as HTMLInputElement;
    i.type = 'number';
    i.step = '0.5';
    i.min = '0.1';
    i.value = String(v);
    return i;
  }

  // ── override lifecycle ──────────────────────────────────────────────
  async function assign(surface: string, type: TextureType, blob: Blob): Promise<void> {
    const repeat = defaultRepeatOf(surface);
    const existing = await getRecord(surfaceKey(surface, 'color')).catch(() => undefined);
    const rep = existing?.repeat ?? repeat;
    await putRecord(surfaceKey(surface, type), { blob, repeat: rep });
    const mats = matsOf(surface);
    if (mats) applyTextureSet(mats, { [type]: URL.createObjectURL(blob), repeat: rep });
    await refreshAll();
  }

  async function revert(surface: string, type: TextureType): Promise<void> {
    await deleteRecord(surfaceKey(surface, type));
    const mats = matsOf(surface);
    if (mats) applyTextureSet(mats, { [type]: null });
    await refreshAll();
  }

  async function assignEnv(blob: Blob): Promise<void> {
    await putRecord(ENV_KEY, { blob, intensity: 1 });
    const { scene } = dev();
    await applyEnvironment(scene, URL.createObjectURL(blob), 1);
    await refreshAll();
  }

  async function revertEnv(): Promise<void> {
    await deleteRecord(ENV_KEY);
    const { scene } = dev();
    scene.environment = null;
    await refreshAll();
  }

  async function refreshAll(): Promise<void> {
    rowRefreshers.forEach((r) => r());
    let total = 0;
    const recs = await allRecords().catch(() => new Map<string, TexRecord>());
    for (const r of recs.values()) total += r.blob.size;
    totals.textContent = recs.size ? `total ${fmtMB(total)} MB` : 'no custom textures yet';
  }

  // ── export ──────────────────────────────────────────────────────────
  async function buildManifest(): Promise<{ manifest: TextureManifest; files: { name: string; blob: Blob }[] }> {
    const recs = await allRecords().catch(() => new Map<string, TexRecord>());
    const surfaces: NonNullable<TextureManifest['surfaces']> = {};
    const files: { name: string; blob: Blob }[] = [];
    for (const surf of TEXTURE_SURFACES) {
      const entry: Record<string, unknown> = {};
      let has = false;
      for (const type of CHANNELS) {
        const rec = recs.get(surfaceKey(surf.id, type));
        if (!rec) continue;
        has = true;
        const name = `${surf.id}.${type}.${extOfBlob(rec.blob)}`;
        entry[type] = name;
        files.push({ name, blob: rec.blob });
        if (rec.repeat) entry.repeat = rec.repeat;
      }
      if (has) surfaces[surf.id] = entry as NonNullable<TextureManifest['surfaces']>[string];
    }
    const manifest: TextureManifest = { surfaces };
    const env = recs.get(ENV_KEY);
    if (env) {
      manifest.environment = 'env.hdr';
      if (env.intensity !== undefined) manifest.environmentIntensity = env.intensity;
      files.push({ name: 'env.hdr', blob: env.blob });
    }
    return { manifest, files };
  }

  async function exportTextures(): Promise<TextureManifest> {
    const { manifest, files } = await buildManifest();
    for (const f of files) downloadBlob(f.blob, f.name);
    downloadBlob(new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }), 'textures.json');
    hint.textContent = 'Drop these into public/textures/ and commit.';
    return manifest;
  }

  function downloadBlob(blob: Blob, name: string): void {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // ── dev/test handle ─────────────────────────────────────────────────
  (window as unknown as Record<string, unknown>).__texturesPanel = {
    preview: () => preview,
    refs: () => dev().refs,
    scene: () => dev().scene,
    matsOf,
    assignFromDataUri: async (surface: string, type: TextureType, dataUri: string) =>
      assign(surface, type, await dataUriToBlob(dataUri)),
    revert,
    setRepeat: (surface: string, u: number, v: number) => {
      const mats = matsOf(surface);
      if (mats) applyTextureSet(mats, { repeat: [u, v] });
    },
    assignEnvFromDataUri: async (dataUri: string) => assignEnv(await dataUriToBlob(dataUri)),
    revertEnv,
    records: async () => [...(await allRecords()).keys()],
    exportManifest: async () => (await buildManifest()).manifest,
  };

  return {
    dispose(): void {
      preview?.dispose();
      preview = null;
      root.remove();
      delete (window as unknown as Record<string, unknown>).__texturesPanel;
    },
  };
}
