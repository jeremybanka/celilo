/**
 * The drift killer (WORKSPACE_PACKAGE_GRAPH.md, gate #2).
 *
 * build.ts's PUBLISHED_CELILO_PACKAGES is the ONE install-closure literal that
 * can't be derived at runtime (it runs consumer-side, with no monorepo). This
 * test — which DOES run in the monorepo — pins that literal to the derived
 * install closure. It fails the instant someone adds a new @celilo/* package to
 * the install closure (or a new dep edge into it) without updating the literal.
 *
 * This is the test that would have gone red the moment @celilo/core became a
 * cli dependency, instead of the failure detonating days later in an unrelated
 * PR's npm-consumer-smoke run. It runs in ci.yml on every PR, in milliseconds.
 */

import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { PUBLISHED_CELILO_PACKAGES } from '../src/cli/build';
import { installClosure, readWorkspace } from '../../../scripts/workspace-graph';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');

describe('PUBLISHED_CELILO_PACKAGES stays in sync with the derived install closure', () => {
  test('literal set === installClosure(readWorkspace()) set', () => {
    const derived = new Set<string>(installClosure(readWorkspace(REPO_ROOT)).map((p) => p.name));
    const literal = new Set<string>(PUBLISHED_CELILO_PACKAGES);
    // Symmetric-difference framing so the failure message names the culprit:
    const missingFromLiteral = [...derived].filter((n) => !literal.has(n));
    const staleInLiteral = [...literal].filter((n) => !derived.has(n));
    expect({ missingFromLiteral, staleInLiteral }).toEqual({
      missingFromLiteral: [],
      staleInLiteral: [],
    });
  });
});
