/**
 * Recurrence gate for celilo#733.
 *
 * forgejo used to fetch its binary and checksum from codeberg.org during the
 * DEPLOY. When codeberg's asset delivery went down, the production forge could
 * not be redeployed — including to fix the outage — and `module unpause forgejo`
 * failed twice on a 30s read timeout. The binary now ships inside the module
 * package, fetched once at publish time by manifest.yml's `build:` step.
 *
 * These tests are the cheap always-on half of that guarantee: they fail if
 * anyone reintroduces a deploy-time fetch, and they pin the two properties that
 * are easy to break silently while still looking correct. The expensive half is
 * running the role under `--network none`, which is what caught the checksum
 * naming bug these tests now pin.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

const ROLE_TASKS = join(
  import.meta.dir,
  '..',
  'ansible',
  'roles',
  'forgejo',
  'tasks',
  'main.yml.tpl',
);

const source = readFileSync(ROLE_TASKS, 'utf-8');
const tasks = parse(source) as Array<Record<string, unknown>>;

const taskNamed = (name: string): Record<string, unknown> => {
  const task = tasks.find((t) => t.name === name);
  if (!task) throw new Error(`Role has no task named "${name}"`);
  return task;
};

describe('forgejo installs its binary without reaching the network', () => {
  test('no task downloads anything at deploy time', () => {
    const downloaders = tasks
      .filter((t) => 'ansible.builtin.get_url' in t || 'get_url' in t)
      .map((t) => t.name);

    expect(downloaders).toEqual([]);
  });

  test('the role never names an upstream release host', () => {
    // Comments legitimately mention codeberg (explaining why the fetch moved),
    // so check the parsed tasks rather than the raw text.
    expect(JSON.stringify(tasks)).not.toContain('codeberg.org');
  });

  test('the bundled binary is still checksum-verified on the target', () => {
    const verify = taskNamed('Verify bundled Forgejo binary checksum');
    const shell = verify['ansible.builtin.shell'] as { cmd: string };

    expect(shell.cmd).toContain('sha256sum -c');
  });

  /**
   * The bug the offline run caught. `sha256sum -c` matches the filename in the
   * checksum file's body LITERALLY, so the archive has to land under the same
   * name it is bundled as. Copying it to a tidier dest (`forgejo.xz`) made
   * verification fail with "No such file or directory" — which reads as a
   * missing bundle, not as a naming mismatch.
   */
  test('archive dest matches the name its checksum file labels', () => {
    const copy = taskNamed('Install bundled Forgejo binary')['ansible.builtin.copy'] as {
      src: string;
      dest: string;
    };

    expect(copy.dest.endsWith(copy.src)).toBe(true);
  });

  /**
   * `forgejo_binary_installed.changed` gates the stop -> `forgejo migrate` ->
   * start sequence (ISS-0167): a new binary must never serve an unmigrated
   * schema. It used to be the symlink task that registered this. If the
   * register is dropped or renamed, the gate silently becomes never-true and
   * version bumps start failing with "no such column".
   */
  test('the binary-change gate that drives the DB migration still exists', () => {
    expect(taskNamed('Install bundled Forgejo binary').register).toBe('forgejo_binary_installed');

    const gated = tasks.filter((t) => t.when === 'forgejo_binary_installed is changed');
    expect(gated.map((t) => t.name)).toContain(
      'Run Forgejo DB migrations before starting the new binary (binary/version change only)',
    );
  });
});
