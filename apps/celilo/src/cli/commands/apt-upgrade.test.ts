import { describe, expect, test } from 'bun:test';
import { handleAptUpgrade } from './apt-upgrade';

describe('handleAptUpgrade', () => {
  test('runs the three steps in order when each succeeds', async () => {
    const seen: string[][] = [];
    const result = await handleAptUpgrade([], {}, (argv) => {
      seen.push(argv);
      return { status: 0 };
    });

    expect(result.success).toBe(true);
    expect(seen).toEqual([
      ['sudo', 'apt-get', 'update'],
      ['sudo', 'apt-get', '-y', '--only-upgrade', 'install', 'celilo', 'celilo-bootstrap'],
      ['/usr/local/bin/celilo', 'system', 'migrate'],
    ]);
  });

  test('stops at the first failing step and does not run later ones', async () => {
    const seen: string[][] = [];
    const result = await handleAptUpgrade([], {}, (argv) => {
      seen.push(argv);
      // Fail the apt upgrade step (index 1).
      return { status: argv.includes('install') ? 100 : 0 };
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain('apt-get upgrade');
    // update + install ran; migrate did NOT.
    expect(seen).toHaveLength(2);
  });
});
