/**
 * ══════════════════════════════════════════════════════════════════
 * DEV TOOL: Puzzle Creator — author a PuzzleCase without writing code
 * ══════════════════════════════════════════════════════════════════
 * Activated by opening the app with `?editor` in a DEV build (see main.ts).
 * It replaces the menu/game entirely with a full-screen DOM form for building
 * one puzzle: title/id/date, four tier-colored group cards, and sixteen item
 * editors (label, zone with live capacity, hover-bubble title/text/image, and
 * appearance color/seed). It runs the real `caseProblems` validator live, so
 * the status line always reflects a genuine load-time verdict.
 *
 * PRIVACY: this module is dev-only. The whole activation in main.ts sits behind
 * `import.meta.env.DEV`, so production bundlers drop this file — it never ships.
 *
 * WORKFLOW: author → Save Draft (autosaves too) → Test Play (opens the game at
 * `?puzzle=draft`) → Export Puzzle (`<id>.json`) + Export index.json, then drop
 * both files into `public/puzzles/` and commit to publish the week.
 *
 * The whole editor state is ONE PuzzleCase draft object. Inputs are built once
 * (so typing never loses focus) and mutate the draft in place; a light
 * `refreshDerived()` re-runs validation, the capacity strip, and the zone
 * dropdowns after every change. A full re-render happens only on New / Load.
 */
import { DESK_SET, zoneCapacities } from '../content/sceneLayout';
import {
  caseProblems,
  type PuzzleCase,
  type PuzzleItem,
  type PuzzleGroup,
  type ZoneId,
} from '../content/types';
import { DRAFT_KEY, loadIndex, loadPuzzle, type PuzzleIndex } from '../content/puzzleLoader';
import { bootGame, type GameInstance } from '../game/bootGame';
import { AudioManager } from '../audio/AudioManager';
import {
  putImage,
  getImage,
  imageSize,
  resolveImageRef,
  extForBlob,
  IDB_PREFIX,
} from '../content/imageStore';
import type { BubbleEditLayer } from './bubbleEditLayer';

/** Rough byte size above which an embedded image warns (it bloats the JSON). */
const IMAGE_WARN_BYTES = 400 * 1024;
/** IndexedDB-stored scope images warn above this (multi-MB photos are heavy). */
const SCOPE_WARN_BYTES = 4 * 1024 * 1024;

const CAPS = zoneCapacities(DESK_SET);
const ZONE_IDS = DESK_SET.zones.map((z) => z.id);

// ── small DOM helpers ────────────────────────────────────────────────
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

/** A labeled field: a caption above an input/select/textarea. */
function field(caption: string, control: HTMLElement, required = false): HTMLLabelElement {
  const wrap = el('label', 'pe-field');
  const cap = el('span', required ? 'pe-required' : '', caption);
  wrap.append(cap, control);
  return wrap;
}

function button(label: string, primary = false): HTMLButtonElement {
  return el('button', `hud-btn${primary ? ' primary' : ''} pe-btn`, label);
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function byteSize(s: string): number {
  return new Blob([s]).size;
}

/** Storage/display strategy for an imageDropField (default = data-URI embed). */
interface ImageDropOpts {
  /** Turn a dropped file into the STORED ref (e.g. an IDB `idb:` token). */
  readFile?: (file: File) => Promise<string | null>;
  /** Resolve a stored ref to a displayable thumbnail URL (default: as-is). */
  displaySrc?: (src: string) => Promise<string | null>;
  /** Info/warning line for a stored ref (default: data-URI >400 KB warning). */
  warnText?: (src: string) => Promise<string>;
  placeholder?: string;
}

/**
 * A reusable image drop field (path input + drag-drop + thumb + remove + size
 * note) — the bubble-image pattern, storage-strategy pluggable. The default
 * embeds a data URI; the microscope-image field plugs an IndexedDB strategy
 * (multi-MB photos never enter the draft JSON — see content/imageStore.ts).
 * `getSrc/setSrc/clearSrc` bind it to any field; `onChange` fires after any
 * change (autosave). Returns the wrap + a `sync()` to refresh it.
 */
function imageDropField(
  caption: string,
  getSrc: () => string | undefined,
  setSrc: (v: string) => void,
  clearSrc: () => void,
  onChange: () => void,
  opts: ImageDropOpts = {},
): { wrap: HTMLElement; sync: () => void } {
  const pathI = el('input', 'pe-input');
  pathI.type = 'text';
  pathI.placeholder = opts.placeholder ?? 'images/foo.png';
  const drop = el('div', 'pe-img-drop');
  const browseBtn = button('Browse…');
  const hiddenFile = el('input');
  hiddenFile.type = 'file';
  hiddenFile.accept = 'image/*';
  hiddenFile.style.display = 'none';
  const thumb = el('img', 'pe-thumb');
  thumb.alt = '';
  const removeBtn = el('button', 'hud-btn pe-btn', '× remove');
  const warn = el('span', 'pe-img-warn');
  const dropHint = el('span', '', 'drag an image here or');
  drop.append(thumb, dropHint, browseBtn, removeBtn, warn);

  const defaultWarn = async (src: string): Promise<string> =>
    src.startsWith('data:') && byteSize(src) > IMAGE_WARN_BYTES
      ? `⚠ ${(byteSize(src) / 1024).toFixed(0)} KB — consider a smaller image; this embeds into the puzzle JSON`
      : '';

  // Async sync (thumb + warning may resolve through IDB); a token guards
  // against a stale resolve painting over a newer state.
  let syncToken = 0;
  const sync = (): void => {
    const token = ++syncToken;
    const img = getSrc();
    const isOpaque = !!img && (img.startsWith('data:') || img.startsWith(IDB_PREFIX));
    pathI.value = img && !isOpaque ? img : '';
    if (!img) {
      thumb.removeAttribute('src');
      thumb.style.display = 'none';
      removeBtn.style.display = 'none';
      warn.textContent = '';
      return;
    }
    removeBtn.style.display = '';
    void (opts.displaySrc ?? (async (s: string) => s))(img).then((url) => {
      if (token !== syncToken) return;
      if (url) {
        thumb.src = url;
        thumb.style.display = '';
      } else {
        thumb.removeAttribute('src');
        thumb.style.display = 'none';
      }
    });
    void (opts.warnText ?? defaultWarn)(img).then((text) => {
      if (token === syncToken) warn.textContent = text;
    });
  };

  pathI.addEventListener('input', () => {
    const v = pathI.value.trim();
    if (v) setSrc(v);
    else clearSrc();
    sync();
    onChange();
  });
  const readImage = (file: File): void => {
    const read = opts.readFile
      ? opts.readFile(file)
      : new Promise<string | null>((resolve) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result));
          r.onerror = () => resolve(null);
          r.readAsDataURL(file);
        });
    void read.then((ref) => {
      if (!ref) return;
      setSrc(ref);
      sync();
      onChange();
    });
  };
  browseBtn.addEventListener('click', () => hiddenFile.click());
  hiddenFile.addEventListener('change', () => {
    const f = hiddenFile.files?.[0];
    if (f) readImage(f);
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
    if (f && f.type.startsWith('image/')) readImage(f);
  });
  removeBtn.addEventListener('click', () => {
    clearSrc();
    pathI.value = '';
    sync();
    onChange();
  });

  const capField = field(caption, pathI);
  capField.classList.add('pe-span2');
  const wrap = el('div', 'pe-span2');
  wrap.append(capField, drop, hiddenFile);
  sync();
  return { wrap, sync };
}

function download(name: string, text: string): void {
  downloadBlob(name, new Blob([text], { type: 'application/json' }));
}

function downloadBlob(name: string, blob: Blob): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ── template + distribution ──────────────────────────────────────────

/** 16 zone ids, round-robin over the scene's zones, never exceeding capacity. */
function zoneDistribution(): ZoneId[] {
  const used = new Map<ZoneId, number>(ZONE_IDS.map((z) => [z, 0]));
  const out: ZoneId[] = [];
  let i = 0;
  let guard = 0;
  while (out.length < 16 && guard++ < 1000) {
    const z = ZONE_IDS[i % ZONE_IDS.length];
    if ((used.get(z) ?? 0) < (CAPS.get(z) ?? 0)) {
      out.push(z);
      used.set(z, (used.get(z) ?? 0) + 1);
    }
    i++;
  }
  return out;
}

/** A blank, structurally valid template — invalid only for empty labels/names. */
function blankCase(): PuzzleCase {
  const zones = zoneDistribution();
  const items: PuzzleItem[] = zones.map((zone, i) => ({ id: `item-${i + 1}`, label: '', zone }));
  const groups = [1, 2, 3, 4].map((tier, gi) => ({
    id: `group-${gi + 1}`,
    name: '',
    tier: tier as 1 | 2 | 3 | 4,
    explanation: '',
    itemIds: [items[gi * 4].id, items[gi * 4 + 1].id, items[gi * 4 + 2].id, items[gi * 4 + 3].id] as [
      string,
      string,
      string,
      string,
    ],
  })) as [PuzzleGroup, PuzzleGroup, PuzzleGroup, PuzzleGroup];
  return { id: 'new-puzzle', title: 'New Puzzle', date: today(), groups, items };
}

/** Editor validity = structural problems + authoring checks (labels/names). */
function editorProblems(c: PuzzleCase): string[] {
  const problems = caseProblems(c, CAPS);
  if (!c.id.trim()) problems.push('puzzle needs an id');
  if (!c.title.trim()) problems.push('puzzle needs a title');
  c.groups.forEach((g, gi) => {
    if (!g.name.trim()) problems.push(`group ${gi + 1} needs a name`);
  });
  c.items.forEach((it) => {
    if (!it.label.trim()) problems.push(`item "${it.id}" needs a label`);
  });
  return problems;
}

/** Result of synthesizing a bootable case from a possibly-incomplete draft. */
interface Previewable {
  /** A bootable case (the original when zero patches were needed). */
  case: PuzzleCase;
  /** How many placeholder patches were applied (0 = draft was already whole). */
  fixes: number;
  /** Structural problems left AFTER synthesis (empty = boots; else unsynthesizable). */
  problems: string[];
}

/**
 * Turn ANY draft into something the live preview can boot: clone it and patch
 * the blanks with placeholders — empty labels → "(item N)", empty group names →
 * "Group A..D", empty explanations → "…", missing/duplicate ids → fresh stable
 * ids (group refs repointed), and items in a missing/unknown/over-capacity zone
 * → reassigned to the first zone with free capacity. The REAL validation is
 * unchanged and still gates export; this only makes the preview forgiving.
 *
 * Returns the ORIGINAL draft (shared identity, so live edits reflect in the
 * running game) when nothing needed patching. `problems` is non-empty only for
 * genuinely unsynthesizable states (e.g. not exactly 16 items / 4 groups, which
 * the form can't produce) — the caller shows the blocking overlay for those.
 */
function previewableCase(draft: PuzzleCase): Previewable {
  const clone = structuredClone(draft) as PuzzleCase;
  let fixes = 0;

  // 1) Item labels.
  clone.items.forEach((it, i) => {
    if (!it.label || !it.label.trim()) {
      it.label = `(item ${i + 1})`;
      fixes++;
    }
  });

  // 2) Item ids: fill missing / de-duplicate, repointing group refs.
  const seen = new Set<string>();
  clone.items.forEach((it, i) => {
    const id = (it.id ?? '').trim();
    if (!id || seen.has(id)) {
      let n = i + 1;
      let fresh = `item-${n}`;
      while (seen.has(fresh) || clone.items.some((o) => o !== it && o.id === fresh)) fresh = `item-${++n}`;
      if (id) {
        for (const g of clone.groups) {
          g.itemIds = g.itemIds.map((x) => (x === id ? fresh : x)) as [string, string, string, string];
        }
      }
      it.id = fresh;
      fixes++;
    }
    seen.add(it.id);
  });

  // 3) Group names + explanations.
  clone.groups.forEach((g, i) => {
    if (!g.name || !g.name.trim()) {
      g.name = `Group ${'ABCD'[i] ?? i + 1}`;
      fixes++;
    }
    if (!g.explanation || !g.explanation.trim()) {
      g.explanation = '…';
      fixes++;
    }
  });

  // 4) Zones: reassign missing / unknown / over-capacity to a free zone.
  //    Total scene capacity (25) exceeds 16, so a free zone always exists.
  const used = new Map<ZoneId, number>();
  for (const it of clone.items) {
    const known = ZONE_IDS.includes(it.zone);
    const room = known && (used.get(it.zone) ?? 0) < (CAPS.get(it.zone) ?? 0);
    if (!room) {
      const free = ZONE_IDS.find((z) => (used.get(z) ?? 0) < (CAPS.get(z) ?? 0));
      if (free) {
        it.zone = free;
        fixes++;
      }
    }
    used.set(it.zone, (used.get(it.zone) ?? 0) + 1);
  }

  const problems = caseProblems(clone, CAPS);
  return { case: fixes === 0 && problems.length === 0 ? draft : clone, fixes, problems };
}

// ── the editor ───────────────────────────────────────────────────────

export function startPuzzleEditor(): void {
  let state: PuzzleCase = blankCase();
  /** True once the id has been hand-edited, so title changes stop re-slugging it. */
  let idEdited = false;
  /** The registry we update on "Export index.json" (seeded from the live one). */
  let existingIndex: PuzzleIndex | null = null;
  void loadIndex().then((idx) => (existingIndex = idx));

  const root = el('div', 'pe-root');
  document.body.appendChild(root);

  // Updaters re-run by refreshDerived() (zone dropdowns rebuild live).
  const derivedUpdaters: (() => void)[] = [];
  // Per-item image UI sync, keyed by the CURRENT item id (rebuilt each render).
  const imageSyncers = new Map<string, () => void>();
  // Per-item bubble form inputs, so the show-all-bubbles edit layer can write
  // its live edits straight back into the matching form fields.
  const bubbleInputs = new Map<
    string,
    {
      titleI: HTMLInputElement;
      textI: HTMLTextAreaElement;
      widthI: HTMLInputElement;
      heightI: HTMLInputElement;
      imgHI: HTMLInputElement;
    }
  >();

  // ── collapse state (IN-MEMORY only, never saved) ───────────────────
  // Groups are keyed by index (0..3); items by id. Both start collapsed
  // (populated in render()). `*Applies` re-run a card's collapsed styling
  // after Expand/Collapse all; `headerUpdaters` refresh header labels + the
  // validity dots + counts whenever the draft changes (via refreshDerived).
  const collapsedGroups = new Set<number>();
  const collapsedItems = new Set<string>();
  const groupApplies: (() => void)[] = [];
  const itemApplies: (() => void)[] = [];
  const headerUpdaters: (() => void)[] = [];

  /** A group is valid when its name and all four of its items' labels are set. */
  function groupIsValid(group: PuzzleGroup): boolean {
    if (!group.name.trim()) return false;
    for (const id of group.itemIds) {
      const it = state.items.find((i) => i.id === id);
      if (!it || !it.label.trim()) return false;
    }
    return true;
  }

  // ── top bar (built once) ───────────────────────────────────────────
  const top = el('div', 'pe-top');

  const titleInput = el('input', 'pe-input');
  titleInput.type = 'text';
  const idInput = el('input', 'pe-input');
  idInput.type = 'text';
  const dateInput = el('input', 'pe-input');
  dateInput.type = 'date';

  titleInput.addEventListener('input', () => {
    state.title = titleInput.value;
    if (!idEdited) {
      state.id = slugify(titleInput.value);
      idInput.value = state.id;
    }
    refreshDerived();
    scheduleSave();
  });
  idInput.addEventListener('input', () => {
    idEdited = true;
    state.id = idInput.value;
    refreshDerived();
    scheduleSave();
  });
  dateInput.addEventListener('input', () => {
    state.date = dateInput.value;
    scheduleSave();
  });

  const validEl = el('div', 'pe-valid');

  const btns = el('div', 'pe-btns');
  const newBtn = button('New');
  const loadBtn = button('Load');
  const expandAllBtn = button('Expand all');
  const collapseAllBtn = button('Collapse all');
  const saveBtn = button('Save Draft');
  const testBtn = button('Test Play');
  const exportBtn = button('Export Puzzle', true);
  const exportIndexBtn = button('Export index.json');
  btns.append(newBtn, loadBtn, expandAllBtn, collapseAllBtn, saveBtn, testBtn, exportBtn, exportIndexBtn);

  expandAllBtn.addEventListener('click', () => {
    collapsedGroups.clear();
    collapsedItems.clear();
    groupApplies.forEach((f) => f());
    itemApplies.forEach((f) => f());
  });
  collapseAllBtn.addEventListener('click', () => {
    state.groups.forEach((_, gi) => collapsedGroups.add(gi));
    for (const it of state.items) collapsedItems.add(it.id);
    groupApplies.forEach((f) => f());
    itemApplies.forEach((f) => f());
  });

  top.append(
    field('Title', titleInput),
    field('Id', idInput),
    field('Date', dateInput),
    validEl,
    btns,
  );
  root.appendChild(top);

  // ── load panel (file input + paste JSON) ───────────────────────────
  const loadPanel = el('div', 'pe-load-panel hidden');
  const fileInput = el('input', 'pe-input');
  fileInput.type = 'file';
  fileInput.accept = 'application/json,.json';
  const pasteArea = el('textarea', 'pe-textarea');
  pasteArea.rows = 6;
  pasteArea.placeholder = '…or paste a puzzle JSON or index.json here';
  const loadErr = el('div', 'pe-img-warn');
  const applyPaste = button('Load pasted JSON', true);
  const cancelLoad = button('Cancel');
  const loadRow = el('div', 'pe-btns');
  loadRow.style.marginLeft = '0';
  loadRow.append(applyPaste, cancelLoad);
  loadPanel.append(
    field('Load a puzzle JSON or index.json', fileInput),
    field('Paste JSON', pasteArea),
    loadErr,
    loadRow,
  );
  root.appendChild(loadPanel);

  loadBtn.addEventListener('click', () => {
    loadErr.textContent = '';
    pasteArea.value = '';
    loadPanel.classList.toggle('hidden');
  });
  cancelLoad.addEventListener('click', () => loadPanel.classList.add('hidden'));
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        await applyLoadedText(String(reader.result));
        loadPanel.classList.add('hidden');
      } catch (err) {
        loadErr.textContent = `Could not load: ${(err as Error).message}`;
      }
    };
    reader.readAsText(file);
  });
  applyPaste.addEventListener('click', async () => {
    try {
      await applyLoadedText(pasteArea.value);
      loadPanel.classList.add('hidden');
    } catch (err) {
      loadErr.textContent = `Could not load: ${(err as Error).message}`;
    }
  });

  // ── split-screen: LEFT editor column · RIGHT live preview pane ──────
  const split = el('div', 'pe-split');
  const leftCol = el('div', 'pe-left');
  const rightPane = el('div', 'pe-right');
  split.append(leftCol, rightPane);
  root.appendChild(split);

  // ── capacity strip (built once, updated live) ──────────────────────
  const capStrip = el('div', 'pe-caps');
  const capChips = new Map<ZoneId, HTMLElement>();
  for (const z of ZONE_IDS) {
    const chip = el('div', 'pe-cap');
    capChips.set(z, chip);
    capStrip.appendChild(chip);
  }
  leftCol.appendChild(capStrip);

  // ── body (rebuilt on New/Load) ─────────────────────────────────────
  const body = el('div', 'pe-body');
  leftCol.appendChild(body);

  // ── preview toolbar + pane (right) ─────────────────────────────────
  const previewBar = el('div', 'pe-preview-bar');
  const liveWrap = el('label', 'pe-toggle');
  const liveChk = el('input');
  liveChk.type = 'checkbox';
  liveChk.checked = true;
  liveWrap.append(liveChk, document.createTextNode(' Live preview'));
  const bubblesWrap = el('label', 'pe-toggle');
  const bubblesChk = el('input');
  bubblesChk.type = 'checkbox';
  bubblesChk.disabled = true;
  bubblesWrap.append(bubblesChk, document.createTextNode(' Show all bubbles'));
  const previewNote = el('span', 'pe-preview-note', 'preview resets on each rebuild');
  previewBar.append(liveWrap, bubblesWrap, previewNote);
  rightPane.appendChild(previewBar);

  const previewPane = el('div', 'pe-preview-pane');
  const previewOverlay = el('div', 'pe-preview-overlay hidden');
  // Small notice chip shown when the preview booted with placeholder patches.
  const previewChip = el('div', 'pe-preview-chip hidden');
  previewPane.append(previewChip, previewOverlay);
  rightPane.appendChild(previewPane);

  function showPreviewChip(fixes: number): void {
    if (fixes > 0) {
      previewChip.textContent = `Previewing with ${fixes} placeholder fix${fixes === 1 ? '' : 'es'}`;
      previewChip.classList.remove('hidden');
    } else {
      previewChip.classList.add('hidden');
    }
  }
  const hidePreviewChip = (): void => previewChip.classList.add('hidden');

  // ── preview lifecycle ──────────────────────────────────────────────
  // A muted, shared AudioManager keeps the preview silent and avoids re-fetching
  // the sound manifest on every rebuild.
  const previewAudio = new AudioManager();
  previewAudio.setMuted(true);
  let previewInstance: GameInstance | null = null;
  let bubbleLayer: BubbleEditLayer | null = null;
  let livePreview = true;
  let rebuildTimer = 0;
  /** Set while the bubble-edit layer writes back, so those edits skip rebuild. */
  let suppressRebuild = false;

  function disposeBubbleLayer(): void {
    bubbleLayer?.dispose();
    bubbleLayer = null;
    bubblesChk.checked = false;
    bubblesChk.disabled = true;
  }

  function disposePreview(): void {
    disposeBubbleLayer();
    previewInstance?.dispose();
    previewInstance = null;
    (window as unknown as Record<string, unknown>).__previewGame = undefined;
    bubblesChk.disabled = true;
  }

  function showPreviewOverlay(problems: string[]): void {
    previewOverlay.replaceChildren();
    previewOverlay.append(
      el('div', 'pe-preview-overlay-title', `Fix ${problems.length} problem${problems.length === 1 ? '' : 's'} to preview`),
    );
    const list = el('ul', 'pe-preview-overlay-list');
    for (const p of problems.slice(0, 3)) list.appendChild(el('li', '', p));
    previewOverlay.appendChild(list);
    previewOverlay.classList.remove('hidden');
  }

  /** Rebuild the preview NOW (debounced by schedulePreviewRebuild). */
  function rebuildPreview(): void {
    if (!livePreview) {
      disposePreview();
      previewOverlay.classList.add('hidden');
      hidePreviewChip();
      return;
    }
    // Synthesize a bootable case from whatever the draft currently is — the
    // preview boots for essentially ANY draft (see previewableCase). The blocking
    // overlay now appears ONLY for genuinely unsynthesizable states.
    const prev = previewableCase(state);
    if (prev.problems.length > 0) {
      disposePreview();
      showPreviewOverlay(prev.problems);
      hidePreviewChip();
      return;
    }
    previewOverlay.classList.add('hidden');
    const hadBubbles = !!bubbleLayer;
    disposePreview();
    // NOTE: preview progress resets here — a fresh instance boots from the case.
    previewInstance = bootGame(previewPane, prev.case, {
      persist: false,
      crtMenu: false,
      showIntro: false,
      audio: previewAudio,
      handleName: '__previewGame',
    });
    showPreviewChip(prev.fixes);
    bubblesChk.disabled = false;
    if (hadBubbles) enableBubbleLayer();
  }

  function schedulePreviewRebuild(): void {
    if (suppressRebuild) return;
    clearTimeout(rebuildTimer);
    rebuildTimer = window.setTimeout(rebuildPreview, 700);
  }

  // ── show-all-bubbles layer ─────────────────────────────────────────
  function enableBubbleLayer(): void {
    if (bubbleLayer || !previewInstance) return;
    void import('./bubbleEditLayer').then(({ BubbleEditLayer }) => {
      if (!previewInstance) return; // torn down while importing
      bubbleLayer = new BubbleEditLayer({
        getInstance: () => previewInstance,
        getDraft: () => state,
        onField: (itemId, field, value) => applyBubbleField(itemId, field, value),
      });
      bubblesChk.checked = true;
      (window as unknown as Record<string, unknown>).__bubbleLayer = bubbleLayer;
    });
  }

  /** Bubble-layer write-back: draft + form input, autosave, NO rebuild. */
  function applyBubbleField(
    itemId: string,
    field: 'title' | 'text' | 'widthPx' | 'heightPx' | 'imageHpx',
    value: string | number | undefined,
  ): void {
    const item = state.items.find((i) => i.id === itemId);
    if (!item) return;
    const info = ensureInfo(item);
    if (value === undefined || value === '') delete (info as Record<string, unknown>)[field];
    else (info as Record<string, unknown>)[field] = value;
    pruneInfo(item);
    const inputs = bubbleInputs.get(itemId);
    if (inputs) {
      if (field === 'title') inputs.titleI.value = typeof value === 'string' ? value : '';
      else if (field === 'text') inputs.textI.value = typeof value === 'string' ? value : '';
      else if (field === 'widthPx') inputs.widthI.value = value != null ? String(value) : '';
      else if (field === 'heightPx') inputs.heightI.value = value != null ? String(value) : '';
      else if (field === 'imageHpx') inputs.imgHI.value = value != null ? String(value) : '';
    }
    suppressRebuild = true;
    scheduleSave();
    suppressRebuild = false;
  }

  /**
   * A bubble-info FORM field changed (title/text/image/width/height/imageHpx).
   * These are cosmetic to a game already on screen (it reads item.info live on
   * the next hover) and to the edit bubbles (pushed via updateFromForm), so they
   * autosave WITHOUT a preview rebuild — same no-rebuild path as the handles.
   * This is what makes the imageHpx form field live-update the bubble.
   */
  function afterBubbleFieldEdit(itemId: string): void {
    bubbleLayer?.updateFromForm(itemId);
    suppressRebuild = true;
    scheduleSave();
    suppressRebuild = false;
  }

  liveChk.addEventListener('change', () => {
    livePreview = liveChk.checked;
    rebuildPreview();
  });
  bubblesChk.addEventListener('change', () => {
    if (bubblesChk.checked) enableBubbleLayer();
    else disposeBubbleLayer();
  });

  // ── button actions ─────────────────────────────────────────────────
  newBtn.addEventListener('click', () => {
    if (!confirm('Start a new blank puzzle? Unsaved edits will be lost.')) return;
    state = blankCase();
    idEdited = false;
    render();
    scheduleSave();
  });
  saveBtn.addEventListener('click', () => {
    saveDraftNow();
    flash(saveBtn, 'Saved ✓', 'Save Draft');
  });
  testBtn.addEventListener('click', () => {
    saveDraftNow();
    window.open(`${location.pathname}?puzzle=draft`, '_blank');
  });
  exportBtn.addEventListener('click', () => {
    void exportPuzzleFiles().then(({ json, files }) => {
      download(`${state.id || 'puzzle'}.json`, json);
      for (const f of files) downloadBlob(f.name, f.blob);
      void navigator.clipboard?.writeText(json).catch(() => {});
      flash(
        exportBtn,
        files.length
          ? `✓ JSON + ${files.length} image${files.length === 1 ? '' : 's'} → puzzles/images/${state.id}/`
          : 'Copied + downloaded ✓',
        'Export Puzzle',
      );
    });
  });
  exportIndexBtn.addEventListener('click', () => {
    download('index.json', buildIndexJson());
    flash(exportIndexBtn, 'Downloaded ✓ — drop both into public/puzzles/', 'Export index.json');
  });

  // ── render (full rebuild of bound inputs) ──────────────────────────
  function render(): void {
    titleInput.value = state.title;
    idInput.value = state.id;
    dateInput.value = state.date ?? '';
    body.replaceChildren();
    derivedUpdaters.length = 0;
    imageSyncers.clear();
    bubbleInputs.clear();
    groupApplies.length = 0;
    itemApplies.length = 0;
    headerUpdaters.length = 0;
    // Every group + item starts COLLAPSED on a fresh render (New / Load).
    collapsedGroups.clear();
    collapsedItems.clear();
    state.groups.forEach((_, gi) => collapsedGroups.add(gi));
    for (const it of state.items) collapsedItems.add(it.id);
    state.groups.forEach((g, gi) => body.appendChild(groupCard(g, gi)));
    refreshDerived();
  }

  function groupCard(group: PuzzleGroup, gi: number): HTMLElement {
    const card = el('div', `pe-group tier-${group.tier}`);

    // ── persistent header (always visible; click toggles the body) ──
    const header = el('div', 'pe-group-header');
    header.setAttribute('role', 'button');
    header.tabIndex = 0;
    const chevron = el('span', 'pe-chevron');
    const nameSpan = el('span', 'pe-group-header-name');
    const tierChip = el('span', 'pe-tier-chip');
    const countSpan = el('span', 'pe-group-count');
    const dot = el('span', 'pe-valid-dot');
    header.append(chevron, nameSpan, tierChip, countSpan, dot);

    // ── collapsible body ──
    const bodyEl = el('div', 'pe-group-body');

    const nameInput = el('input', 'pe-input');
    nameInput.type = 'text';
    nameInput.value = group.name;
    nameInput.addEventListener('input', () => {
      group.name = nameInput.value;
      refreshDerived();
      scheduleSave();
    });

    const tierSelect = el('select', 'pe-select');
    for (const t of [1, 2, 3, 4]) {
      const opt = el('option', '', `Tier ${t}`);
      opt.value = String(t);
      tierSelect.appendChild(opt);
    }
    tierSelect.value = String(group.tier);
    tierSelect.addEventListener('change', () => {
      group.tier = Number(tierSelect.value) as 1 | 2 | 3 | 4;
      card.classList.remove('tier-1', 'tier-2', 'tier-3', 'tier-4');
      card.classList.add(`tier-${group.tier}`);
      refreshDerived();
      scheduleSave();
    });

    const explInput = el('input', 'pe-input');
    explInput.type = 'text';
    explInput.value = group.explanation;
    explInput.placeholder = 'Explanation shown when the group is solved';
    explInput.addEventListener('input', () => {
      group.explanation = explInput.value;
      scheduleSave();
    });

    const head = el('div', 'pe-group-head');
    head.append(field(`Group ${gi + 1} name`, nameInput, true), field('Tier', tierSelect));
    bodyEl.append(head, field('Explanation', explInput));

    group.itemIds.forEach((itemId) => {
      const item = state.items.find((it) => it.id === itemId);
      if (item) bodyEl.appendChild(itemEditor(item));
    });

    // ── collapse wiring ──
    const applyCollapsed = (): void => {
      const collapsed = collapsedGroups.has(gi);
      card.classList.toggle('collapsed', collapsed);
      chevron.textContent = collapsed ? '▸' : '▾';
      bodyEl.style.display = collapsed ? 'none' : '';
      header.setAttribute('aria-expanded', String(!collapsed));
    };
    const toggle = (): void => {
      if (collapsedGroups.has(gi)) {
        collapsedGroups.delete(gi);
        applyCollapsed();
        card.scrollIntoView({ block: 'nearest' });
      } else {
        collapsedGroups.add(gi);
        applyCollapsed();
      }
    };
    header.addEventListener('click', toggle);
    header.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle();
      }
    });
    const updateHeader = (): void => {
      nameSpan.textContent = group.name.trim() || `Group ${gi + 1}`;
      tierChip.textContent = `T${group.tier}`;
      tierChip.className = `pe-tier-chip tier-${group.tier}`;
      const filled = group.itemIds.filter(
        (id) => state.items.find((it) => it.id === id)?.label.trim(),
      ).length;
      countSpan.textContent = `${filled}/4 items`;
      const ok = groupIsValid(group);
      dot.classList.toggle('ok', ok);
      dot.classList.toggle('bad', !ok);
      dot.title = ok ? 'group complete' : 'group has empty fields';
    };
    headerUpdaters.push(updateHeader);
    groupApplies.push(applyCollapsed);
    updateHeader();
    applyCollapsed();

    card.append(header, bodyEl);
    return card;
  }

  function itemEditor(item: PuzzleItem): HTMLElement {
    const box = el('div', 'pe-item');

    // ── persistent header (chevron · label-or-(empty) · zone) ──
    const itemHeader = el('div', 'pe-item-header');
    itemHeader.setAttribute('role', 'button');
    itemHeader.tabIndex = 0;
    const itemChevron = el('span', 'pe-chevron');
    const itemLabelSpan = el('span', 'pe-item-header-label');
    const itemZoneSpan = el('span', 'pe-item-header-zone');
    itemHeader.append(itemChevron, itemLabelSpan, itemZoneSpan);

    // ── collapsible body (holds the full editor grid) ──
    const bodyEl = el('div', 'pe-item-body');

    // label (required)
    const labelInput = el('input', 'pe-input');
    labelInput.type = 'text';
    labelInput.value = item.label;
    labelInput.placeholder = 'e.g. Red';

    // zone (live capacity)
    const zoneSelect = el('select', 'pe-select');
    const renderZoneOptions = (): void => {
      const counts = new Map<ZoneId, number>();
      for (const it of state.items) counts.set(it.zone, (counts.get(it.zone) ?? 0) + 1);
      zoneSelect.replaceChildren();
      for (const z of ZONE_IDS) {
        const used = counts.get(z) ?? 0;
        const cap = CAPS.get(z) ?? 0;
        const opt = el('option', '', `${z} (${used}/${cap} used)`);
        opt.value = z;
        // Disable a full zone unless it's this item's current zone.
        if (used >= cap && item.zone !== z) opt.disabled = true;
        zoneSelect.appendChild(opt);
      }
      zoneSelect.value = item.zone;
    };
    zoneSelect.addEventListener('change', () => {
      item.zone = zoneSelect.value as ZoneId;
      refreshDerived();
      scheduleSave();
    });
    derivedUpdaters.push(renderZoneOptions);

    // bubble info: title + text
    const titleI = el('input', 'pe-input');
    titleI.type = 'text';
    titleI.value = item.info?.title ?? '';
    titleI.placeholder = item.label || 'title (defaults to label)';
    titleI.addEventListener('input', () => {
      ensureInfo(item).title = titleI.value || undefined;
      pruneInfo(item);
      afterBubbleFieldEdit(item.id);
    });

    const textI = el('textarea', 'pe-textarea');
    textI.rows = 2;
    textI.value = item.info?.text ?? '';
    textI.placeholder = 'optional fact / hint';
    textI.addEventListener('input', () => {
      ensureInfo(item).text = textI.value || undefined;
      pruneInfo(item);
      afterBubbleFieldEdit(item.id);
    });

    labelInput.addEventListener('input', () => {
      item.label = labelInput.value;
      titleI.placeholder = item.label || 'title (defaults to label)';
      refreshDerived();
      scheduleSave();
    });

    // image: path input + drop zone + thumbnail + remove + size warning
    const pathI = el('input', 'pe-input');
    pathI.type = 'text';
    pathI.placeholder = 'images/foo.png';
    const drop = el('div', 'pe-img-drop');
    const browseBtn = button('Browse…');
    const hiddenFile = el('input');
    hiddenFile.type = 'file';
    hiddenFile.accept = 'image/*';
    hiddenFile.style.display = 'none';
    const thumb = el('img', 'pe-thumb');
    thumb.alt = '';
    const removeBtn = el('button', 'hud-btn pe-btn', '× remove');
    const warn = el('span', 'pe-img-warn');
    const dropHint = el('span', '', 'drag an image here or');
    drop.append(thumb, dropHint, browseBtn, removeBtn, warn);

    const syncImage = (): void => {
      const img = item.info?.image;
      const isData = !!img && img.startsWith('data:');
      pathI.value = img && !isData ? img : '';
      if (img) {
        thumb.src = img;
        thumb.style.display = '';
        removeBtn.style.display = '';
      } else {
        thumb.removeAttribute('src');
        thumb.style.display = 'none';
        removeBtn.style.display = 'none';
      }
      if (isData && byteSize(img!) > IMAGE_WARN_BYTES) {
        warn.textContent = `⚠ ${(byteSize(img!) / 1024).toFixed(0)} KB — consider a smaller image; this embeds into the puzzle JSON`;
      } else {
        warn.textContent = '';
      }
    };
    imageSyncers.set(item.id, syncImage);

    pathI.addEventListener('input', () => {
      const v = pathI.value.trim();
      if (v) ensureInfo(item).image = v;
      else if (item.info) delete item.info.image;
      pruneInfo(item);
      syncImage();
      afterBubbleFieldEdit(item.id);
    });
    const readImage = (file: File): void => {
      const r = new FileReader();
      r.onload = () => {
        ensureInfo(item).image = String(r.result);
        syncImage();
        afterBubbleFieldEdit(item.id);
      };
      r.readAsDataURL(file);
    };
    browseBtn.addEventListener('click', () => hiddenFile.click());
    hiddenFile.addEventListener('change', () => {
      const f = hiddenFile.files?.[0];
      if (f) readImage(f);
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
      if (f && f.type.startsWith('image/')) readImage(f);
    });
    removeBtn.addEventListener('click', () => {
      if (item.info) delete item.info.image;
      pruneInfo(item);
      pathI.value = '';
      syncImage();
      afterBubbleFieldEdit(item.id);
    });

    // bubble sizing overrides: width + height + image height (px). Blank = default.
    const widthI = el('input', 'pe-input pe-num');
    widthI.type = 'number';
    widthI.min = '120';
    widthI.placeholder = 'default';
    widthI.title = 'Bubble max width. IGNORED when a Bubble image is set — an image bubble sizes to its image.';
    widthI.value = item.info?.widthPx != null ? String(item.info.widthPx) : '';
    const heightI = el('input', 'pe-input pe-num');
    heightI.type = 'number';
    heightI.min = '60';
    heightI.max = '500';
    heightI.placeholder = 'default';
    heightI.value = item.info?.heightPx != null ? String(item.info.heightPx) : '';
    const imgHI = el('input', 'pe-input pe-num');
    imgHI.type = 'number';
    imgHI.min = '60';
    imgHI.max = '900';
    imgHI.placeholder = 'default';
    imgHI.title = 'Image height (px), 60–900. With a Bubble image this is the image’s true rendered height; the bubble wraps it.';
    imgHI.value = item.info?.imageHpx != null ? String(item.info.imageHpx) : '';
    widthI.addEventListener('input', () => {
      const v = widthI.value.trim();
      if (v) ensureInfo(item).widthPx = Number(v);
      else if (item.info) delete item.info.widthPx;
      pruneInfo(item);
      afterBubbleFieldEdit(item.id);
    });
    heightI.addEventListener('input', () => {
      const v = heightI.value.trim();
      // Clamp to the same 60–500 window the drag handle enforces.
      if (v) ensureInfo(item).heightPx = Math.min(500, Math.max(60, Number(v)));
      else if (item.info) delete item.info.heightPx;
      pruneInfo(item);
      afterBubbleFieldEdit(item.id);
    });
    imgHI.addEventListener('input', () => {
      const v = imgHI.value.trim();
      // Clamp to the same 60–900 window the drag handle enforces.
      if (v) ensureInfo(item).imageHpx = Math.min(900, Math.max(60, Number(v)));
      else if (item.info) delete item.info.imageHpx;
      pruneInfo(item);
      afterBubbleFieldEdit(item.id);
    });
    const sizeRow = el('div', 'pe-bubble-size');
    sizeRow.append(
      el('span', '', 'bubble width (px)'),
      widthI,
      el('span', '', 'bubble height (px)'),
      heightI,
      el('span', '', 'image height (px)'),
      imgHI,
    );

    // appearance: color + default checkbox + seed
    const colorI = el('input');
    colorI.type = 'color';
    colorI.value = item.appearance?.color ?? '#cccccc';
    const defaultBox = el('input');
    defaultBox.type = 'checkbox';
    defaultBox.checked = !item.appearance?.color;
    colorI.disabled = defaultBox.checked;
    const defaultLabel = el('label', 'pe-appear-default');
    defaultLabel.append(defaultBox, document.createTextNode(' default'));
    const seedI = el('input', 'pe-input');
    seedI.type = 'text';
    seedI.value = item.appearance?.seed ?? '';
    seedI.placeholder = item.id;
    seedI.style.width = '90px';

    colorI.addEventListener('input', () => {
      ensureAppearance(item).color = colorI.value;
      defaultBox.checked = false;
      colorI.disabled = false;
      pruneAppearance(item);
      scheduleSave();
    });
    defaultBox.addEventListener('change', () => {
      if (defaultBox.checked) {
        if (item.appearance) delete item.appearance.color;
        colorI.disabled = true;
      } else {
        ensureAppearance(item).color = colorI.value;
        colorI.disabled = false;
      }
      pruneAppearance(item);
      scheduleSave();
    });
    seedI.addEventListener('input', () => {
      if (seedI.value.trim()) ensureAppearance(item).seed = seedI.value.trim();
      else if (item.appearance) delete item.appearance.seed;
      pruneAppearance(item);
      scheduleSave();
    });

    const appear = el('div', 'pe-appear');
    appear.append(el('span', '', 'color'), colorI, defaultLabel, el('span', '', 'seed'), seedI);

    // Register the bubble form inputs so the show-all-bubbles edit layer can
    // write its in-place edits straight back into these fields.
    bubbleInputs.set(item.id, { titleI, textI, widthI, heightI, imgHI });

    // assemble
    const labelField = field('Label', labelInput, true);
    const zoneField = field('Zone', zoneSelect);
    const titleField = field('Bubble title', titleI);
    const textField = field('Bubble text', textI);
    textField.classList.add('pe-span2');
    bodyEl.append(labelField, zoneField, titleField, textField);
    const hint = el('div', 'pe-hint pe-span2', 'Simple HTML allowed: <b> <i> <u> <br> — newlines become line breaks.');
    bodyEl.append(hint);
    const imgField = field('Bubble image', pathI);
    imgField.classList.add('pe-span2');
    bodyEl.append(imgField, drop, sizeRow, appear, hiddenFile);

    // ── Microscope image (rack items) — full-color slide for the EYEPIECE
    // view. Dropped photos are stored as BLOBS in IndexedDB (`idb:` token in
    // the draft) so multi-MB slides never bloat the draft/export JSON; Export
    // rewrites them to relative `images/<puzzleId>/…` paths + real files. ──
    const scopeImg = imageDropField(
      'Microscope image (full-color slide)',
      () => item.scope?.image,
      (v) => {
        ensureScope(item).image = v;
      },
      () => {
        if (item.scope) delete (item.scope as { image?: string }).image;
        pruneScope(item);
      },
      () => afterBubbleFieldEdit(item.id),
      {
        placeholder: 'images/<puzzleId>/<file>.jpg (or drop a photo)',
        readFile: (file) => putImage(`scope-${item.id}-${Date.now().toString(36)}`, file),
        displaySrc: (src) => resolveImageRef(src),
        warnText: async (src) => {
          if (!src.startsWith(IDB_PREFIX)) return '';
          const size = await imageSize(src.slice(IDB_PREFIX.length));
          if (size == null) return '⚠ stored image missing from IndexedDB — re-drop it';
          const mb = size / (1024 * 1024);
          return mb > SCOPE_WARN_BYTES / (1024 * 1024)
            ? `⚠ ${mb.toFixed(1)} MB — heavy for a web game; consider compressing before export`
            : `${(size / 1024).toFixed(0)} KB · stored in IndexedDB, exported as a file`;
        },
      },
    );

    // ── Analyzer readout (tube items) — one line per line, up to 4 ──
    const analyzerTA = el('textarea', 'pe-textarea');
    analyzerTA.rows = 4;
    analyzerTA.placeholder = 'one readout line per row, e.g.\npH 7.35\nK+ 4.1 mmol/L';
    analyzerTA.value = (item.analyzer?.lines ?? []).join('\n');
    analyzerTA.addEventListener('input', () => {
      const lines = analyzerTA.value
        .split('\n')
        .map((s) => s.trimEnd())
        .filter((s) => s.length > 0)
        .slice(0, 4);
      (item.analyzer ??= { lines: [] }).lines = lines;
      pruneAnalyzer(item);
      afterBubbleFieldEdit(item.id);
    });
    const analyzerField = field('Analyzer readout (tube items)', analyzerTA);
    analyzerField.classList.add('pe-span2');
    bodyEl.append(analyzerField, scopeImg.wrap);

    // Zone-dependent fields, re-evaluated live when the zone changes:
    //  - analyzer readout: tube items only
    //  - microscope image: rack items only
    //  - bubble IMAGE: hidden for tubes + rack (their bubbles never carry
    //    images — tubes read via the analyzer, slides via the eyepiece). A
    //    lingering info.image on such items is stripped on save.
    const zoneVis = (): void => {
      analyzerField.style.display = item.zone === 'tubes' ? '' : 'none';
      scopeImg.wrap.style.display = item.zone === 'rack' ? '' : 'none';
      const bubbleImgAllowed = item.zone !== 'tubes' && item.zone !== 'rack';
      imgField.style.display = bubbleImgAllowed ? '' : 'none';
      drop.style.display = bubbleImgAllowed ? '' : 'none';
    };
    derivedUpdaters.push(zoneVis);
    zoneVis();

    renderZoneOptions();
    syncImage();

    // ── collapse wiring ──
    const applyCollapsed = (): void => {
      const collapsed = collapsedItems.has(item.id);
      box.classList.toggle('collapsed', collapsed);
      itemChevron.textContent = collapsed ? '▸' : '▾';
      bodyEl.style.display = collapsed ? 'none' : '';
      itemHeader.setAttribute('aria-expanded', String(!collapsed));
    };
    const toggle = (): void => {
      if (collapsedItems.has(item.id)) {
        collapsedItems.delete(item.id);
        applyCollapsed();
        box.scrollIntoView({ block: 'nearest' });
      } else {
        collapsedItems.add(item.id);
        applyCollapsed();
      }
    };
    itemHeader.addEventListener('click', toggle);
    itemHeader.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle();
      }
    });
    const updateItemHeader = (): void => {
      itemLabelSpan.textContent = item.label.trim() || '(empty)';
      itemLabelSpan.classList.toggle('empty', !item.label.trim());
      itemZoneSpan.textContent = item.zone;
    };
    headerUpdaters.push(updateItemHeader);
    itemApplies.push(applyCollapsed);
    updateItemHeader();
    applyCollapsed();

    box.append(itemHeader, bodyEl);
    return box;
  }

  // ── validation + capacity (derived) ────────────────────────────────
  function refreshDerived(): void {
    // validation
    const problems = editorProblems(state);
    if (problems.length === 0) {
      validEl.className = 'pe-valid ok';
      validEl.textContent = 'Valid ✓';
    } else {
      validEl.className = 'pe-valid bad';
      validEl.textContent = `${problems.length} problem${problems.length === 1 ? '' : 's'}:\n - ${problems.join('\n - ')}`;
    }
    // capacity strip
    const counts = new Map<ZoneId, number>();
    for (const it of state.items) counts.set(it.zone, (counts.get(it.zone) ?? 0) + 1);
    for (const z of ZONE_IDS) {
      const used = counts.get(z) ?? 0;
      const cap = CAPS.get(z) ?? 0;
      const chip = capChips.get(z)!;
      chip.textContent = `${z} ${used}/${cap}`;
      chip.classList.toggle('over', used > cap);
    }
    // zone dropdowns
    for (const u of derivedUpdaters) u();
    // collapsible-card headers (labels, tier chips, counts, validity dots)
    for (const u of headerUpdaters) u();
  }

  // ── info/appearance helpers (keep the draft JSON clean) ────────────
  function ensureInfo(item: PuzzleItem) {
    return (item.info ??= {});
  }
  function pruneInfo(item: PuzzleItem): void {
    const i = item.info;
    if (i && !i.title && !i.text && !i.image && i.widthPx == null && i.heightPx == null && i.imageHpx == null) {
      delete item.info;
    }
  }
  function ensureAppearance(item: PuzzleItem) {
    return (item.appearance ??= {});
  }
  function pruneAppearance(item: PuzzleItem): void {
    const a = item.appearance;
    if (a && !a.color && !a.seed) delete item.appearance;
  }
  function ensureScope(item: PuzzleItem) {
    return (item.scope ??= { image: '' });
  }
  function pruneScope(item: PuzzleItem): void {
    if (item.scope && !item.scope.image) delete item.scope;
  }
  function pruneAnalyzer(item: PuzzleItem): void {
    if (item.analyzer && item.analyzer.lines.length === 0) delete item.analyzer;
  }

  // ── persistence ────────────────────────────────────────────────────
  let saveTimer = 0;
  function scheduleSave(): void {
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(saveDraftNow, 300);
    // Every form edit also schedules a live-preview rebuild — EXCEPT edits that
    // originate from the bubble-edit layer (they set suppressRebuild), which are
    // applied to the running instance directly and must not rebuild it.
    schedulePreviewRebuild();
  }
  function saveDraftNow(): void {
    // Tube/rack items never carry bubble images (the field is hidden for those
    // zones) — strip any stragglers (zone changes, loaded drafts) on save.
    for (const it of state.items) {
      if ((it.zone === 'tubes' || it.zone === 'rack') && it.info?.image) {
        delete it.info.image;
        pruneInfo(it);
        imageSyncers.get(it.id)?.();
      }
    }
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(state));
    } catch {
      /* quota / private mode — draft just isn't persisted */
    }
  }

  // ── export ─────────────────────────────────────────────────────────
  function exportPuzzleJson(): string {
    return JSON.stringify(state, null, 2);
  }

  /**
   * Build the publishable export: the puzzle JSON with every `idb:` scope image
   * rewritten to a relative `images/<puzzleId>/<itemId>.<ext>` path, plus the
   * image files themselves (pulled back out of IndexedDB, named to match).
   * Drop the JSON into `public/puzzles/` and the files into
   * `public/puzzles/images/<puzzleId>/` — see public/puzzles/README.md.
   */
  async function exportPuzzleFiles(): Promise<{ json: string; files: { name: string; blob: Blob }[] }> {
    const clone = structuredClone(state) as PuzzleCase;
    const files: { name: string; blob: Blob }[] = [];
    for (const item of clone.items) {
      const ref = item.scope?.image;
      if (ref?.startsWith(IDB_PREFIX)) {
        const blob = await getImage(ref.slice(IDB_PREFIX.length));
        if (blob) {
          const name = `${item.id}.${extForBlob(blob)}`;
          item.scope!.image = `images/${clone.id}/${name}`;
          files.push({ name, blob });
        } else {
          delete item.scope; // stored blob lost — never export a dead token
        }
      }
      // Belt-and-braces: tube/rack items never export bubble images.
      if ((item.zone === 'tubes' || item.zone === 'rack') && item.info?.image) {
        delete item.info.image;
      }
    }
    return { json: JSON.stringify(clone, null, 2), files };
  }
  function buildIndexJson(): string {
    const puzzles = (existingIndex?.puzzles ?? []).filter((p) => p.id !== state.id);
    puzzles.push({ id: state.id, title: state.title, date: state.date ?? '', file: `${state.id}.json` });
    const idx: PuzzleIndex = { current: state.id, puzzles };
    return JSON.stringify(idx, null, 2);
  }

  // ── load ───────────────────────────────────────────────────────────
  function isPuzzleIndex(value: unknown): value is PuzzleIndex {
    if (!value || typeof value !== 'object') return false;
    const candidate = value as Partial<PuzzleIndex>;
    return (
      typeof candidate.current === 'string' &&
      Array.isArray(candidate.puzzles) &&
      candidate.puzzles.every(
        (entry) =>
          !!entry &&
          typeof entry.id === 'string' &&
          typeof entry.title === 'string' &&
          typeof entry.date === 'string' &&
          typeof entry.file === 'string',
      )
    );
  }

  function assertPuzzleShape(value: unknown): asserts value is PuzzleCase {
    if (!value || typeof value !== 'object') throw new Error('not a puzzle object');
    const candidate = value as Partial<PuzzleCase>;
    if (typeof candidate.id !== 'string' || typeof candidate.title !== 'string') {
      throw new Error('puzzle needs string "id" and "title" fields');
    }
    if (!Array.isArray(candidate.groups) || !Array.isArray(candidate.items)) {
      throw new Error('puzzle needs "groups" and "items" arrays');
    }
    if (
      candidate.groups.some(
        (group) =>
          !group ||
          typeof group.id !== 'string' ||
          typeof group.name !== 'string' ||
          typeof group.explanation !== 'string' ||
          !Array.isArray(group.itemIds),
      )
    ) {
      throw new Error('one or more groups are missing the editor fields');
    }
    if (
      candidate.items.some(
        (item) =>
          !item ||
          typeof item.id !== 'string' ||
          typeof item.label !== 'string' ||
          typeof item.zone !== 'string',
      )
    ) {
      throw new Error('one or more items are missing the editor fields');
    }
  }

  function applyPuzzle(value: unknown): void {
    assertPuzzleShape(value);
    state = value;
    idEdited = true;
    render();
    scheduleSave();
  }

  async function applyLoadedText(text: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('not valid JSON');
    }
    if (isPuzzleIndex(parsed)) {
      const current = parsed.puzzles.find((entry) => entry.id === parsed.current);
      if (!current) throw new Error(`index.json has no entry for current puzzle "${parsed.current}"`);
      existingIndex = parsed;
      applyPuzzle(await loadPuzzle(current));
      return;
    }
    applyPuzzle(parsed);
  }

  function flash(btn: HTMLButtonElement, msg: string, restore: string): void {
    btn.textContent = msg;
    setTimeout(() => (btn.textContent = restore), 1600);
  }

  // ── go ─────────────────────────────────────────────────────────────
  render();
  saveDraftNow();
  rebuildPreview(); // boot the preview now (or show the problem overlay)

  // DEV debug handle — lets verification drive the editor from the console.
  (window as unknown as Record<string, unknown>).__puzzleEditor = {
    getState: () => state,
    loadFromText: (t: string) => applyLoadedText(t),
    exportPuzzleJson,
    exportPuzzleFiles,
    buildIndexJson,
    problems: () => editorProblems(state),
    previewable: () => previewableCase(state),
    previewChipText: () => (previewChip.classList.contains('hidden') ? '' : previewChip.textContent ?? ''),
    embedImage: (itemId: string, dataUri: string) => {
      const item = state.items.find((it) => it.id === itemId);
      if (!item) return false;
      ensureInfo(item).image = dataUri;
      imageSyncers.get(itemId)?.();
      scheduleSave();
      return true;
    },
    // ── preview controls (verification) ──
    previewInstance: () => previewInstance,
    bubbleLayer: () => bubbleLayer,
    rebuildNow: () => rebuildPreview(),
    setLivePreview: (on: boolean) => {
      liveChk.checked = on;
      livePreview = on;
      rebuildPreview();
    },
    setShowBubbles: (on: boolean) => {
      if (on) enableBubbleLayer();
      else disposeBubbleLayer();
    },
    rootEl: root,
  };
}
