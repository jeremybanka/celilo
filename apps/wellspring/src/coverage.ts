/**
 * §2 — what the icon is allowed to claim.
 *
 * This is the requirement everything in the menu bar bends around. A quick tick
 * has not looked at transit, captive, app, resolution or fleet. If a green icon
 * meant "fine", it would be asserting five rungs it never ran — the exact
 * failure this whole tool is built against, reintroduced at the surface an
 * operator glances at most often and reads fastest.
 *
 * So there are FOUR states, not three, and `clear` and `partial` must render
 * differently. One "ok" state would make the common case a lie by omission.
 *
 * Defined once, here, so no surface derives its own — the same drift
 * `surfaces.test.ts` exists to prevent.
 */

import type { Report } from './index';

export type IconState = 'fault' | 'warn' | 'clear' | 'partial';

/**
 * How recently the full ladder must have run for a clean quick tick to count
 * as `clear` rather than `partial`.
 *
 * Ten minutes is chosen so the icon does not flicker: with a per-minute tick
 * and a full run on open, a shorter window would flip to `partial` moments
 * after you closed the menu, which reads as instability rather than as
 * information.
 *
 * ponytail: one constant. Make it configurable if a different cadence ever
 * makes it wrong.
 */
export const FULL_LADDER_FRESH_MS = 10 * 60_000;

export interface CoverageInput {
  report: Report;
  /** When the full ladder last completed, epoch ms. Null if it never has. */
  lastFullRunAt: number | null;
  nowMs: number;
  freshMs?: number;
}

/**
 * PURE — the icon state.
 *
 * A fault or a warning outranks coverage: if the cheap tier found something,
 * that is worth saying regardless of what the expensive tier has not checked.
 * Coverage only decides between the two *clean* outcomes.
 */
export function iconState({
  report,
  lastFullRunAt,
  nowMs,
  freshMs = FULL_LADDER_FRESH_MS,
}: CoverageInput): IconState {
  const live = report.findings.filter((f) => f.suppressedBy === null);
  if (live.some((f) => f.severity === 'fault')) return 'fault';
  if (live.some((f) => f.severity === 'warn')) return 'warn';

  // Clean — but clean about WHAT? A full run speaks for the whole ladder. A
  // quick run speaks for the whole ladder only if the expensive half was
  // checked recently enough to still be worth anything.
  if (report.rungsSkipped.length === 0) return 'clear';
  if (lastFullRunAt !== null && nowMs - lastFullRunAt <= freshMs) return 'clear';
  return 'partial';
}

/** PURE — a glyph per state. Distinct shapes, not only distinct colours. */
export const ICON_GLYPH: Record<IconState, string> = {
  fault: '✗',
  warn: '!',
  clear: '●',
  // Deliberately a different SHAPE from `clear`, not a different colour: an
  // operator distinguishing coverage by hue alone would be guessing in a
  // menu bar rendered light, dark, or monochrome depending on the theme.
  partial: '◐',
};

/** PURE — a one-line explanation of what the icon is claiming. */
export function coverageSummary({
  report,
  lastFullRunAt,
  nowMs,
}: Omit<CoverageInput, 'freshMs'>): string {
  if (report.rungsSkipped.length === 0) return 'full ladder — every rung evaluated';
  const age =
    lastFullRunAt === null
      ? 'the full ladder has never run'
      : `full ladder last ran ${describeAge(nowMs - lastFullRunAt)}`;
  return `${report.rungsEvaluated.length} rung(s) checked just now; ${report.rungsSkipped.length} NOT evaluated — ${age}`;
}

/** PURE — human-readable age. */
export function describeAge(ageMs: number): string {
  const minutes = Math.floor(ageMs / 60_000);
  if (minutes < 1) return 'less than a minute ago';
  if (minutes < 60) return `${minutes} minute(s) ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour(s) ago`;
  return `${Math.floor(hours / 24)} day(s) ago`;
}
