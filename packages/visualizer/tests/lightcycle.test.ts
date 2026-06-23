import { describe, expect, it } from 'bun:test';
import { coreMask } from '../src/core/image';
import { Race } from '../src/sim/lightcycle';
import { runRace } from '../src/sim/runner';
import { makeSyntheticBoard } from './helpers';

const OPTS = {
  n: 8,
  seed: 13,
  clearance: 5,
  maxSteps: 200,
  respawns: 10,
  startMode: 'edges' as const,
};

// a single conservative cycle on a blank board, heading d from pos.
function soloRace(
  W: number,
  H: number,
  occ: Uint8Array | null,
  pos: [number, number],
  d: [number, number],
) {
  const race = new Race(W, H, occ, { step: 1, clearance: 5, traceW: 3 });
  race.addCycle(pos, d, 0);
  return race;
}

describe('lightcycle', () => {
  it('is deterministic for a fixed seed (corners + occupancy identical)', () => {
    const a = runRace(makeSyntheticBoard(96, 96), OPTS);
    const b = runRace(makeSyntheticBoard(96, 96), OPTS);
    expect(a.cycles).toBe(b.cycles);
    expect(a.race.occ).toEqual(b.race.occ);
    expect(a.race.cycles.map((c) => c.corners)).toEqual(b.race.cycles.map((c) => c.corners));
    expect(a.race.events.length).toBe(b.race.events.length);
  });

  it('never lays copper over pre-existing copper (occupancy invariant)', () => {
    const board = makeSyntheticBoard(96, 96);
    for (let x = 10; x < 86; x++)
      for (let dy = -1; dy <= 1; dy++) {
        board.data[((48 + dy) * 96 + x) * 4 + 1] = 200;
        board.data[((48 + dy) * 96 + x) * 4 + 2] = 220;
      }
    const existing = coreMask(board);
    const { race } = runRace(board, { ...OPTS, keepExisting: true });
    let overlaps = 0;
    for (const e of race.events) {
      if (e.kind !== 'move') continue;
      if (existing[e.to[1] * 96 + e.to[0]]) overlaps++;
    }
    expect(overlaps).toBe(0);
  });

  it('goes straight in open space — never turns without an obstacle', () => {
    const race = soloRace(96, 96, null, [20, 48], [1, 0]);
    race.stepAll();
    const c = race.cycles[0];
    expect(c.d).toEqual([1, 0]); // heading unchanged
    expect(c.corners.every((p) => p[1] === 48)).toBe(true); // dead straight
    expect(c.x).toBeGreaterThan(20); // actually moved
  });

  it('saves itself at a wall instead of crashing (no intentional impacts)', () => {
    // a full-height copper wall at x=60; a bike riding straight into it must turn.
    const W = 96;
    const H = 96;
    const wall = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 58; x <= 62; x++) wall[y * W + x] = 1;
    const race = soloRace(W, H, wall, [16, 48], [1, 0]);
    race.stepAll(); // ride into the wall
    race.stepAll(); // turn and follow it
    const c = race.cycles[0];
    expect(race.impacts.length).toBe(0); // it turned to save itself, didn't crash
    expect(c.alive).toBe(true); // still riding
    const ys = c.corners.map((p) => p[1]);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(20); // followed the wall vertically
  });

  it('assigns each rider a random trace width of 1, 2 or 3', () => {
    const { race } = runRace(makeSyntheticBoard(96, 96), { ...OPTS, n: 12 });
    const widths = new Set(race.cycles.map((c) => c.traceW));
    for (const w of widths) expect([1, 2, 3]).toContain(w);
    expect(widths.size).toBeGreaterThan(1); // genuinely varied
  });

  it('respawns drip in extra riders (even on a blank board where none die)', () => {
    // conservative riders rarely die, so respawns must NOT wait for deaths — the
    // budget drips new riders in over time. Verify it adds riders vs respawns=0.
    const opts = { seed: 7, n: 4, startMode: 'left' as const, maxSteps: 600, keepExisting: false };
    const none = runRace(makeSyntheticBoard(160, 160), { ...opts, respawns: 0 });
    const many = runRace(makeSyntheticBoard(160, 160), { ...opts, respawns: 30 });
    expect(none.cycles).toBe(4);
    expect(many.cycles).toBeGreaterThan(4);
  });
});
