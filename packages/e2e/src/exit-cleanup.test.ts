/**
 * Recurrence gate for #508: a failed e2e run must not leak its Docker networks.
 *
 * The sim's networks use the same subnets as a real celilo fleet, so on a host
 * that lives in those subnets (celilo's forgejo-builder does) a stranded bridge
 * leaves a duplicate route for a production prefix and blackholes later
 * containers' traffic to the real address. Three consecutive release runs died
 * that way — in `git fetch`, ~132s connect timeout — well after the e2e run
 * that stranded the network had finished.
 *
 * The leak's mechanism was a wiring bug, so the gate is on the wiring.
 */

import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectTeardownCommands } from './container-manager';

const SRC = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'container-manager.ts'),
  'utf-8',
);

test("teardown is wired to 'exit', which is the event an explicit process.exit() fires", () => {
  // `beforeExit` alone was the bug: the runner ends with
  // `process.exit(failed > 0 ? 1 : 0)`, so on the failure path — where the test
  // never reaches handle.stop() — nothing ever tore the network down.
  expect(SRC).toContain("process.on('exit'");
});

test('cleanup honors --keep / --reuse so a failed run stays debuggable', () => {
  // Without this guard, adding the `exit` hook would destroy exactly the stack
  // an operator asked to keep, since --keep matters most after a failure.
  const body = SRC.slice(
    SRC.indexOf('function cleanupOnExit'),
    SRC.indexOf("process.on('SIGTERM'"),
  );
  expect(body).toContain('CELILO_E2E_KEEP');
  expect(body).toContain('CELILO_E2E_REUSE');
});

// The first version of this fix wired the handler correctly and still leaked,
// because the teardown it ran was `docker compose -p <project> down` with no
// `-f` and no cwd. Compose resolves the project from a compose file in the
// CURRENT DIRECTORY; an exit handler has no reliable cwd, so it exited "no
// configuration file provided", the surrounding catch swallowed it, and nothing
// was removed. Asserting the hook exists was not enough — assert it can work.
test('teardown does not depend on a compose file being findable', () => {
  const cmds = projectTeardownCommands('celilo-e2e-1785546029645');
  for (const cmd of Object.values(cmds)) {
    expect(cmd).not.toContain('docker compose');
    expect(cmd).toContain('celilo-e2e-1785546029645');
  }
});

// Containers and networks were removed; volumes were not. The only thing that
// would have removed them was `docker compose down --volumes`, which is the
// same best-effort call that silently does nothing without a resolvable compose
// file — so in practice they were never removed at all. 58 leaked
// `celilo-e2e-<ts>_ssh-keys` volumes were found on the builder, the oldest
// months old. A leaked volume breaks nothing on its own, which is why it went
// unnoticed for months; the pile is the evidence teardown was not running.
test('teardown removes volumes, not just containers and networks', () => {
  const cmds = projectTeardownCommands('celilo-e2e-1785546029645');
  expect(cmds.listVolumes).toContain('docker volume ls');
  expect(cmds.listVolumes).toContain('celilo-e2e-1785546029645');
  expect(cmds.listVolumes).not.toContain('docker compose');
});

test('teardown cannot match the shared project', () => {
  // Per-test projects carry a timestamp; `celilo-e2e-shared` does not, so a
  // name filter for one can never match the other. Shared infra must survive —
  // it is torn down separately, and removing it mid-suite breaks every
  // subsequent test.
  const cmds = projectTeardownCommands('celilo-e2e-1785546029645');
  for (const cmd of Object.values(cmds)) {
    expect(cmd).not.toContain('celilo-e2e-shared');
  }
});

test("the premise holds: process.exit() fires 'exit' but NOT 'beforeExit'", async () => {
  // The whole fix rests on this runtime behavior. If it ever changes, the
  // reasoning above is void and this should fail loudly rather than silently
  // leaving the leak unfixed.
  const proc = Bun.spawn([
    'bun',
    '-e',
    "process.on('beforeExit', () => console.log('BEFORE_EXIT')); process.on('exit', () => console.log('EXIT')); process.exit(0);",
  ]);
  const out = await new Response(proc.stdout).text();
  await proc.exited;

  expect(out).toContain('EXIT');
  expect(out).not.toContain('BEFORE_EXIT');
});
