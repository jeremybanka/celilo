/**
 * celilo#434 — the `apt_publish` filename rule.
 *
 * The validator lives in the server file the Ansible role ships
 * (`ansible/roles/celilo-apt-repo/files/apt-publish-server.ts`). That file is
 * copied standalone onto the box, so it imports only node builtins and can be
 * imported from here safely; this is the only directory `check:modules` runs
 * tests in, so it is where a gate for it can actually execute.
 *
 * The rule carries a real security property, not just an ergonomic one: the
 * accepted name is passed straight to `join(INCOMING_DIR, filename)`, so the
 * pattern is the whole traversal guard.
 */

import { describe, expect, test } from 'bun:test';
import {
  DEB_NAME_PATTERN,
  isPublishableDebName,
} from '../ansible/roles/celilo-apt-repo/files/apt-publish-server';

describe('isPublishableDebName', () => {
  /**
   * The case the issue was filed for. `apt_publish` is a general-purpose
   * capability, and the `^celilo` anchor meant only celilo's own packages could
   * use it — the documented Stage 3 rollout path could not succeed as written.
   */
  test('accepts a .deb that does not begin with celilo', () => {
    expect(isPublishableDebName('libsignal-jni_0.96.3_arm64.deb')).toBe(true);
  });

  test.each([
    ['celilo_0.23.0_amd64.deb', "celilo's own packages still work"],
    ['celilo-bootstrap_0.4.1_all.deb', 'a hyphenated celilo package'],
    ['foo_0.5.0~alpha.4_amd64.deb', '~ for a pre-release version'],
    ['foo_1:0.5.0_amd64.deb', ': for a version epoch'],
    ['a.deb', 'a single-character name'],
  ])('accepts %p (%s)', (name) => {
    expect(isPublishableDebName(name)).toBe(true);
  });

  /**
   * The accepted name reaches `join(INCOMING_DIR, filename)` unmodified, so
   * these are the assertions that keep an upload inside the incoming directory.
   * Each is refused by construction rather than by a separate check:
   * no separator is in the character class, and a name must START alphanumeric
   * so a leading dot cannot appear.
   */
  describe('traversal stays impossible', () => {
    test.each([
      ['../../etc/cron.d/evil.deb', 'parent-directory escape'],
      ['..%2f..%2fevil.deb', 'encoded separators'],
      ['/etc/apt/evil.deb', 'absolute path'],
      ['sub/dir/pkg.deb', 'a nested path'],
      ['.hidden.deb', 'a leading dot'],
      ['..deb', 'just dots'],
      ['pkg\\windows.deb', 'a backslash separator'],
    ])('rejects %p (%s)', (name) => {
      expect(isPublishableDebName(name)).toBe(false);
    });
  });

  describe('it must still be a .deb', () => {
    test.each([
      ['celilo_0.23.0_amd64.tar.gz', 'a tarball'],
      ['celilo_0.23.0_amd64', 'no extension'],
      ['pkg.deb.txt', '.deb in the middle'],
      ['', 'the empty string'],
      ['PKG_1.0_AMD64.deb', 'uppercase, which Debian names do not use'],
    ])('rejects %p (%s)', (name) => {
      expect(isPublishableDebName(name)).toBe(false);
    });
  });

  /**
   * The 400 message embeds the pattern so a caller can tell a malformed header
   * from a disallowed name — the confusion the old message caused. If the
   * pattern stops being printable this stops being useful.
   */
  test('the pattern is renderable into the error message', () => {
    expect(String(DEB_NAME_PATTERN)).toContain('.deb');
  });
});
