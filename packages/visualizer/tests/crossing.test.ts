// Regression tests for the "rider hops over a line" bug. A bike must never lay
// copper across existing copper — neither another bike's trail nor a static
// board trace — regardless of step/clearance.

import { describe, expect, it } from 'bun:test';
import { Race } from '../src/sim/lightcycle';

describe('no line crossing', () => {
  it("does not jump over another bike's trail (own-trail exemption must be per-bike)", () => {
    const W = 160;
    const H = 80;
    const race = new Race(W, H, null, { step: 4, clearance: 5, traceW: 3 });

    // bike 0 lays a long horizontal trail at y=40 across the middle
    race.addCycle([10, 40], [1, 0], 0);
    race.stepAll();
    race.stepAll();

    // bike 1 descends from above, straight toward bike 0's trail at x=60
    race.addCycle([60, 8], [0, 1], 1);
    for (let t = 0; t < 20; t++) race.stepAll();

    const bike1Ys = race.cycles[1].corners.map((p) => p[1]);
    // it must stop short of bike 0's copper (centred y=40, ±traceW) — never cross it
    expect(Math.max(...bike1Ys)).toBeLessThan(37);
    expect(Math.max(...bike1Ys)).toBeGreaterThan(8); // but it did ride toward the line
  });

  it('treats its OWN older trail as a wall, but forgives the fresh tail (recency)', () => {
    const race = new Race(160, 40, null, { step: 4, clearance: 5, traceW: 3 });
    race.addCycle([8, 20], [1, 0], 0);
    race.stepAll(); // lays a long horizontal trail rightward
    const c = race.cycles[0];
    const recent = 5 + 4 + 3 + 2; // clearance + step + traceW + 2 (the fresh-tail window)
    // a point near the START of the trail is the bike's own copper but long laid:
    // it must block the bike (so it can never loop back and hop its own line).
    expect(race.blocked(16, 20, c.id, c.stampIndex, recent)).toBe(true);
    // a point just behind the head is the fresh tail — forgiven, so it can ride.
    expect(race.blocked(c.x - 4, c.y, c.id, c.stampIndex, recent)).toBe(false);
  });

  it('does not skip over a thin static line when step > clearance', () => {
    const W = 120;
    const H = 40;
    const wall = new Uint8Array(W * H);
    for (let x = 0; x < W; x++) wall[16 * W + x] = 1; // 1px-thin horizontal line at y=16

    // step 8 > clearance 3: endpoints 8px apart would straddle the thin line
    const race = new Race(W, H, wall, { step: 8, clearance: 3, traceW: 1 });
    race.addCycle([60, 4], [0, 1], 0); // heading straight down toward the line
    for (let t = 0; t < 10; t++) race.stepAll();

    const ys = race.cycles[0].corners.map((p) => p[1]);
    expect(Math.max(...ys)).toBeLessThan(16); // never crossed the thin line
  });
});
