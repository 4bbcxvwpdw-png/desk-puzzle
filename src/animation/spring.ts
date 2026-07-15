/**
 * ══════════════════════════════════════════════════════════════════
 * EXTENSION POINT: ANIMATION — springs
 * ══════════════════════════════════════════════════════════════════
 * Every motion in the game runs through these damped springs — nothing
 * is ever a linear tween. Tune feel globally via the presets below, or
 * per-object by passing custom stiffness/damping.
 *
 * When prefers-reduced-motion is set, springs snap instantly to their
 * targets (see reducedMotion.ts) — same code path, zero motion.
 */
import { prefersReducedMotion } from './reducedMotion';

export interface SpringConfig {
  stiffness: number; // spring constant k
  damping: number;   // damping coefficient c (critical ≈ 2 * sqrt(k))
}

/** Feel presets. `snappy` for pickups, `soft` for settles, `slow` for panels. */
export const SPRINGS = {
  snappy: { stiffness: 320, damping: 26 },
  medium: { stiffness: 170, damping: 20 },
  soft: { stiffness: 110, damping: 17 },
  slow: { stiffness: 60, damping: 13 },
} as const satisfies Record<string, SpringConfig>;

const MAX_DT = 1 / 20; // clamp huge frame gaps (tab switch) for stability

export class Spring {
  value: number;
  velocity = 0;
  target: number;
  stiffness: number;
  damping: number;

  constructor(value = 0, config: SpringConfig = SPRINGS.medium) {
    this.value = value;
    this.target = value;
    this.stiffness = config.stiffness;
    this.damping = config.damping;
  }

  setTarget(t: number): void {
    this.target = t;
    if (prefersReducedMotion()) this.snap(t);
  }

  snap(v: number): void {
    this.value = v;
    this.target = v;
    this.velocity = 0;
  }

  /** Give the spring a kick (used for shakes and impacts). */
  impulse(v: number): void {
    if (prefersReducedMotion()) return;
    this.velocity += v;
  }

  get settled(): boolean {
    return Math.abs(this.value - this.target) < 0.0005 && Math.abs(this.velocity) < 0.0005;
  }

  update(dt: number): number {
    if (this.settled) {
      this.value = this.target;
      this.velocity = 0;
      return this.value;
    }
    const step = Math.min(dt, MAX_DT);
    // Semi-implicit Euler — stable and cheap for these parameter ranges.
    const accel = this.stiffness * (this.target - this.value) - this.damping * this.velocity;
    this.velocity += accel * step;
    this.value += this.velocity * step;
    return this.value;
  }
}

/** Three independent springs — used for positions and euler rotations. */
export class Spring3 {
  x: Spring;
  y: Spring;
  z: Spring;

  constructor(x = 0, y = 0, z = 0, config: SpringConfig = SPRINGS.medium) {
    this.x = new Spring(x, config);
    this.y = new Spring(y, config);
    this.z = new Spring(z, config);
  }

  setTarget(x: number, y: number, z: number): void {
    this.x.setTarget(x);
    this.y.setTarget(y);
    this.z.setTarget(z);
  }

  snap(x: number, y: number, z: number): void {
    this.x.snap(x);
    this.y.snap(y);
    this.z.snap(z);
  }

  setConfig(c: SpringConfig): void {
    for (const s of [this.x, this.y, this.z]) {
      s.stiffness = c.stiffness;
      s.damping = c.damping;
    }
  }

  get settled(): boolean {
    return this.x.settled && this.y.settled && this.z.settled;
  }

  update(dt: number): void {
    this.x.update(dt);
    this.y.update(dt);
    this.z.update(dt);
  }
}
