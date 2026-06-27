import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Glob } from 'bun';

/**
 * Recurrence gate for ISS-0150: the deployed VM/LXC SIZE is canonical
 * `module_systems` state surfaced as `$self:{cores,memory,disk}`, NOT the module
 * manifest's `requires.system` (which is only the minimum floor). A Terraform
 * template that reads `$self:requires.system.{cpu,memory,disk}` for the live size
 * re-introduces the anti-pattern the whole feature removed — fail loudly so it
 * can't grow back. (`$self:requires.system.zone` is fine — zone isn't sizing.)
 */
const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const SIZE_FIELDS = ['cpu', 'memory', 'disk'] as const;

describe('ISS-0150 recurrence gate — Terraform never reads requires.system.<size>', () => {
  test('no module Terraform template uses $self:requires.system.{cpu,memory,disk}', () => {
    const glob = new Glob('modules/*/terraform/*.tf.tpl');
    const offenders: string[] = [];

    for (const rel of glob.scanSync(REPO_ROOT)) {
      const text = readFileSync(resolve(REPO_ROOT, rel), 'utf-8');
      for (const field of SIZE_FIELDS) {
        if (text.includes(`$self:requires.system.${field}`)) {
          offenders.push(`${rel} → $self:requires.system.${field}`);
        }
      }
    }

    expect(
      offenders,
      `Use $self:{cores,memory,disk} (canonical system size), not requires.system (the minimum):\n  ${offenders.join('\n  ')}`,
    ).toEqual([]);
  });
});
