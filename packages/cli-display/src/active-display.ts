import type { ProgressDisplay } from './progress-display';

/**
 * Singleton pointer to the currently-active ProgressDisplay.
 *
 * Long-running operations (e.g. `celilo module deploy`) construct a
 * ProgressDisplay, call setActiveDisplay() at entry, and clear it in a
 * finally{}. While set, every component along the call chain — the
 * log helpers, FuelGauge, hook loggers, capability functions, even module
 * code running in-process via `await import` — can route its output
 * through the same display by calling getActiveDisplay() and using
 * subEvent / instantEvent / startStep on the returned instance.
 *
 * The singleton lives in @celilo/cli-display so both the celilo CLI
 * and modules (which only depend on @celilo/capabilities) can share
 * the same pointer — without it, in-process module code has no way to
 * reach the display and its output leaks raw to the parent terminal.
 */
let activeDisplay: ProgressDisplay | null = null;

export function setActiveDisplay(display: ProgressDisplay | null): void {
  activeDisplay = display;
}

export function getActiveDisplay(): ProgressDisplay | null {
  return activeDisplay;
}
