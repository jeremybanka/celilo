/**
 * A Cylon-sweep progress gauge.
 *
 * The pattern is **copied** from celilo's `FuelGauge`, not imported — same rule
 * as the TUI. What it buys is the thing a spinner does not: a bounded run whose
 * remaining budget is visible, so a slow probe reads as slow rather than as
 * hung. That distinction was reported as a bug ("this can sometimes hang"), and
 * it was not hanging.
 */

const WIDTH = 46;
const HEAD = '░▒▓█';

/**
 * PURE — one frame of the sweep.
 *
 * `tick` advances the head; it bounces at both ends rather than wrapping, which
 * reads as motion rather than as a jump.
 */
export function gaugeFrame(tick: number, width: number = WIDTH): string {
  const span = Math.max(1, width - HEAD.length);
  const cycle = span * 2;
  const at = tick % cycle;
  const position = at < span ? at : cycle - at;
  const head = at < span ? HEAD : [...HEAD].reverse().join('');
  return ('·'.repeat(position) + head + '·'.repeat(width)).slice(0, width);
}

/**
 * PURE — the progress line: what is being probed, how long it has taken, and
 * how much budget is left.
 */
export function gaugeLine(
  tick: number,
  active: readonly string[],
  elapsedMs: number,
  remainingMs: number,
): string {
  const what = active.length === 0 ? 'finishing' : active.join(', ');
  const elapsed = (elapsedMs / 1000).toFixed(0);
  const remaining = (remainingMs / 1000).toFixed(0);
  return `${gaugeFrame(tick)}  ${what} — ${elapsed}s elapsed, ${remaining}s budget left`;
}
