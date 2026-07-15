/** Minimal typed event emitter — no dependencies, no magic. */
export class Emitter<T extends Record<string, unknown>> {
  private listeners = new Map<keyof T, Set<(payload: never) => void>>();

  on<K extends keyof T>(event: K, fn: (payload: T[K]) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(fn as (payload: never) => void);
    return () => set!.delete(fn as (payload: never) => void);
  }

  emit<K extends keyof T>(event: K, payload: T[K]): void {
    this.listeners.get(event)?.forEach((fn) => (fn as (p: T[K]) => void)(payload));
  }
}
