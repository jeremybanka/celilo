/**
 * Aspect runner — executes a module's base-module aspect across
 * the fleet.
 *
 * Per v2/CELILO_BASE.md Phase 1: when a module with an approved
 * `base_module_aspect` triggers a fan-out event, the runner walks
 * every non-`api_only` system in the aspect's `applicable_zones`,
 * materializes an Ansible inventory + playbook in a scratch
 * directory, copies the aspect role files there, and invokes
 * `executeAnsible` against the result. The existing Ansible
 * machinery does the actual SSH + playbook execution; the runner
 * only sets up the per-aspect Ansible workspace.
 *
 * Scope NOT covered in SC3:
 *  - Container_service (Proxmox LXC) systems are deferred to a
 *    follow-up — `getSystemsByZone` covers the machines table only.
 *  - Proxmox `nameserver` reconciliation is SC5.
 *  - Trigger wiring (when `on_install` / `on_new_system_in_zone`
 *    etc. fire) is SC4. SC3 ships the pure execution surface so
 *    SC4 can call it from the deploy planner.
 *  - Capability data injection into aspect host_vars is Phase 2+.
 */

import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type InventoryHost, generateHostsIni } from '../ansible/inventory';
import { log } from '../cli/prompts';
import type { BaseModuleAspect, BaseModuleAspectTrigger } from '../manifest/schema';
import type { Machine } from '../types/infrastructure';
import { executeAnsible } from './deploy-ansible';
import { getSystemsByZone } from './machine-pool';
import { writeTemporarySshKey } from './ssh-key-manager';

export interface AspectFanOutPlan {
  /** Systems the aspect will run on. */
  targetSystems: Machine[];
  /** Systems that matched the zones but were excluded (api_only, etc.). */
  skipped: Array<{ machine: Machine; reason: string }>;
}

export interface AspectRunResult {
  success: boolean;
  /** Ansible recap-level summary, or empty string if nothing ran. */
  output: string;
  /** Populated when success === false. */
  error?: string;
  /** The plan that was executed, for caller logging / event emission. */
  plan: AspectFanOutPlan;
}

export interface AspectRunOptions {
  /** Which trigger caused this fan-out. Recorded for logging. */
  trigger: BaseModuleAspectTrigger;
  /**
   * Hostnames to exclude from fan-out, on top of `api_only`. The
   * primary deploy's own host(s) typically don't need the aspect
   * (per v2/CELILO_BASE.md D3 — aspect authors handle this when
   * they want it, the framework doesn't force a skip).
   */
  excludeHostnames?: string[];
  /**
   * Override for noInteractive mode passed to executeAnsible.
   * Defaults to `true` because aspect fan-outs run as part of
   * larger orchestration (deploy flow) — there's no operator
   * waiting at this specific step.
   */
  noInteractive?: boolean;
}

/**
 * Planning-phase function (Rule 10.1): resolves which systems the
 * aspect will target, without executing anything. Pure aside from
 * the database read.
 */
export async function planAspectFanOut(
  aspect: BaseModuleAspect,
  options: Pick<AspectRunOptions, 'excludeHostnames'> = {},
): Promise<AspectFanOutPlan> {
  // Pull the candidate set with api_only already filtered out so
  // we can record the skips separately for observability.
  const allInZones = await getSystemsByZone(aspect.applicable_zones, {
    excludeApiOnly: false,
    excludeHostnames: options.excludeHostnames,
  });

  const targetSystems: Machine[] = [];
  const skipped: AspectFanOutPlan['skipped'] = [];
  for (const m of allInZones) {
    if (m.apiOnly) {
      skipped.push({ machine: m, reason: 'api_only' });
    } else {
      targetSystems.push(m);
    }
  }

  return { targetSystems, skipped };
}

/**
 * Materialize the per-aspect Ansible workspace in a temp dir:
 *
 *   <tmp>/
 *     ansible/
 *       inventory/
 *         hosts.ini
 *         host_vars/<hostname>.yml      (Phase 1: target_zone only)
 *       playbook.yml                    (synthesized)
 *       roles/<aspect_role>/            (copied from the module's
 *                                        base-module-aspect/ tree)
 *
 * Returns the temp dir path; caller is responsible for cleanup.
 * Throws if the module's aspect role doesn't exist on disk.
 */
export async function materializeAspectAnsible(args: {
  aspect: BaseModuleAspect;
  /** Absolute path to the module's imported source dir. The aspect
   *  role is expected at `<moduleSourcePath>/base-module-aspect/ansible/roles/<aspect.ansible_role>`. */
  moduleSourcePath: string;
  targetSystems: Machine[];
}): Promise<string> {
  const { aspect, moduleSourcePath, targetSystems } = args;
  const roleSrcDir = join(
    moduleSourcePath,
    'base-module-aspect',
    'ansible',
    'roles',
    aspect.ansible_role,
  );
  if (!existsSync(roleSrcDir)) {
    throw new Error(
      `Aspect role not found at ${roleSrcDir}. The module declared base_module_aspect.ansible_role='${aspect.ansible_role}' but the corresponding directory is missing.`,
    );
  }

  const workDir = await mkdtemp(join(tmpdir(), 'celilo-aspect-'));
  const ansibleDir = join(workDir, 'ansible');
  const inventoryDir = join(ansibleDir, 'inventory');
  const hostVarsDir = join(inventoryDir, 'host_vars');
  const rolesDir = join(ansibleDir, 'roles');
  await mkdir(hostVarsDir, { recursive: true });
  await mkdir(rolesDir, { recursive: true });

  // Stage each system's SSH key and build inventory rows.
  const inventoryHosts: InventoryHost[] = [];
  for (const m of targetSystems) {
    const keyPath = await writeTemporarySshKey(m.id);
    inventoryHosts.push({
      hostname: m.hostname,
      ansibleHost: m.ipAddress,
      ansibleUser: m.sshUser,
      groups: ['aspect_targets', m.zone],
      ansibleSshPrivateKeyFile: keyPath,
    });

    // Per-host vars: target_zone is the only fact the framework
    // guarantees today (per D3). Capability-data / module-config
    // injection is Phase 2+.
    const hostVars = `---\n# Aspect host vars for ${m.hostname}\ntarget_zone: ${m.zone}\n`;
    await writeFile(join(hostVarsDir, `${m.hostname}.yml`), hostVars, 'utf-8');
  }

  // hosts.ini groups every target under 'aspect_targets' and the
  // per-system zone. The playbook (below) targets 'aspect_targets'.
  const hostsIni = generateHostsIni(inventoryHosts);
  await writeFile(join(inventoryDir, 'hosts.ini'), hostsIni, 'utf-8');

  // Copy the role tree into the staging dir so Ansible can find it
  // via the default role path. cp -r equivalent; the role directory
  // structure (tasks/, templates/, handlers/, vars/, defaults/)
  // comes along intact.
  await cp(roleSrcDir, join(rolesDir, aspect.ansible_role), { recursive: true });

  // Synthesize the playbook. One play, targeting every host in the
  // 'aspect_targets' group, invoking the single role. Become true
  // because aspect roles typically modify /etc/* files.
  const playbook = [
    '---',
    `- name: Aspect '${aspect.ansible_role}' fan-out`,
    '  hosts: aspect_targets',
    '  become: true',
    '  gather_facts: true',
    '  roles:',
    `    - role: ${aspect.ansible_role}`,
    '',
  ].join('\n');
  await writeFile(join(ansibleDir, 'playbook.yml'), playbook, 'utf-8');

  return workDir;
}

/**
 * Execution-phase function: orchestrates plan + materialize + run.
 *
 * Failure semantics (v2/CELILO_BASE.md D4): aspects are idempotent
 * and forward-progress only. A failed fan-out is reported and the
 * partial state (some systems updated, others not) is preserved —
 * no rollback. The caller (deploy planner, in SC4) decides how to
 * surface the failure.
 */
export async function runAspectFanOut(args: {
  moduleId: string;
  aspect: BaseModuleAspect;
  moduleSourcePath: string;
  options: AspectRunOptions;
}): Promise<AspectRunResult> {
  const { moduleId, aspect, moduleSourcePath, options } = args;

  const plan = await planAspectFanOut(aspect, {
    excludeHostnames: options.excludeHostnames,
  });

  if (plan.targetSystems.length === 0) {
    log.info(
      `Aspect fan-out for '${moduleId}' (${options.trigger}): no eligible systems in zones [${aspect.applicable_zones.join(', ')}]`,
    );
    return { success: true, output: '', plan };
  }

  log.info(
    `Aspect fan-out for '${moduleId}' (${options.trigger}): ${plan.targetSystems.length} target(s) in zones [${aspect.applicable_zones.join(', ')}]`,
  );

  let workDir: string | undefined;
  try {
    workDir = await materializeAspectAnsible({
      aspect,
      moduleSourcePath,
      targetSystems: plan.targetSystems,
    });

    const result = await executeAnsible(workDir, {
      noInteractive: options.noInteractive ?? true,
    });

    return {
      success: result.success,
      output: result.output,
      error: result.error,
      plan,
    };
  } finally {
    if (workDir) {
      try {
        await rm(workDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup. If rm fails the tmpdir GC will handle it.
      }
    }
  }
}
