// Occupancy-grid primitives for the light-cycle sim. Operates on flat arrays of
// length W*H. (Dilation/stamping helpers for the deferred editing tools will be
// re-added alongside the autorouter.)

import type { Mask } from './types';

// Is there a blocking obstacle within the clearance window [cx±r, cy±r]?
// - static copper (the loaded board) ALWAYS blocks.
// - dynamic copper (bike trails) blocks UNLESS it is the CURRENT bike's own
//   trail (owner === self) laid within the last `recent` px of its travel
//   (selfStamp - ostamp <= recent). That per-bike recency window forgives only
//   the tail right behind a cycle's own head — so a cycle can never ride over
//   another bike's trace, nor its OWN older trail if it loops back.
//   Returns on the first obstacle found.
export function obstacleInWindow(
  occ: Mask,
  owner: Int32Array,
  ostamp: Int32Array,
  staticOcc: Mask,
  W: number,
  H: number,
  cx: number,
  cy: number,
  r: number,
  self: number,
  selfStamp: number,
  recent: number,
): boolean {
  const x0 = Math.max(0, cx - r);
  const x1 = Math.min(W - 1, cx + r);
  const y0 = Math.max(0, cy - r);
  const y1 = Math.min(H - 1, cy + r);
  for (let yy = y0; yy <= y1; yy++) {
    const row = yy * W;
    for (let xx = x0; xx <= x1; xx++) {
      const i = row + xx;
      if (staticOcc[i]) return true;
      if (occ[i]) {
        if (owner[i] === self && selfStamp - ostamp[i] <= recent) continue; // own fresh tail
        return true; // another bike's trail, or our own older trail
      }
    }
  }
  return false;
}
