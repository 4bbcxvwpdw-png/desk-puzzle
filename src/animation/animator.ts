/**
 * Frame-update registry. The renderer drives it once per rendered frame
 * (single rAF loop for the whole app — no competing timers).
 * A tick callback returning `false` removes itself.
 */
export type Tick = (dt: number, time: number) => void | boolean;

export class Animator {
  private ticks = new Set<Tick>();

  add(tick: Tick): () => void {
    this.ticks.add(tick);
    return () => this.ticks.delete(tick);
  }

  /** Run `tick` for `duration` seconds with progress 0→1, then stop. */
  timed(duration: number, tick: (progress: number) => void): void {
    let elapsed = 0;
    this.add((dt) => {
      elapsed += dt;
      const p = Math.min(1, elapsed / duration);
      tick(p);
      return p < 1 ? undefined : false;
    });
  }

  update(dt: number, time: number): void {
    for (const tick of this.ticks) {
      if (tick(dt, time) === false) this.ticks.delete(tick);
    }
  }
}
