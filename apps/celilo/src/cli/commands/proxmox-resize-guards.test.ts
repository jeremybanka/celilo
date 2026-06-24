import { describe, expect, test } from 'bun:test';
import { type ResizeContext, computeFloor, validateResize } from './proxmox-resize-guards';

const ctx = (over: Partial<ResizeContext> = {}): ResizeContext => ({
  current: { cpu: 4, memory: 8192, disk: 80 },
  floor: { cpu: 4, memory: 8192, disk: 80 },
  nodeFreeMemMb: 20000,
  nodeTotalCores: 6,
  ...over,
});

describe('validateResize (ISS-0150)', () => {
  test('a valid memory bump within headroom passes and needs a reboot', () => {
    const d = validateResize({ memory: 16384 }, ctx());
    expect(d.errors).toEqual([]);
    expect(d.needsReboot).toBe(true);
    expect(d.effective).toEqual({ cpu: 4, memory: 16384, disk: 80 });
  });

  test('below the floor is rejected (hard, not overridable)', () => {
    const d = validateResize({ memory: 4096 }, ctx(), { force: true });
    expect(d.errors.length).toBe(1);
    expect(d.errors[0]).toContain('below the module minimum');
  });

  test('memory growth beyond node free RAM is a capacity error, overridable with --force', () => {
    const tight = ctx({ nodeFreeMemMb: 1000 }); // only 1 GB free; +8 GB requested
    const blocked = validateResize({ memory: 16384 }, tight, { force: false });
    expect(blocked.errors.length).toBe(1);
    expect(blocked.capacityOnly).toBe(true);
    const forced = validateResize({ memory: 16384 }, tight, { force: true });
    expect(forced.errors).toEqual([]);
  });

  test('cpu above physical cores is a capacity error', () => {
    const d = validateResize({ cpu: 8 }, ctx(), { force: false });
    expect(d.errors[0]).toContain('exceeds node physical cores');
    expect(validateResize({ cpu: 8 }, ctx(), { force: true }).errors).toEqual([]);
  });
});

describe('computeFloor', () => {
  test('takes the max of each field across co-hosted modules', () => {
    expect(
      computeFloor([
        { cpu: 2, memory: 4096, disk: 40 },
        { cpu: 4, memory: 2048, disk: 80 },
      ]),
    ).toEqual({ cpu: 4, memory: 4096, disk: 80 });
  });

  test('treats missing minimums as 0', () => {
    expect(computeFloor([{ memory: 8192 }, {}])).toEqual({ cpu: 0, memory: 8192, disk: 0 });
  });
});
