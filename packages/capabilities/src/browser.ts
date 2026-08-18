/**
 * The provisioned browser runtime, and where a module writes its
 * diagnostic artifacts.
 *
 * See `openspec/changes/managed-browser-runtime/design.md` (D2, D3, D7).
 *
 * Two things deliberately shape this file:
 *
 * 1. **These are plain functions, not capabilities and not `HookContext`
 *    fields.** Not every browser launch happens inside a hook — an
 *    event-bus subscriber runs as its own subprocess with no hook context
 *    at all, so a contract carried on the context could only ever serve
 *    one of the two launch sites in the module that has two.
 *
 * 2. **Provisioning status is decided by the BINARY, never by a directory
 *    existing.** A build directory present with no executable inside it is
 *    a case that has been hit in practice: it satisfies every path check
 *    and then fails at launch. Classifying that as "provisioned and fine"
 *    is the exact bug this resolver exists to prevent.
 */

import { constants, accessSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// ── Paths ─────────────────────────────────────────────────────────────

/** Root of the celilo-owned browser tree the management role installs into. */
export const BROWSER_ROOT = '/var/lib/celilo/browsers';

/**
 * The stable path consumers launch. A symlink into the pinned build —
 * bumping the pin is a symlink flip, so no consumer is republished and no
 * consumer ever learns a revision number.
 */
export const BROWSER_EXECUTABLE_PATH = `${BROWSER_ROOT}/current/chrome`;

/** What the install recorded. Written once at install time, read as a file. */
export const BROWSER_DESCRIPTOR_PATH = `${BROWSER_ROOT}/current/celilo-browser.json`;

/** Named in every not-provisioned message, so the remedy travels with the error. */
const PROVISION_HINT =
  'Enable it with `celilo module config set celilo-mgmt install_browser true` ' +
  'and redeploy celilo-mgmt.';

// ── Types ─────────────────────────────────────────────────────────────

export interface ProvisionedBrowser {
  /** Only value today; costly to widen once callers destructure. */
  browser: 'chromium';
  /**
   * A headless-only build cannot run headed. A consumer needing a
   * capability the installed flavour lacks reports an unmet requirement,
   * rather than discovering it as a launch failure and blaming the browser.
   */
  flavor: 'headless-shell' | 'full';
  executablePath: string;
  /** e.g. '148.0.7778.0' — the browser's own version, as it reports it. */
  browserVersion: string;
  /** The Playwright client version celilo pinned and installed with. */
  playwrightVersion: string;
  /** e.g. '1223' — the build revision the pin resolved to. */
  revision: string;
}

/**
 * Why the browser cannot be used. The discriminant is load-bearing, not
 * decoration: installation is opt-in, so `not_provisioned` is the NORMAL
 * state of a management host and a consumer must report it non-fatally.
 * `unusable` is a regression of something that worked, and fails.
 */
export type BrowserUnavailableReason = 'not_provisioned' | 'unusable';

export class BrowserUnavailableError extends Error {
  readonly reason: BrowserUnavailableReason;

  constructor(reason: BrowserUnavailableReason, message: string) {
    super(message);
    this.name = 'BrowserUnavailableError';
    this.reason = reason;
  }
}

/**
 * Filesystem seam, so the resolver is unit-testable without a browser.
 * Three operations is all it needs; the default reads the real filesystem.
 */
export interface BrowserFilesystem {
  /** Entry names directly under a directory; `[]` when it does not exist. */
  listDir(path: string): string[];
  /** Executable-ness of a path, FOLLOWING symlinks. */
  probeExecutable(path: string): 'missing' | 'not-executable' | 'ok';
  /** File contents, or `null` when it does not exist or cannot be read. */
  readTextFile(path: string): string | null;
}

export const nodeBrowserFilesystem: BrowserFilesystem = {
  listDir(path) {
    try {
      return readdirSync(path);
    } catch {
      return [];
    }
  },
  probeExecutable(path) {
    let stat: ReturnType<typeof statSync>;
    try {
      // statSync follows symlinks, so a dangling `current/chrome` throws
      // here and reports as missing — which is what it is.
      stat = statSync(path);
    } catch {
      return 'missing';
    }
    if (!stat.isFile()) return 'missing';
    try {
      accessSync(path, constants.X_OK);
    } catch {
      return 'not-executable';
    }
    return 'ok';
  },
  readTextFile(path) {
    try {
      return readFileSync(path, 'utf-8');
    } catch {
      return null;
    }
  },
};

// ── Resolver ──────────────────────────────────────────────────────────

/**
 * Locate the browser celilo provisioned on this management host.
 *
 * Callers pass the returned `executablePath` to their launcher explicitly.
 * That bypasses Playwright's revision-keyed cache resolution, which is
 * what stops a client-version bump from moving the browser out from under
 * a consumer.
 *
 * @throws BrowserUnavailableError — `not_provisioned` when nothing was
 * ever installed here (non-fatal for a consumer), `unusable` when
 * something was and no longer works (a failing check).
 */
export function resolveBrowser(fs: BrowserFilesystem = nodeBrowserFilesystem): ProvisionedBrowser {
  const state = fs.probeExecutable(BROWSER_EXECUTABLE_PATH);
  const descriptorText = fs.readTextFile(BROWSER_DESCRIPTOR_PATH);

  if (state !== 'ok') {
    // Evidence that an install ran: a build directory, or a descriptor.
    // `current` alone does not count — the role creates it before it
    // fetches anything.
    const builds = fs.listDir(BROWSER_ROOT).filter((entry) => entry !== 'current');
    if (builds.length === 0 && descriptorText === null) {
      throw new BrowserUnavailableError(
        'not_provisioned',
        `No browser is provisioned on this management host: ${BROWSER_EXECUTABLE_PATH} is absent. ${PROVISION_HINT}`,
      );
    }
    throw new BrowserUnavailableError(
      'unusable',
      state === 'not-executable'
        ? `The provisioned browser at ${BROWSER_EXECUTABLE_PATH} is not executable. Redeploy celilo-mgmt to reinstall it.`
        : `A browser was provisioned but ${BROWSER_EXECUTABLE_PATH} does not resolve to a file. Redeploy celilo-mgmt to reinstall it.`,
    );
  }

  if (descriptorText === null) {
    throw new BrowserUnavailableError(
      'unusable',
      `The provisioned browser has no descriptor at ${BROWSER_DESCRIPTOR_PATH}. Redeploy celilo-mgmt to rewrite it.`,
    );
  }

  return {
    ...parseDescriptor(descriptorText),
    executablePath: BROWSER_EXECUTABLE_PATH,
  };
}

function parseDescriptor(text: string): Omit<ProvisionedBrowser, 'executablePath'> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new BrowserUnavailableError(
      'unusable',
      `The browser descriptor at ${BROWSER_DESCRIPTOR_PATH} is not valid JSON. Redeploy celilo-mgmt to rewrite it.`,
    );
  }

  const record = raw as Record<string, unknown>;
  const flavor = record.flavor;
  if (flavor !== 'headless-shell' && flavor !== 'full') {
    throw unreadableDescriptor('flavor');
  }
  if (record.browser !== 'chromium') throw unreadableDescriptor('browser');
  const browserVersion = record.browserVersion;
  const playwrightVersion = record.playwrightVersion;
  const revision = record.revision;
  if (typeof browserVersion !== 'string' || browserVersion === '') {
    throw unreadableDescriptor('browserVersion');
  }
  if (typeof playwrightVersion !== 'string' || playwrightVersion === '') {
    throw unreadableDescriptor('playwrightVersion');
  }
  if (typeof revision !== 'string' || revision === '') throw unreadableDescriptor('revision');

  return { browser: 'chromium', flavor, browserVersion, playwrightVersion, revision };
}

function unreadableDescriptor(field: string): BrowserUnavailableError {
  return new BrowserUnavailableError(
    'unusable',
    `The browser descriptor at ${BROWSER_DESCRIPTOR_PATH} is missing or has an unreadable '${field}'. Redeploy celilo-mgmt to rewrite it.`,
  );
}

// ── Artifacts ─────────────────────────────────────────────────────────

/**
 * Where a module writes diagnostic artifacts for one run.
 *
 * Per-run because a consumer writing fixed filenames — which is a
 * reasonable thing to do — would otherwise overwrite itself every run and
 * leave retention nothing to retain. Namespacing runs is the framework's
 * job, not the consumer's.
 *
 * The framework uses this when it creates and collects the directory, so
 * the module store's artifact layout has one definition. A hook reaches it
 * as `context.screenshotDir`; a bus subscriber, which has no hook context,
 * calls this directly.
 */
export function moduleArtifactDir(modulePath: string, runKey: string): string {
  // runKey lands in a path. The allow-list excludes '.' as well as '/', so
  // no key can be relative — '..' cannot survive it.
  const safeKey = runKey.replace(/[^A-Za-z0-9_-]/g, '-');
  return join(modulePath, 'screenshots', safeKey);
}
