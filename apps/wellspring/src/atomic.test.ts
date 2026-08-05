/**
 * §5.2 — a reader never sees half a file.
 *
 * Not tested by racing two writers and hoping: that is flaky in both
 * directions, and a test that only sometimes catches the bug is a test nobody
 * trusts. The property is checkable exactly instead — `writeFileSync` TRUNCATES
 * THE DESTINATION and writes into it, so a reader already holding it sees the
 * file empty and then partial; `rename(2)` swaps a different file into the name,
 * so a reader holding the old one keeps reading the old one, whole.
 *
 * Both facts below discriminate between the two implementations, which is the
 * point — swap `writeAtomic` for `writeFileSync` and this file goes red rather
 * than staying quietly green.
 */

import { afterEach, describe, expect, test } from 'bun:test';
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeAtomic } from './atomic';

const dirs: string[] = [];

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wellspring-atomic-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Read through an already-open descriptor, the way a concurrent reader would. */
function readThrough(fd: number, bytes: number): string {
  const buffer = Buffer.alloc(bytes);
  const read = readSync(fd, buffer, 0, bytes, 0);
  return buffer.subarray(0, read).toString('utf-8');
}

describe('a concurrent reader is never shown a partial file', () => {
  test('a reader holding the file open still reads the OLD contents, whole', () => {
    const path = join(scratch(), 'findings.json');
    const before = `${'{"version":1,"findings":{}}'.padEnd(4096, ' ')}`;
    writeFileSync(path, before);

    const fd = openSync(path, 'r');
    try {
      expect(writeAtomic(path, 'REPLACED')).toBe(true);
      // The rename swapped a different file into the name. This descriptor is
      // still the old one, and it is intact — not truncated, not half-written.
      expect(readThrough(fd, before.length)).toBe(before);
    } finally {
      closeSync(fd);
    }
    // And a reader arriving after the rename sees the new contents, whole.
    expect(readFileSync(path, 'utf-8')).toBe('REPLACED');
  });

  test('the destination is REPLACED, not written into', () => {
    // The mechanism, stated as an assertion: a new inode means no reader was
    // ever looking at the bytes being written. The control below is what makes
    // this test discriminating rather than decorative — `writeFileSync` keeps
    // the inode, which is exactly why it can be caught mid-write.
    const path = join(scratch(), 'store.json');
    writeFileSync(path, 'one');
    const original = statSync(path).ino;

    writeAtomic(path, 'two');
    expect(statSync(path).ino).not.toBe(original);

    const afterAtomic = statSync(path).ino;
    writeFileSync(path, 'three');
    expect(statSync(path).ino).toBe(afterAtomic);
  });
});

describe('it cleans up after itself', () => {
  test('a successful write leaves no temp file behind', () => {
    const dir = scratch();
    writeAtomic(join(dir, 'a.json'), '{}');
    writeAtomic(join(dir, 'a.json'), '{"again":true}');
    expect(readdirSync(dir)).toEqual(['a.json']);
  });

  test('a write that cannot happen returns false and litters nothing', () => {
    // The parent is a FILE, so neither mkdir nor the temp write can succeed.
    const dir = scratch();
    const blocker = join(dir, 'not-a-directory');
    writeFileSync(blocker, 'x');

    expect(writeAtomic(join(blocker, 'store.json'), '{}')).toBe(false);
    expect(readdirSync(dir)).toEqual(['not-a-directory']);
    // The blocker is untouched — a failed write destroys nothing.
    expect(readFileSync(blocker, 'utf-8')).toBe('x');
  });

  test('it creates the directory when it does not exist yet', () => {
    const path = join(scratch(), 'nested', 'deeper', 'store.json');
    expect(writeAtomic(path, '{}')).toBe(true);
    expect(existsSync(path)).toBe(true);
  });

  test('the file is written 0600 — these hold an undo stack and a fleet cache', () => {
    const path = join(scratch(), 'undo.json');
    writeAtomic(path, '{}');
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});
