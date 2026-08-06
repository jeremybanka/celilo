import { describe, expect, test } from 'bun:test';
import { parseDfOutput, percentUsed } from './disk-probe';

describe('percentUsed', () => {
  // Checked against what celilo-mgr's df actually printed, because an operator
  // comparing an alert to their own df must see the same figure.
  //
  // 117G root, 11G used, 102G available — after the staging was cleared.
  test('matches df for celilo-mgr at 10% used', () => {
    expect(percentUsed(122_683_392, 111_149_056, 106_954_752)).toBe(10);
  });

  // Same filesystem at 38G used / 75G available — what df reported while the
  // leak was running.
  test('matches df for celilo-mgr at 34% used', () => {
    expect(percentUsed(122_683_392, 82_837_504, 78_643_200)).toBe(34);
  });

  // Not 1 - bavail/blocks. A filesystem reserves blocks for root, so
  // free-to-root and free-to-everyone differ; df computes capacity against
  // what an ordinary process can use. With a large reserve the naive formula
  // over-reports and would page early forever.
  test('excludes root-reserved blocks, as df does', () => {
    // 1000 total, 100 free to root, only 50 usable by others → 900 used of 950.
    expect(percentUsed(1000, 100, 50)).toBe(95);
    // The naive 1 - bavail/blocks would say 95% here too by coincidence, so
    // use a case where they diverge: 1000 total, 500 free, 200 available.
    expect(percentUsed(1000, 500, 200)).toBe(71); // 500 used of 700 usable
  });

  test('a full filesystem reports 100', () => {
    expect(percentUsed(1000, 0, 0)).toBe(100);
  });

  test('a degenerate zero-block filesystem does not divide by zero', () => {
    expect(percentUsed(0, 0, 0)).toBe(0);
  });
});

describe('parseDfOutput', () => {
  test('parses real df -P output', () => {
    const out = [
      'Filesystem     1024-blocks     Used Available Capacity Mounted on',
      '/dev/mmcblk0p2   120699413 11534336 106954752      10% /',
    ].join('\n');

    expect(parseDfOutput(out)).toEqual({
      usedPercent: 10,
      availableBytes: 106_954_752 * 1024,
    });
  });

  test('parses a nearly-full filesystem', () => {
    const out = [
      'Filesystem     1024-blocks      Used Available Capacity Mounted on',
      '/dev/sda1         41284928  39220684    966140      98% /',
    ].join('\n');

    expect(parseDfOutput(out)?.usedPercent).toBe(98);
  });

  test('returns null rather than guessing on unusable output', () => {
    expect(parseDfOutput('')).toBeNull();
    expect(parseDfOutput('Filesystem 1024-blocks Used Available Capacity Mounted on')).toBeNull();
    expect(parseDfOutput('header\ntoo few fields')).toBeNull();
    expect(parseDfOutput('header\n/dev/sda1 a b c d /')).toBeNull();
  });

  test('tolerates leading whitespace and extra columns', () => {
    const out =
      '  Filesystem 1024-blocks Used Available Capacity Mounted on\n  /dev/sda1 100 50 40 56% / extra';
    expect(parseDfOutput(out)?.usedPercent).toBe(56);
  });
});
