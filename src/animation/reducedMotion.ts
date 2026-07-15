/**
 * prefers-reduced-motion, checked live (users can flip it mid-session).
 * When true: springs snap, camera parallax stops, idle loops (screen
 * flicker, pulses) are disabled. Checked at the source (Spring) so no
 * caller can forget it.
 */
let query: MediaQueryList | null = null;

export function prefersReducedMotion(): boolean {
  if (typeof matchMedia === 'undefined') return false;
  if (!query) query = matchMedia('(prefers-reduced-motion: reduce)');
  return query.matches;
}
