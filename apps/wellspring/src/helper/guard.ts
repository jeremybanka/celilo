/**
 * The checks `ws` performs BEFORE invoking the helper, and the ones the
 * installer performs before creating it.
 *
 * A helper the invoking user can modify is not a privilege boundary — it is a
 * root shell with extra steps. `ws` therefore re-verifies ownership and mode on
 * every privileged invocation rather than trusting install-time state, because
 * the interesting attack is the file changing *after* installation.
 */

import { statSync } from 'node:fs';

/** Fixed path. Named in `sudoers`; never user-writable, never in $PATH. */
export const HELPER_PATH = '/usr/local/libexec/ws-helper';
export const SUDOERS_PATH = '/etc/sudoers.d/wellspring';

export interface FileFacts {
  uid: number;
  gid: number;
  /** Permission bits only, e.g. 0o755. */
  mode: number;
}

export type GuardResult = { ok: true } | { ok: false; reason: string };

/**
 * PURE — is this a helper we may invoke as root?
 *
 * Requirements, each of which has to hold independently:
 * - owned by root, or the owner can rewrite what runs as root;
 * - not group- or other-writable, same reason;
 * - executable, or the check would pass on a file that cannot run and the
 *   failure would surface as something more confusing later.
 */
export function checkHelper(facts: FileFacts | null): GuardResult {
  if (facts === null) {
    return { ok: false, reason: `helper not installed at ${HELPER_PATH}` };
  }
  if (facts.uid !== 0) {
    return {
      ok: false,
      reason: `helper is owned by uid ${facts.uid}, not root — anything that user can write becomes root`,
    };
  }
  if ((facts.mode & 0o022) !== 0) {
    return {
      ok: false,
      reason: `helper is group- or world-writable (mode ${facts.mode.toString(8)}) — it is not a privilege boundary`,
    };
  }
  if ((facts.mode & 0o111) === 0) {
    return { ok: false, reason: 'helper is not executable' };
  }
  return { ok: true };
}

/** I/O — read the facts `checkHelper` needs. Null when absent or unreadable. */
export function helperFacts(path: string = HELPER_PATH): FileFacts | null {
  try {
    const s = statSync(path);
    return { uid: s.uid, gid: s.gid, mode: s.mode & 0o7777 };
  } catch {
    return null;
  }
}

/**
 * PURE — the `sudoers` line.
 *
 * Names the helper path and NOTHING else: no arguments, no wildcards. Argument
 * wildcards in sudoers are routinely bypassable, so all validation lives inside
 * the helper where it can also check live system state.
 *
 * Note what is deliberately absent: the `ws` binary itself is never named here.
 * It lives in a user-writable path, so a NOPASSWD rule on it would hand root to
 * anything able to write that file.
 */
export function sudoersLine(username: string): string {
  return `${username} ALL=(root) NOPASSWD: ${HELPER_PATH}\n`;
}

/** PURE — usernames we are willing to write into a sudoers file. */
export function isSafeUsername(username: string): boolean {
  return /^[a-z_][a-z0-9_-]{0,31}$/.test(username);
}

/**
 * PURE — does `/etc/sudoers` include the drop-in directory?
 *
 * The include directive is not readable without privilege, so this cannot be
 * confirmed before installing. Placing a file in a directory nothing reads
 * would produce a helper that silently never works, so the installer checks it
 * with privilege and says so rather than assuming.
 */
export function includesDropInDir(sudoersText: string): boolean {
  // Suffix match, not an exact path: macOS writes `/private/etc/sudoers.d`
  // because /etc is a symlink to /private/etc. Demanding one spelling rejects
  // a machine whose sudoers is entirely correct.
  return /^\s*[@#]include(?:dir)?\s+\S*\/sudoers\.d\s*$/m.test(sudoersText);
}
