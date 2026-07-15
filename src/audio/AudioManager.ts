/**
 * ══════════════════════════════════════════════════════════════════
 * EXTENSION POINT: AUDIO
 * ══════════════════════════════════════════════════════════════════
 * All sound is procedural Web Audio (oscillators + noise + envelopes),
 * so the repo ships zero audio files. Every cue is addressed by KEY
 * NAME. To replace any cue with a real recording later:
 *
 *     audio.registerSample('correct', 'sounds/correct.mp3');
 *
 * A registered sample wins over the procedural recipe for that key —
 * nothing else changes. Keys used by the game:
 *   hover, hover_sticky, hover_document, hover_tile, hover_tube, hover_card,
 *   pickup, drop, stage, unstage, correct, wrong, stamp, ui, paper, win, lose
 * plus the looping ambient 'hum' (own start/stop, gain-managed).
 * (`hover` stays the generic fallback; the per-material hover_* cues are
 * chosen by the DragController's injected hoverCue map — see main.ts.)
 *
 * The AudioContext unlocks on the first user gesture (browser policy);
 * play() calls before that are silently dropped. Everything respects
 * the mute toggle, persisted in localStorage.
 */

import { bootProgress, PROGRESS_WEIGHTS } from '../core/progress';

type Recipe = (ctx: AudioContext, out: GainNode) => void;

const MUTE_KEY = 'desk-puzzle:muted';
/** DEV: dropped-file overrides live here (key → data URI), applied at unlock. */
const OVERRIDES_KEY = 'desk-puzzle:sound-overrides';

/** One catalogued cue: its key, a display category, and whether it loops. */
export interface CueDef {
  key: string;
  category: 'Hover' | 'Actions' | 'Feedback' | 'Ambience';
  loop?: boolean;
}

/**
 * Every cue the game addresses, grouped for the Sound Studio. Keep in sync with
 * the RECIPES map + the game's play() calls. 'hum' is the looping ambient bed.
 */
export const KNOWN_CUES: CueDef[] = [
  { key: 'hover', category: 'Hover' },
  { key: 'hover_sticky', category: 'Hover' },
  { key: 'hover_document', category: 'Hover' },
  { key: 'hover_tile', category: 'Hover' },
  { key: 'hover_tube', category: 'Hover' },
  { key: 'hover_card', category: 'Hover' },
  { key: 'pickup', category: 'Actions' },
  { key: 'drop', category: 'Actions' },
  { key: 'stage', category: 'Actions' },
  { key: 'unstage', category: 'Actions' },
  { key: 'paper', category: 'Actions' },
  { key: 'ui', category: 'Actions' },
  { key: 'sip', category: 'Actions' },
  { key: 'burp', category: 'Actions' },
  { key: 'tuck', category: 'Actions' },
  { key: 'analyzer_run', category: 'Actions' },
  { key: 'analyzer_done', category: 'Feedback' },
  { key: 'load_tick', category: 'Feedback' },
  { key: 'load_done', category: 'Feedback' },
  { key: 'correct', category: 'Feedback' },
  { key: 'wrong', category: 'Feedback' },
  { key: 'stamp', category: 'Feedback' },
  { key: 'win', category: 'Feedback' },
  { key: 'lose', category: 'Feedback' },
  { key: 'static', category: 'Feedback' },
  { key: 'hum', category: 'Ambience', loop: true },
];

/** Random helper: value ± spread (used to de-grate repeated cues). */
const vary = (value: number, spread: number) => value + (Math.random() * 2 - 1) * spread;

export class AudioManager {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private humGain: GainNode | null = null;
  private humNodes: AudioScheduledSourceNode[] = [];
  private samples = new Map<string, AudioBuffer>();
  private samplePaths = new Map<string, string>();
  private muted_: boolean;

  constructor() {
    // Sound defaults ON for first-time visitors (no stored preference → not
    // muted). Once toggled, the stored '1'/'0' is respected. Actual audio
    // starts at the first user gesture (unlock) — a browser rule.
    this.muted_ = localStorage.getItem(MUTE_KEY) === '1';
  }

  get muted(): boolean {
    return this.muted_;
  }

  /** Call from the first pointerdown/keydown — creates and resumes the context. */
  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    this.ctx = new AudioContext();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted_ ? 0 : 1;
    this.master.connect(this.ctx.destination);
    // DEV localStorage overrides take precedence over any file/manifest path —
    // merge them into the path map BEFORE loading so they win for shared keys.
    if (import.meta.env.DEV) this.mergeDevOverrides();
    this.startHum();
    // Load any samples registered before unlock (manifest + dev overrides).
    for (const [key, url] of this.samplePaths) void this.loadSample(key, url);
  }

  /** DEV: pull dropped-file overrides (key → data URI) into the path map. */
  private mergeDevOverrides(): void {
    try {
      const raw = localStorage.getItem(OVERRIDES_KEY);
      if (!raw) return;
      const map = JSON.parse(raw) as Record<string, string>;
      for (const [key, dataUri] of Object.entries(map)) this.samplePaths.set(key, dataUri);
    } catch {
      /* ignore malformed overrides */
    }
  }

  /**
   * Boot-time manifest load (all modes, prod included): fetch sounds/sounds.json
   * and register each entry so shipped files win over procedural recipes. Silent
   * and 404-tolerant — a project with no sounds/ folder just uses the recipes.
   */
  async loadManifest(base = 'sounds/'): Promise<void> {
    // The loading bar waits on the manifest FETCH (the samples themselves decode
    // lazily after the first user gesture, long past the loading screen). Resolve
    // in `finally` so a 404/offline manifest still completes the channel.
    bootProgress.register('sounds', PROGRESS_WEIGHTS.sounds);
    try {
      const res = await fetch(base + 'sounds.json');
      if (!res.ok) return;
      const map = (await res.json()) as Record<string, string>;
      for (const [key, file] of Object.entries(map)) this.registerSample(key, base + file);
    } catch {
      /* no manifest — recipes only */
    } finally {
      bootProgress.resolve('sounds');
    }
  }

  setMuted(m: boolean): void {
    this.muted_ = m;
    localStorage.setItem(MUTE_KEY, m ? '1' : '0');
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(m ? 0 : 1, this.ctx.currentTime, 0.05);
    }
  }

  toggleMuted(): boolean {
    this.setMuted(!this.muted_);
    return this.muted_;
  }

  /** Drop-in replacement point for real audio files, by cue key. */
  registerSample(key: string, url: string): void {
    this.samplePaths.set(key, url);
    if (this.ctx) void this.loadSample(key, url);
  }

  /** Remove a registered sample (Sound Studio revert) — falls back to the recipe. */
  unregisterSample(key: string): void {
    this.samples.delete(key);
    this.samplePaths.delete(key);
    if (key === 'hum') this.startHum(); // rebuild the ambient bed from the recipe
  }

  /** True when a decoded sample is registered for this cue (studio status chip). */
  hasSample(key: string): boolean {
    return this.samples.has(key);
  }

  /** DEV: the last cue key passed to play() — used by automated hover checks. */
  lastKey: string | null = null;

  play(key: string): void {
    this.lastKey = key; // recorded even if dropped (pre-unlock/muted) for tests
    if (!this.ctx || !this.master || this.muted_) return;
    // A backgrounded/regained tab can leave the context suspended even after
    // unlock — nudge it awake (async; this call may still be silent). Before the
    // FIRST user gesture there is no context at all and cues drop silently by
    // design (browser autoplay policy) — no console spam either way.
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    const sample = this.samples.get(key);
    if (sample) {
      const src = this.ctx.createBufferSource();
      src.buffer = sample;
      const g = this.ctx.createGain();
      g.gain.value = 0.9;
      src.connect(g).connect(this.master);
      src.start();
      return;
    }
    RECIPES[key]?.(this.ctx, this.master);
  }

  /**
   * Play the CRT static cue with an envelope spanning `durationSec` so the audio
   * length matches the visual burst. A registered 'static' sample plays as-is;
   * otherwise a band-passed noise burst is synthesized to the exact length.
   */
  playStatic(durationSec: number): void {
    this.lastKey = 'static';
    if (!this.ctx || !this.master || this.muted_) return;
    const sample = this.samples.get('static');
    if (sample) {
      const src = this.ctx.createBufferSource();
      src.buffer = sample;
      const g = this.ctx.createGain();
      g.gain.value = 0.9;
      src.connect(g).connect(this.master);
      src.start();
      return;
    }
    staticBurst(this.ctx, this.master, Math.max(0.06, durationSec));
  }

  /**
   * Sound Studio preview: play the CURRENT effective sound for a cue (dev
   * override → manifest sample → recipe). 'hum' rides its looping bed for ~2s;
   * 'static' plays a short burst; everything else is a one-shot play().
   */
  previewCue(key: string): void {
    if (key === 'hum') {
      this.previewHum(2);
      return;
    }
    if (key === 'static') {
      this.playStatic(0.4);
      return;
    }
    this.play(key);
  }

  /**
   * Sound Studio: briefly make the (looping) ambient hum audible for ~durationSec
   * then ease it back to its resting level. Works for both the sample-backed and
   * procedural hum, since it just rides the shared humGain.
   */
  previewHum(durationSec = 2): void {
    this.lastKey = 'hum';
    if (!this.ctx || !this.master || !this.humGain || this.muted_) return;
    const now = this.ctx.currentTime;
    this.humGain.gain.cancelScheduledValues(now);
    this.humGain.gain.setValueAtTime(0.12, now);
    this.humGain.gain.setTargetAtTime(0.02, now + durationSec, 0.5);
  }

  // ── internals ────────────────────────────────────────────────────

  private async loadSample(key: string, url: string): Promise<void> {
    if (!this.ctx) return;
    try {
      const res = await fetch(url);
      const buf = await this.ctx.decodeAudioData(await res.arrayBuffer());
      this.samples.set(key, buf);
      // A dropped/loaded hum sample rebuilds the looping bed to use it live.
      if (key === 'hum') this.startHum();
    } catch (e) {
      console.warn(`[audio] failed to load sample "${key}" from ${url}`, e);
    }
  }

  /** Stop and disconnect the current ambient bed (before a rebuild). */
  private stopHum(): void {
    for (const n of this.humNodes) {
      try {
        n.stop();
      } catch {
        /* already stopped */
      }
    }
    this.humNodes = [];
    this.humGain?.disconnect();
    this.humGain = null;
  }

  /**
   * Low ambient room hum. Uses a registered 'hum' SAMPLE (looped) when present,
   * otherwise the procedural bed: two detuned low sines + filtered noise. Safe to
   * call again to rebuild (e.g. when a hum sample drops in live).
   */
  private startHum(): void {
    if (!this.ctx || !this.master) return;
    this.stopHum();
    this.humGain = this.ctx.createGain();
    this.humGain.gain.value = 0.0;
    this.humGain.connect(this.master);
    // Fade the bed in gently so unlock isn't a click.
    this.humGain.gain.setTargetAtTime(0.02, this.ctx.currentTime + 0.3, 1.2);

    // Sample-backed hum: loop the file at the same gentle gain.
    const humSample = this.samples.get('hum');
    if (humSample) {
      const src = this.ctx.createBufferSource();
      src.buffer = humSample;
      src.loop = true;
      const g = this.ctx.createGain();
      g.gain.value = 1;
      src.connect(g).connect(this.humGain);
      src.start();
      this.humNodes.push(src);
      return;
    }

    for (const freq of [58, 61.3]) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const g = this.ctx.createGain();
      g.gain.value = 0.5;
      osc.connect(g).connect(this.humGain);
      osc.start();
      this.humNodes.push(osc);
    }
    const noise = noiseSource(this.ctx);
    noise.loop = true;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 220;
    const g = this.ctx.createGain();
    g.gain.value = 0.25;
    noise.connect(lp).connect(g).connect(this.humGain);
    noise.start();
    this.humNodes.push(noise);
  }
}

// One shared 2-second noise buffer per context.
function makeNoise(ctx: AudioContext): AudioBuffer {
  const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return buf;
}
let sharedNoise: AudioBuffer | null = null;
function noiseSource(ctx: AudioContext): AudioBufferSourceNode {
  sharedNoise ??= makeNoise(ctx);
  const src = ctx.createBufferSource();
  src.buffer = sharedNoise;
  return src;
}

/** A short enveloped oscillator blip. */
function blip(
  ctx: AudioContext,
  out: GainNode,
  opts: {
    type?: OscillatorType;
    from: number;
    to?: number;
    dur: number;
    vol: number;
    delay?: number;
  },
): void {
  const t0 = ctx.currentTime + (opts.delay ?? 0);
  const osc = ctx.createOscillator();
  osc.type = opts.type ?? 'sine';
  osc.frequency.setValueAtTime(opts.from, t0);
  if (opts.to) osc.frequency.exponentialRampToValueAtTime(opts.to, t0 + opts.dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(opts.vol, t0 + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.dur);
  osc.connect(g).connect(out);
  osc.start(t0);
  osc.stop(t0 + opts.dur + 0.05);
}

/** A filtered noise burst (thuds, stamps, shakes). */
function thud(
  ctx: AudioContext,
  out: GainNode,
  opts: { freq: number; dur: number; vol: number; delay?: number; type?: BiquadFilterType },
): void {
  const t0 = ctx.currentTime + (opts.delay ?? 0);
  const src = noiseSource(ctx);
  const filter = ctx.createBiquadFilter();
  filter.type = opts.type ?? 'lowpass';
  filter.frequency.value = opts.freq;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(opts.vol, t0 + 0.006);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.dur);
  src.connect(filter).connect(g).connect(out);
  src.start(t0);
  src.stop(t0 + opts.dur + 0.05);
}

/**
 * A band-passed noise burst whose envelope spans `dur` seconds — used for the
 * CRT static cue so its length matches the visual burst window.
 */
function staticBurst(ctx: AudioContext, out: GainNode, dur: number): void {
  const t0 = ctx.currentTime;
  const src = noiseSource(ctx);
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = vary(3000, 600);
  bp.Q.value = 0.7;
  const g = ctx.createGain();
  const peak = vary(0.12, 0.03);
  const attack = 0.02;
  const hold = Math.max(attack, dur - 0.05);
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(peak, t0 + attack);
  g.gain.setValueAtTime(peak, t0 + hold);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(bp).connect(g).connect(out);
  src.start(t0);
  src.stop(t0 + dur + 0.05);
}

/** A short band-passed noise swish (paper, cloth) — highpass into lowpass. */
function swish(
  ctx: AudioContext,
  out: GainNode,
  opts: { hp: number; lp: number; dur: number; vol: number; delay?: number },
): void {
  const t0 = ctx.currentTime + (opts.delay ?? 0);
  const src = noiseSource(ctx);
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = opts.hp;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = opts.lp;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(opts.vol, t0 + 0.012); // quick attack
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.dur);
  src.connect(hp).connect(lp).connect(g).connect(out);
  src.start(t0);
  src.stop(t0 + opts.dur + 0.05);
}

/**
 * Procedural cue recipes, by key. Hover/pickup randomize pitch and
 * volume slightly so rapid repetition doesn't grate.
 */
const RECIPES: Record<string, Recipe> = {
  // Round 24 (Utopian Scholastic): the procedural palette is brightened to a
  // marimba/xylophone voice — triangle/sine tones, quick decay, major-feeling
  // intervals — so the desk sounds cheerful and wooden, not clicky/harsh.
  hover: (ctx, out) =>
    blip(ctx, out, { from: vary(1046, 120), dur: 0.07, vol: vary(0.04, 0.01), type: 'sine' }),
  // Material-distinct hover cues, one per item style. All use vary() so
  // rapid repeats over a cluster of items don't grate.
  hover_sticky: (ctx, out) =>
    // Crisp tiny paper tick.
    swish(ctx, out, { hp: 1800, lp: 6000, dur: 0.05, vol: vary(0.05, 0.012) }),
  hover_document: (ctx, out) => {
    // Soft page rustle — shorter/quieter than the folder-open 'paper' cue.
    swish(ctx, out, { hp: 700, lp: 3500, dur: 0.09, vol: vary(0.055, 0.012) });
    swish(ctx, out, { hp: 700, lp: 3500, dur: 0.07, vol: vary(0.03, 0.008), delay: 0.03 });
  },
  hover_tile: (ctx, out) => {
    // Delicate glass ting + a faint higher partial.
    blip(ctx, out, { from: vary(2300, 200), dur: 0.09, vol: 0.035, type: 'sine' });
    blip(ctx, out, { from: 3450, dur: 0.05, vol: 0.015, type: 'sine' });
  },
  hover_tube: (ctx, out) => {
    // Duller glass clink — lower and shorter than the slides' bright ting.
    blip(ctx, out, { from: vary(1350, 120), dur: 0.06, vol: 0.03, type: 'sine' });
    blip(ctx, out, { from: 2050, dur: 0.035, vol: 0.012, type: 'sine' });
    thud(ctx, out, { freq: 3000, dur: 0.02, vol: 0.02, type: 'highpass' });
  },
  hover_card: (ctx, out) => {
    // Cardstock snap.
    swish(ctx, out, { hp: 1200, lp: 5000, dur: 0.04, vol: 0.05 });
    blip(ctx, out, { from: 900, dur: 0.03, vol: 0.02, type: 'triangle' });
  },
  pickup: (ctx, out) => {
    // Marimba major-third lift (C5→E5) + a soft woody tap.
    blip(ctx, out, { from: vary(523, 30), to: 659, dur: 0.11, vol: 0.08, type: 'triangle' });
    thud(ctx, out, { freq: 900, dur: 0.05, vol: 0.03 });
  },
  drop: (ctx, out) => {
    // Softer, woodier set-down: a muted low thud + a warm sine tap.
    thud(ctx, out, { freq: 420, dur: 0.11, vol: 0.11 });
    blip(ctx, out, { from: 330, to: 262, dur: 0.1, vol: 0.05, type: 'sine' });
  },
  stage: (ctx, out) => {
    // Bright marimba fifth (G5→C6) — a satisfying "placed" chime.
    blip(ctx, out, { from: 784, to: 1046, dur: 0.09, vol: 0.06, type: 'triangle' });
    thud(ctx, out, { freq: 700, dur: 0.05, vol: 0.05 });
  },
  unstage: (ctx, out) =>
    blip(ctx, out, { from: 587, to: 440, dur: 0.09, vol: 0.055, type: 'triangle' }),
  correct: (ctx, out) => {
    // Bright xylophone rising major arpeggio (C-E-G-C) with a sparkle top.
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) =>
      blip(ctx, out, { from: f, dur: 0.24, vol: 0.075, type: 'triangle', delay: i * 0.07 }),
    );
    blip(ctx, out, { from: 1318.5, dur: 0.2, vol: 0.04, type: 'sine', delay: 0.28 });
  },
  wrong: (ctx, out) => {
    blip(ctx, out, { from: 220, to: 165, dur: 0.28, vol: 0.09, type: 'sawtooth' });
    blip(ctx, out, { from: 233, to: 175, dur: 0.28, vol: 0.05, type: 'sawtooth' });
  },
  stamp: (ctx, out) => {
    thud(ctx, out, { freq: 350, dur: 0.14, vol: 0.28 });
    blip(ctx, out, { from: 130, to: 70, dur: 0.16, vol: 0.14, type: 'sine' });
  },
  ui: (ctx, out) => blip(ctx, out, { from: 880, dur: 0.05, vol: 0.045, type: 'triangle' }),
  // Round 24 interactables. sip: a short gulpy double-glug (descending sines +
  // a soft liquid swish). burp: a comedic low descending wobble. tuck: a soft
  // whoosh + a wooden drawer thock.
  sip: (ctx, out) => {
    blip(ctx, out, { from: vary(340, 30), to: 190, dur: 0.09, vol: 0.09, type: 'sine' });
    blip(ctx, out, { from: vary(300, 30), to: 160, dur: 0.1, vol: 0.07, type: 'sine', delay: 0.11 });
    swish(ctx, out, { hp: 300, lp: 1600, dur: 0.16, vol: 0.03, delay: 0.02 });
  },
  burp: (ctx, out) => {
    blip(ctx, out, { from: 150, to: 68, dur: 0.32, vol: 0.1, type: 'sawtooth' });
    blip(ctx, out, { from: 122, to: 60, dur: 0.3, vol: 0.06, type: 'square', delay: 0.04 });
    thud(ctx, out, { freq: 260, dur: 0.28, vol: 0.05 });
  },
  tuck: (ctx, out) => {
    swish(ctx, out, { hp: 500, lp: 2800, dur: 0.18, vol: 0.09 });
    thud(ctx, out, { freq: 480, dur: 0.08, vol: 0.09, delay: 0.16 });
    blip(ctx, out, { from: 220, to: 170, dur: 0.07, vol: 0.04, type: 'sine', delay: 0.16 });
  },
  // The analyzer's ~2s processing whirr: a low motorized drone + a few soft
  // mechanical ticks over its length (matches the 2.0s LED-blink window).
  analyzer_run: (ctx, out) => {
    blip(ctx, out, { from: 118, to: 150, dur: 1.9, vol: 0.05, type: 'sawtooth' });
    blip(ctx, out, { from: 61, to: 74, dur: 1.9, vol: 0.035, type: 'sine' });
    for (let i = 0; i < 6; i++) {
      thud(ctx, out, { freq: 2600, dur: 0.03, vol: 0.03, type: 'highpass', delay: 0.18 + i * 0.3 });
    }
  },
  // Completion chirp: a quick bright rising two-note ping.
  analyzer_done: (ctx, out) => {
    blip(ctx, out, { from: 880, to: 1320, dur: 0.12, vol: 0.08, type: 'sine' });
    blip(ctx, out, { from: 1320, dur: 0.16, vol: 0.06, type: 'sine', delay: 0.1 });
  },
  // Loading-screen segment tick: a cheerful little marimba blip, pitch-varied
  // per repeat so consecutive task lines don't grate. (Gesture-gated.)
  load_tick: (ctx, out) =>
    blip(ctx, out, { from: vary(880, 80), dur: 0.06, vol: vary(0.035, 0.008), type: 'triangle' }),
  // Cheerful completion chime when the bar fills — a bright rising major third.
  load_done: (ctx, out) => {
    blip(ctx, out, { from: 659.25, dur: 0.18, vol: 0.06, type: 'triangle' });
    blip(ctx, out, { from: 987.77, dur: 0.28, vol: 0.055, type: 'sine', delay: 0.1 });
  },
  // CRT static burst for camera zoom transitions — a GENTLER band-passed hiss
  // (Round 24: softened), varied each call so no two zooms sound identical.
  static: (ctx, out) => {
    swish(ctx, out, { hp: vary(1600, 300), lp: vary(5600, 800), dur: vary(0.28, 0.06), vol: vary(0.07, 0.02) });
    swish(ctx, out, { hp: vary(2600, 400), lp: vary(7200, 800), dur: vary(0.15, 0.04), vol: vary(0.035, 0.012), delay: vary(0.08, 0.03) });
  },
  paper: (ctx, out) => {
    // A paper flip: a band-passed swish, then a fainter overlapping one.
    swish(ctx, out, { hp: 900, lp: 4200, dur: 0.16, vol: 0.14 });
    swish(ctx, out, { hp: 900, lp: 4200, dur: 0.14, vol: 0.08, delay: 0.06 });
  },
  win: (ctx, out) => {
    [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) =>
      blip(ctx, out, { from: f, dur: 0.35, vol: 0.07, type: 'triangle', delay: i * 0.1 }),
    );
  },
  lose: (ctx, out) => {
    [392, 349.23, 311.13].forEach((f, i) =>
      blip(ctx, out, { from: f, dur: 0.4, vol: 0.07, type: 'sine', delay: i * 0.16 }),
    );
  },
};
