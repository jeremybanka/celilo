#!/usr/bin/env bun
/**
 * Thin shim preserving `bun run publish` muscle memory after the
 * publish flow migrated to `celilo publish` per openspec/changes/publilo-cli/proposal.md
 * Phase 1. The full implementation lives in
 * `apps/celilo/src/cli/commands/publish/index.ts`; this file just
 * forwards process.argv there.
 *
 * `celilo publish ...` and `bun run publish ...` produce identical
 * output — they share the same `main()` entry. Eventually this shim
 * goes away and `bun run publish` invokes `celilo publish` directly,
 * but during migration we keep the local entry for two reasons:
 *   1. faster startup (skips the @celilo/cli command parser).
 *   2. doesn't require @celilo/cli to be installed globally to work
 *      in a fresh checkout (`bun install` then `bun run publish` is
 *      the bootstrap path).
 */

import { main } from '../apps/celilo/src/cli/commands/publish';

await main(process.argv.slice(2));
