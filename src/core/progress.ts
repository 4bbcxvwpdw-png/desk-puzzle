/**
 * ══════════════════════════════════════════════════════════════════
 * BOOT PROGRESS — one shared asset-load tracker (Round 19)
 * ══════════════════════════════════════════════════════════════════
 * A single, dependency-free tracker every async boot loader reports into:
 * texture maps + HDRI (textureDropIn), GLB models (modelDropIn), the hallway
 * video (DeskEnvironment), the sounds manifest (AudioManager), and the
 * index/puzzle JSON (main.ts). The loading UI (a CRT phosphor screen mode, or a
 * DOM overlay for desk-pose deep links) reads `value()` and eases a bar toward
 * it — so no texture pop-in or buffering is ever visible mid-play.
 *
 * Design: a loader REGISTERS an expected item (with a rough size WEIGHT) before
 * it starts, and RESOLVES it when done — including a 404/error, since those are
 * optional channels that finished (nothing more will pop in). Progress is
 * resolved-weight / total-weight. `seal()` marks "all expected items are now
 * registered", which lets an empty tracker (nothing to load) count as complete.
 *
 * It is a module singleton on purpose (the loaders live in many files and would
 * otherwise need the tracker threaded through every signature). `beginSession()`
 * clears it for a fresh boot; there is only ever one live game per page.
 */

interface Item {
  weight: number;
  done: boolean;
}

/** Rough per-channel weights (bigger = heavier download, moves the bar more). */
export const PROGRESS_WEIGHTS = {
  textures: 4, // texture maps + the HDRI environment (the heaviest chunk)
  model: 2, // one .glb prop model
  video: 1, // the hallway loop
  sounds: 1, // the sounds manifest
  json: 0.5, // an index / puzzle JSON file (trivial)
} as const;

class ProgressTracker {
  private items = new Map<string, Item>();
  private sealed = false;
  private listeners = new Set<(v: number) => void>();

  /** Clear everything for a fresh boot (called once at the start of a session). */
  beginSession(): void {
    this.items.clear();
    this.sealed = false;
    this.emit();
  }

  /** Announce an expected item before its load starts. Re-registering is a no-op. */
  register(id: string, weight = 1): void {
    if (!this.items.has(id)) {
      this.items.set(id, { weight, done: false });
      this.emit();
    }
  }

  /** Mark an item finished (success OR 404/error — either way, done). */
  resolve(id: string): void {
    const it = this.items.get(id);
    if (it && !it.done) {
      it.done = true;
      this.emit();
    }
  }

  /** All expected registrations have now been made (see class docs). */
  seal(): void {
    this.sealed = true;
    this.emit();
  }

  /** Weighted completion fraction, 0..1. An empty *sealed* tracker reads 1. */
  value(): number {
    let total = 0;
    let done = 0;
    for (const it of this.items.values()) {
      total += it.weight;
      if (it.done) done += it.weight;
    }
    if (total === 0) return this.sealed ? 1 : 0;
    return done / total;
  }

  /** True once every registered item is done and the set has been sealed. */
  get complete(): boolean {
    return this.sealed && this.value() >= 1;
  }

  /** Subscribe to progress changes; returns an unsubscribe function. */
  onChange(cb: (v: number) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(): void {
    const v = this.value();
    for (const cb of this.listeners) cb(v);
  }

  // ── DEV / test hooks ─────────────────────────────────────────────
  /** Force every item done + seal — used by the preview to skip the real wait. */
  forceComplete(): void {
    for (const it of this.items.values()) it.done = true;
    this.sealed = true;
    this.emit();
  }

  debugState(): { size: number; sealed: boolean; value: number } {
    return { size: this.items.size, sealed: this.sealed, value: this.value() };
  }
}

/** The one shared tracker every loader reports into. */
export const bootProgress = new ProgressTracker();
