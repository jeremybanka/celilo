/**
 * Recurrence gate: every `var.X` a module's Terraform references is DECLARED.
 *
 * Terraform rejects an undeclared input at plan time:
 *
 *   Error: Reference to undeclared input variable
 *     on main.tf line 11, in provider "proxmox":
 *     11:   pm_api_url = var.proxmox_api_url
 *
 * That is a total failure of the deploy, not a warning — and it is invisible
 * until something actually runs `terraform plan`. Which, until the Proxmox
 * simulator existed, nothing did: every e2e suite placed modules on the machine
 * pool, where there is no infrastructure to create and Terraform never runs.
 *
 * `homebridge` shipped in exactly that state. Its `main.tf.tpl` referenced
 * `var.proxmox_api_url` while its `variables.tf.tpl` declared four other
 * variables and not that one, and no gate anywhere could see it.
 *
 * This check needs no rig and no Docker: it is a property of the templates, so
 * it belongs here rather than in a suite that has to boot a network to find out.
 */

import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');
const MODULES_DIR = join(REPO_ROOT, 'modules');

/**
 * Terraform's own meta-variables, which are always in scope and are never
 * declared in a `variables.tf`.
 */
const BUILT_IN = new Set(['count', 'each', 'self']);

interface ModuleTerraform {
  moduleId: string;
  referenced: Set<string>;
  declared: Set<string>;
}

function readModules(): ModuleTerraform[] {
  if (!existsSync(MODULES_DIR)) return [];
  const modules: ModuleTerraform[] = [];

  for (const moduleId of readdirSync(MODULES_DIR).sort()) {
    const terraformDir = join(MODULES_DIR, moduleId, 'terraform');
    if (!existsSync(terraformDir)) continue;

    const referenced = new Set<string>();
    const declared = new Set<string>();

    for (const file of readdirSync(terraformDir)) {
      if (!file.endsWith('.tf') && !file.endsWith('.tf.tpl')) continue;
      const text = readFileSync(join(terraformDir, file), 'utf-8');

      for (const match of text.matchAll(/\bvar\.([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
        const name = match[1];
        if (name && !BUILT_IN.has(name)) referenced.add(name);
      }
      for (const match of text.matchAll(/^\s*variable\s+"([^"]+)"/gm)) {
        if (match[1]) declared.add(match[1]);
      }
    }

    if (referenced.size > 0 || declared.size > 0) {
      modules.push({ moduleId, referenced, declared });
    }
  }
  return modules;
}

const MODULES = readModules();

describe('every Terraform variable a module references is declared', () => {
  test('the repo has modules with terraform to check', () => {
    // Guards the gate itself: a broken path here would make every assertion
    // below vacuously pass, which is the failure mode of a test that walks the
    // filesystem for its own inputs.
    expect(MODULES.length).toBeGreaterThan(0);
  });

  test.each(MODULES.map((m) => [m.moduleId, m] as const))(
    '%s declares every var it uses',
    (_moduleId, module) => {
      const undeclared = [...module.referenced].filter((v) => !module.declared.has(v)).sort();

      expect(
        undeclared,
        `${module.moduleId}/terraform references undeclared input variable(s): ${undeclared.join(', ')}.
Declare each in modules/${module.moduleId}/terraform/variables.tf.tpl, or stop referencing it.
Terraform fails the whole plan on this, and only when it actually runs.`,
      ).toEqual([]);
    },
  );
});
