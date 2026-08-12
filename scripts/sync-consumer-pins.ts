#!/usr/bin/env bun
/**
 * Sync every consumer's `@celilo/*` pin to the WORKSPACE version, so the pins
 * land in the version-packages commit instead of being written mid-publish.
 *
 * Why this exists (#399): `bun run publish` used to bump these pins as Phase 2
 * of publishing — after npm had published, because only then does npm-latest
 * equal what is shipping. That left the working tree dirty, and the very next
 * step (the module-registry publish) refuses a dirty tree. In an interactive run
 * the operator commits the files and continues; in CI nothing does, so the
 * release deadlocked — after npm had already published, leaving npm ahead of the
 * module registry and the .deb with no way to un-publish.
 *
 * Sourcing from the workspace instead of npm removes the ordering constraint
 * entirely: the versions `changeset version` just wrote ARE the versions about to
 * be published, so the pins can be computed — and committed — before anything
 * ships. It is also the more honest source of truth: the celilo#173 invariant (modules run their bundled copy) is that
 * a module bundles the same capability code the workspace builds.
 *
 * Run by the version-PR phase of .forgejo/workflows/release.yml, right after
 * `bunx changeset version`. Idempotent: a second run prints "already in sync".
 */

import {
  executeConsumerPins,
  planConsumerPins,
} from '../apps/celilo/src/cli/commands/publish/consumer-pins';
import { buildWorkspaceVersionMap } from '../apps/celilo/src/cli/commands/publish/helpers';

const workspaceVersions = buildWorkspaceVersionMap();
if (workspaceVersions.size === 0) {
  console.error('No workspace packages found — refusing to rewrite pins from an empty map.');
  process.exit(1);
}

const items = planConsumerPins(workspaceVersions);
if (items.length === 0) {
  console.log('Consumer pins already in sync with workspace versions. Nothing to do.');
  process.exit(0);
}

executeConsumerPins(items);
