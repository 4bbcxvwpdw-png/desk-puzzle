/**
 * ══════════════════════════════════════════════════════════════════
 * DEV TOOL: Sound Studio — replace any procedural cue with a real file
 * ══════════════════════════════════════════════════════════════════
 * Activated by opening the app with `?sounds` in a DEV build (see main.ts).
 * It lists every audio cue (grouped by category), lets you PREVIEW the current
 * effective sound, DROP a real audio file to override it (instantly live via a
 * localStorage map the AudioManager reads at unlock), and EXPORT the overrides
 * as renamed files + a `sounds.json` manifest to drop into `public/sounds/`.
 *
 * PRECEDENCE (matches AudioManager): DEV localStorage override > sounds.json
 * file > procedural recipe. At game boot, `audio.loadManifest()` registers the
 * shipped files so they win over recipes in production too.
 *
 * PRIVACY: dev-only. The whole activation in main.ts sits behind
 * `import.meta.env.DEV`, so production bundlers drop this file — it never ships.
 */
import '../ui/styles.css';
import { AudioManager, KNOWN_CUES, type CueDef } from '../audio/AudioManager';

const OVERRIDES_KEY = 'desk-puzzle:sound-overrides';
/** localStorage practical ceiling — we surface usage against this. */
const LS_LIMIT_MB = 5;
/** Per-file warning threshold. */
const FILE_WARN_BYTES = 1024 * 1024;

type Overrides = Record<string, string>;

const CATEGORY_ORDER: CueDef['category'][] = ['Hover', 'Actions', 'Feedback', 'Ambience'];

/**
 * Build the Sounds studio into `parent` (defaults to the document body). The
 * Asset Studio passes its Sounds tab panel so this becomes one tab of two; the
 * `.ss-root` still lays out `position:absolute; inset:0` inside that panel.
 */
export function startSoundStudio(parent: HTMLElement = document.body): void {
  const audio = new AudioManager();
  // Unlock on the first gesture (browser autoplay policy) + load any shipped
  // manifest so previews reflect files already committed to public/sounds/.
  const unlock = () => audio.unlock();
  addEventListener('pointerdown', unlock, { once: true });
  void audio.loadManifest();

  let overrides: Overrides = loadOverrides();
  // Register existing overrides so previews are live even before a fresh drop.
  for (const [key, dataUri] of Object.entries(overrides)) audio.registerSample(key, dataUri);

  // ── DOM ────────────────────────────────────────────────────────────
  const root = el('div', 'ss-root');
  const top = el('div', 'ss-top');
  const title = el('div', 'ss-title', 'SOUND STUDIO');
  const totals = el('div', 'ss-totals');
  const hint = el('div', 'ss-hint');
  const exportBtn = el('button', 'hud-btn primary ss-export', 'Export sounds');
  top.append(title, exportBtn, totals, hint);
  root.append(top);

  const rowRefreshers: (() => void)[] = [];

  for (const category of CATEGORY_ORDER) {
    const cues = KNOWN_CUES.filter((c) => c.category === category);
    if (cues.length === 0) continue;
    const section = el('div', 'ss-section');
    section.append(el('div', 'ss-section-head', category));
    for (const cue of cues) section.append(buildRow(cue));
    root.append(section);
  }

  parent.appendChild(root);
  refreshTotals();

  // ── row builder ────────────────────────────────────────────────────
  function buildRow(cue: CueDef): HTMLElement {
    const row = el('div', 'ss-row');
    const meta = el('div', 'ss-meta');
    const name = el('div', 'ss-name', cue.key + (cue.loop ? '  (loops)' : ''));
    const cat = el('div', 'ss-cat', cue.category);
    meta.append(name, cat);

    const play = el('button', 'hud-btn ss-play', '▶');
    play.title = 'Preview the current effective sound';
    play.addEventListener('click', () => {
      audio.unlock();
      audio.previewCue(cue.key);
    });

    const chip = el('span', 'ss-chip');
    const drop = el('label', 'ss-drop');
    drop.append(el('span', 'ss-drop-text', 'drop audio here or click to browse'));
    const fileInput = el('input', 'ss-file') as HTMLInputElement;
    fileInput.type = 'file';
    fileInput.accept = 'audio/*';
    fileInput.style.display = 'none';
    drop.append(fileInput);

    const warn = el('span', 'ss-warn');
    const revert = el('button', 'hud-btn ss-revert', '✕');
    revert.title = 'Revert to the generated sound';

    // interactions
    fileInput.addEventListener('change', () => {
      const f = fileInput.files?.[0];
      if (f) void takeFile(cue.key, f);
      fileInput.value = '';
    });
    drop.addEventListener('dragover', (e) => {
      e.preventDefault();
      drop.classList.add('drag');
    });
    drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('drag');
      const f = e.dataTransfer?.files?.[0];
      if (f) void takeFile(cue.key, f);
    });
    revert.addEventListener('click', () => revertKey(cue.key));

    row.append(meta, play, chip, drop, warn, revert);

    const refresh = (): void => {
      const custom = !!overrides[cue.key];
      chip.textContent = custom ? 'custom' : 'generated';
      chip.classList.toggle('custom', custom);
      revert.style.visibility = custom ? 'visible' : 'hidden';
      const bytes = custom ? dataUriBytes(overrides[cue.key]) : 0;
      warn.textContent = bytes > FILE_WARN_BYTES ? `⚠ ${fmtMB(bytes)} MB — large` : '';
    };
    refresh();
    rowRefreshers.push(refresh);
    row.dataset.key = cue.key;
    return row;
  }

  // ── override lifecycle ─────────────────────────────────────────────
  async function takeFile(key: string, file: File): Promise<void> {
    const dataUri = await readAsDataURL(file);
    assign(key, dataUri);
  }

  /** Core assign (also the test seam): store, persist, register live. */
  function assign(key: string, dataUri: string): void {
    overrides[key] = dataUri;
    saveOverrides(overrides);
    audio.registerSample(key, dataUri); // live — no reload
    refreshAll();
  }

  function revertKey(key: string): void {
    delete overrides[key];
    saveOverrides(overrides);
    audio.unregisterSample(key);
    refreshAll();
  }

  function refreshAll(): void {
    for (const r of rowRefreshers) r();
    refreshTotals();
  }

  function refreshTotals(): void {
    let total = 0;
    for (const v of Object.values(overrides)) total += dataUriBytes(v);
    totals.textContent = `total ${fmtMB(total)} MB / ~${LS_LIMIT_MB} MB`;
    totals.classList.toggle('over', total > LS_LIMIT_MB * 1024 * 1024);
    hint.textContent = Object.keys(overrides).length
      ? 'Export, then drop the files into public/sounds/ and commit.'
      : 'Drop a real audio file onto any cue to override its generated sound.';
  }

  // ── export ─────────────────────────────────────────────────────────
  /** Build the manifest + trigger a download per overridden file. Returns the
   *  manifest so tests can assert without intercepting the browser download. */
  function exportSounds(): { manifest: Record<string, string>; files: { name: string; bytes: number }[] } {
    const manifest: Record<string, string> = {};
    const files: { name: string; bytes: number }[] = [];
    for (const [key, dataUri] of Object.entries(overrides)) {
      const ext = extFromDataUri(dataUri);
      const fname = `${key}.${ext}`;
      manifest[key] = fname;
      files.push({ name: fname, bytes: dataUriBytes(dataUri) });
      downloadDataUri(dataUri, fname);
    }
    downloadText(JSON.stringify(manifest, null, 2), 'sounds.json');
    hint.textContent = 'Drop these into public/sounds/ and commit.';
    return { manifest, files };
  }
  exportBtn.addEventListener('click', () => exportSounds());

  // ── dev/test handle ────────────────────────────────────────────────
  (window as unknown as Record<string, unknown>).__soundStudio = {
    audio,
    overrides: () => ({ ...overrides }),
    assign,
    revert: revertKey,
    preview: (key: string) => {
      audio.unlock();
      audio.previewCue(key);
    },
    exportSounds,
    rowKeys: () => [...root.querySelectorAll('.ss-row')].map((r) => (r as HTMLElement).dataset.key),
    chipFor: (key: string) => {
      const row = root.querySelector(`.ss-row[data-key="${key}"] .ss-chip`);
      return row ? row.textContent : null;
    },
  };
}

// ── helpers ───────────────────────────────────────────────────────────

function loadOverrides(): Overrides {
  try {
    const raw = localStorage.getItem(OVERRIDES_KEY);
    return raw ? (JSON.parse(raw) as Overrides) : {};
  } catch {
    return {};
  }
}

function saveOverrides(map: Overrides): void {
  localStorage.setItem(OVERRIDES_KEY, JSON.stringify(map));
}

function readAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

/** Approximate decoded byte size of a base64 data URI. */
function dataUriBytes(dataUri: string): number {
  const i = dataUri.indexOf('base64,');
  if (i < 0) return dataUri.length;
  const b64 = dataUri.slice(i + 7);
  return Math.floor((b64.length * 3) / 4);
}

function fmtMB(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(2);
}

/** Map a data-URI mime to a file extension for export naming. */
function extFromDataUri(dataUri: string): string {
  const m = /^data:([^;,]+)/.exec(dataUri);
  const mime = m ? m[1] : '';
  const table: Record<string, string> = {
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/wave': 'wav',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/ogg': 'ogg',
    'audio/webm': 'webm',
    'audio/aac': 'aac',
    'audio/flac': 'flac',
  };
  return table[mime] ?? 'bin';
}

function downloadDataUri(dataUri: string, filename: string): void {
  const a = document.createElement('a');
  a.href = dataUri;
  a.download = filename;
  a.click();
}

function downloadText(text: string, filename: string): void {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}
