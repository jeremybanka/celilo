/**
 * Preloaded before every test file — see `bunfig.toml`.
 *
 * `runReport` folds each run's findings into the store unconditionally, so any
 * test that evaluates a fixture machine writes one. Left alone, that store is
 * the operator's own: `gateway:192.0.2.1/check:l2` — a TEST-NET-1 address that
 * exists nowhere but in `test-fixtures/` — was found sitting in
 * `~/.local/state/wellspring/findings.json` on the machine this was developed
 * on, which means a unit test had started the grace window for a fault on a
 * real network.
 *
 * Doing it here rather than per-file is the point: a test cannot forget, and
 * neither can a test written next year.
 */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.WELLSPRING_STATE_DIR = mkdtempSync(join(tmpdir(), 'wellspring-state-'));
