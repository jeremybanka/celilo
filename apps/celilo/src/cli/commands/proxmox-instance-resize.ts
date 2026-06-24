/**
 * `celilo proxmox vm resize <name> --memory <MB> [--cpu <n>]` (and `ct resize`) —
 * the canonical resize for a celilo-provisioned instance (ISS-0150 P2). Updates
 * the SYSTEM's canonical size in module_systems, then reconciles declaratively by
 * redeploying the owning module (its Terraform now reads the system size).
 *
 * Guardrails (proxmox-resize-guards.ts): floor = max(requires.system) across
 * co-hosted modules (hard); node capacity (overridable with --force). Reboot +
 * pre-resize backup are confirmed via the event-bus interview (CLAUDE.md: no
 * direct CLI prompts) — flags win: --allow-reboot / --skip-backup / --yes.
 */

import { and, eq } from 'drizzle-orm';
import { ProxmoxClient, type ProxmoxCredentials } from '../../api-clients/proxmox';
import { getDb } from '../../db/client';
import { moduleSystems, modules } from '../../db/schema';
import { type ModuleManifest, getSingularSystemSpec } from '../../manifest/schema';
import { createModuleBackup } from '../../services/backup-create';
import { askConfirm, withInterviewSession } from '../../services/bus-interview';
import { getServiceCredentials, listContainerServices } from '../../services/container-service';
import { getProvisionedSystems } from '../../services/deployed-systems';
import { deployModule } from '../../services/module-deploy';
import { celiloIntro } from '../prompts';
import type { CommandResult } from '../types';
import type { InstanceKind } from './proxmox-instance-list';
import { computeFloor, validateResize } from './proxmox-resize-guards';
import { resolveProxmoxService } from './proxmox-service';

const PROXMOX_TYPE: Record<InstanceKind, string> = { vm: 'qemu', ct: 'lxc' };

function numFlag(v: string | boolean | undefined): number | undefined {
  if (typeof v !== 'string') return undefined;
  const n = Number.parseInt(v, 10);
  return Number.isNaN(n) ? undefined : n;
}

export async function handleProxmoxInstanceResize(
  kind: InstanceKind,
  args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  celiloIntro(`Resize ${kind === 'vm' ? 'VM' : 'container'}`);

  const name = args[0];
  if (!name) {
    const e = `Instance name required: celilo proxmox ${kind} resize <name> --memory <MB> [--cpu <n>]`;
    console.log(`✗ ${e}`);
    return { success: false, error: e };
  }

  if (numFlag(flags.disk) != null) {
    const e = 'Disk resize is deferred (ISS-0150 D4). Use --memory / --cpu for now.';
    console.log(`✗ ${e}`);
    return { success: false, error: e };
  }
  const reqCpu = numFlag(flags.cpu);
  const reqMemory = numFlag(flags.memory);
  if (reqCpu == null && reqMemory == null) {
    const e = 'Specify at least one of --memory <MB> or --cpu <n>.';
    console.log(`✗ ${e}`);
    return { success: false, error: e };
  }

  const resolved = resolveProxmoxService(await listContainerServices(), undefined);
  if ('error' in resolved) {
    console.log(`✗ ${resolved.error}`);
    return { success: false, error: resolved.error };
  }
  const { service } = resolved;
  const creds = (await getServiceCredentials(service.id)) as ProxmoxCredentials;
  const client = new ProxmoxClient(creds);

  const cluster = await client.clusterResources();
  if (!cluster.success) {
    console.log(`✗ Could not reach Proxmox: ${cluster.message}`);
    return { success: false, error: cluster.message };
  }
  const wantType = PROXMOX_TYPE[kind];
  const guestByVmid = new Map<number, (typeof cluster.data)[number]>();
  for (const r of cluster.data) {
    if (r.type === wantType && typeof r.vmid === 'number') guestByVmid.set(r.vmid, r);
  }

  const db = getDb();
  const systems = getProvisionedSystems(db);
  const matches = systems.filter(
    (s) =>
      s.vmid != null &&
      guestByVmid.has(s.vmid) &&
      (s.hostname === name || s.name === name || s.moduleId === name),
  );
  if (matches.length === 0) {
    const e = `No celilo-provisioned ${kind} named '${name}'. Try: celilo proxmox ${kind} list`;
    console.log(`✗ ${e}`);
    return { success: false, error: e };
  }
  if (matches.length > 1) {
    const e = `Ambiguous '${name}' — matches ${matches.map((m) => m.moduleId).join(', ')}`;
    console.log(`✗ ${e}`);
    return { success: false, error: e };
  }
  const target = matches[0];
  const vmid = target.vmid as number;
  const guest = guestByVmid.get(vmid);
  const node = guest?.node;

  // Co-hosted = every module recorded on the same physical instance (vmid).
  const coHosted = systems.filter((s) => s.vmid === vmid);
  const mins = coHosted.map((s) => {
    const mod = db.select().from(modules).where(eq(modules.id, s.moduleId)).get();
    const spec = mod ? getSingularSystemSpec(mod.manifestData as ModuleManifest) : undefined;
    return { cpu: spec?.cpu, memory: spec?.memory, disk: spec?.disk };
  });
  const floor = computeFloor(mins);

  const nodeCaps = await client.nodeCapacities();
  const nodeCap = nodeCaps.success ? nodeCaps.data.find((n) => n.node === node) : undefined;

  const decision = validateResize(
    { cpu: reqCpu, memory: reqMemory },
    {
      current: { cpu: target.cpu, memory: target.memory, disk: target.disk },
      floor,
      nodeFreeMemMb: nodeCap?.memFreeMb ?? Number.POSITIVE_INFINITY,
      nodeTotalCores: nodeCap?.cpuCores ?? Number.POSITIVE_INFINITY,
    },
    { force: flags.force === true },
  );

  if (decision.errors.length > 0) {
    console.log('✗ Resize rejected:');
    for (const err of decision.errors) console.log(`   - ${err}`);
    if (decision.capacityOnly) console.log('   (pass --force to override the capacity check)');
    return { success: false, error: decision.errors.join('; ') };
  }

  const yes = flags.yes === true;
  const coHostedIds = coHosted.map((s) => s.moduleId);

  // Pre-resize backup — ON by default; --skip-backup opts out; otherwise the
  // skip decision is an event-bus interview question (never a direct CLI prompt).
  let doBackup: boolean;
  if (flags['skip-backup'] === true) doBackup = false;
  else if (yes) doBackup = true;
  else
    doBackup = await withInterviewSession(() =>
      askConfirm({
        scope: 'proxmox-resize',
        key: 'backup',
        message: `Take a pre-resize backup of ${coHostedIds.join(', ')} first?`,
        defaultValue: true,
      }),
    );

  if (doBackup) {
    for (const s of coHosted) {
      const mod = db.select().from(modules).where(eq(modules.id, s.moduleId)).get();
      const manifest = mod?.manifestData as ModuleManifest | undefined;
      if (!manifest?.hooks?.on_backup) {
        console.log(`  ⚠ ${s.moduleId} has no on_backup hook — skipping its backup`);
        continue;
      }
      const backup = await createModuleBackup(s.moduleId);
      if (!backup.success) {
        const e = `Pre-resize backup failed for ${s.moduleId}: ${backup.error}`;
        console.log(`✗ ${e}`);
        return { success: false, error: e };
      }
      console.log(`  ✓ Backed up ${s.moduleId}`);
    }
  }

  // Reboot confirmation — a cpu/memory change needs a Proxmox stop/start.
  if (decision.needsReboot) {
    let allowReboot: boolean;
    if (flags['allow-reboot'] === true || yes) allowReboot = true;
    else
      allowReboot = await withInterviewSession(() =>
        askConfirm({
          scope: 'proxmox-resize',
          key: 'reboot',
          message: `Resizing ${name} (vmid ${vmid}) requires a stop/start — brief downtime. Proceed?`,
          defaultValue: false,
        }),
      );
    if (!allowReboot) {
      const e = 'Resize aborted — reboot not approved (re-run with --allow-reboot).';
      console.log(`✗ ${e}`);
      return { success: false, error: e };
    }
  }

  // Update the canonical size on every module_systems row for this instance.
  for (const s of coHosted) {
    const set: { cpu?: number; memory?: number; updatedAt: Date } = { updatedAt: new Date() };
    if (reqCpu != null) set.cpu = reqCpu;
    if (reqMemory != null) set.memory = reqMemory;
    db.update(moduleSystems)
      .set(set)
      .where(and(eq(moduleSystems.moduleId, s.moduleId), eq(moduleSystems.name, s.name)))
      .run();
  }
  const effCpu = reqCpu ?? target.cpu;
  const effMem = reqMemory ?? target.memory;
  console.log(`✓ Canonical size updated: ${name} → ${effCpu ?? '?'}c / ${effMem ?? '?'}MB`);

  // Reconcile declaratively: redeploy the owning module — its Terraform now reads
  // the updated system size and writes it to the Proxmox VM config. The proxmox
  // provider itself stop/starts the VM to apply a cpu/memory change (the reboot
  // the operator approved above), so no explicit power-cycle is needed here.
  console.log(`▸ Reconciling ${target.moduleId} (Terraform apply + VM restart)…`);
  const deployed = await deployModule(target.moduleId, db, {});
  if (!deployed.success) {
    // The provider's restart-on-resize can surface a non-fatal "VM already
    // running" and exit non-zero even though the deploy reached VERIFIED (the
    // same deploy-over-SSH pattern noted in CLAUDE.md). Trust the module STATE
    // over the exit code: VERIFIED means the resize landed.
    const state = db
      .select({ state: modules.state })
      .from(modules)
      .where(eq(modules.id, target.moduleId))
      .get()?.state;
    if (state !== 'VERIFIED') {
      const e = `Size updated but reconcile failed: ${deployed.error}. Re-run: celilo module deploy ${target.moduleId}`;
      console.log(`✗ ${e}`);
      return { success: false, error: e };
    }
    console.log(
      `  ⚠ reconcile exited non-zero but ${target.moduleId} is VERIFIED — treating as success`,
    );
  }

  console.log(`✓ Resized ${name} and reconciled ${target.moduleId} (new size live).`);
  return { success: true, message: `resized ${name}` };
}
