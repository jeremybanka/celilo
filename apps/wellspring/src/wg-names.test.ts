/**
 * Pairing a wg-quick tunnel's logical name with its real interface, without
 * root.
 *
 * Driven against a REAL directory with a REAL unreadable file (`chmod 000`),
 * because the whole bug lives in what happens when `readFileSync` throws. A
 * test that stubbed the read would have asserted the mapping works in exactly
 * the case where it already did.
 *
 * The bug: `/var/run/wireguard/<logical>.name` is `0400 root:daemon`, so every
 * unprivileged run got an empty map. The handshake read through the helper was
 * then keyed to `utun4` while `wg-local` — the same tunnel — was reported as
 * never inspected, permanently, on a machine routing DNS and ssh through it.
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readWgQuickNames } from './state';

const dirs: string[] = [];

function runDir(files: Record<string, { body: string; readable: boolean }>): string {
  const dir = mkdtempSync(join(tmpdir(), 'wg-run-'));
  dirs.push(dir);
  for (const [name, file] of Object.entries(files)) {
    const path = join(dir, name);
    writeFileSync(path, file.body);
    if (!file.readable) chmodSync(path, 0o000);
  }
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // A chmod 000 file we cannot remove is a temp dir, not a failure.
    }
  }
});

describe('the real interface behind a logical tunnel name', () => {
  test('read from the .name file when privilege allows it', () => {
    const dir = runDir({
      'wg-local.name': { body: 'utun4\n', readable: true },
      'utun4.sock': { body: '', readable: true },
    });
    expect(readWgQuickNames(dir).names.get('utun4')).toBe('wg-local');
  });

  test('inferred from the FILENAMES when the .name file is unreadable', () => {
    // The unprivileged case, which is every case on a real machine.
    const dir = runDir({
      'wg-local.name': { body: 'utun4\n', readable: false },
      'utun4.sock': { body: '', readable: true },
    });
    const runtime = readWgQuickNames(dir);
    expect(runtime.names.get('utun4')).toBe('wg-local');
    expect(runtime.tunnels).toEqual(['wg-local']);
  });

  test('NOT guessed when two unreadable tunnels are up', () => {
    // Pairing here would be a coin toss, and getting it wrong attributes one
    // tunnel's health to the other — the failure the positional fallback in
    // overlay.ts was deleted for. Unmapped is the honest answer.
    const dir = runDir({
      'wg-local.name': { body: 'utun4\n', readable: false },
      'wg-work.name': { body: 'utun5\n', readable: false },
      'utun4.sock': { body: '', readable: true },
      'utun5.sock': { body: '', readable: true },
    });
    const runtime = readWgQuickNames(dir);
    expect(runtime.names.size).toBe(0);
    expect(runtime.tunnels.sort()).toEqual(['wg-local', 'wg-work']);
  });

  test('one readable and one not still pairs the remaining pair', () => {
    const dir = runDir({
      'wg-local.name': { body: 'utun4\n', readable: true },
      'wg-work.name': { body: 'utun5\n', readable: false },
      'utun4.sock': { body: '', readable: true },
      'utun5.sock': { body: '', readable: true },
    });
    const names = readWgQuickNames(dir).names;
    expect(names.get('utun4')).toBe('wg-local');
    expect(names.get('utun5')).toBe('wg-work');
  });

  test('a socket with no .name beside it is not paired with anything', () => {
    // A tunnel brought up by plain `wg`, not `wg-quick`: it has a socket and no
    // logical name, and inventing one would name a tunnel that has no name.
    const dir = runDir({ 'utun9.sock': { body: '', readable: true } });
    const runtime = readWgQuickNames(dir);
    expect(runtime.names.size).toBe(0);
    expect(runtime.tunnels).toEqual([]);
  });

  test('a directory that does not exist is empty, not an error', () => {
    const runtime = readWgQuickNames(join(tmpdir(), 'wg-run-does-not-exist'));
    expect(runtime.names.size).toBe(0);
    expect(runtime.tunnels).toEqual([]);
  });
});
