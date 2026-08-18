/**
 * A base-module aspect reaches systems created AFTER its provider deployed.
 *
 * This is the proof half of `openspec/changes/aspect-fanout-new-systems`
 * (celilo#902). The defect: `planAspectFanOut` enumerates the fleet at the
 * moment the providing module deploys, and nothing re-runs it. A system
 * provisioned later is never enumerated, never asked to run the role, and never
 * reported as missing it.
 *
 * For knot-unbound-internal's `dns-client-config` that means the later system
 * keeps its boot-time `/etc/resolv.conf` and cannot resolve any fleet-internal
 * name — an internal FQDN goes out through PUBLIC DNS to the firewall's
 * external address and the connection is refused for want of hairpin NAT.
 *
 * WHAT THIS SUITE ASSERTS THAT NOTHING ELSE DOES. Both orderings, in one fleet:
 *
 *   1. SYSTEM THEN PROVIDER — homebridge is deployed BEFORE the resolver, so
 *      the resolver's `on_install` fan-out finds it. This is the path that
 *      works today, and it is here as the control: without it a failure in
 *      stage 3 could equally mean the aspect is broken outright.
 *   2. PROVIDER THEN SYSTEM — caddy-internal is provisioned AFTER the resolver.
 *      Nothing re-runs the fan-out, so its resolv.conf still names the resolver
 *      it booted with. THIS IS THE BUG, and this assertion is the gate.
 *
 * The split in the measured evidence on celilo#902 is exactly "existed at
 * fan-out time" vs "created later", and nothing else correlated: celilo's
 * `dns.primary` was correct, the Ansible role was correct, split-horizon
 * answers were correct, and app->dmz routing was correct.
 *
 * RULE 7.6 — WATCHED FAILING FIRST. Stage 3 passes and stage 4 fails on
 * unmodified `main`; the recorded output is in the implementation PR. A gate
 * nobody has seen fail is not a gate, and this one is especially easy to write
 * so that it cannot fail: assert only that the deploys succeeded and everything
 * is green while every later host is misconfigured, which is precisely how the
 * defect survived a full suite.
 *
 * PROVISIONED THROUGH THE PROXMOX SIMULATOR, not the machine pool — repo policy
 * as of celilo#891, and load-bearing here rather than a formality. `machine
 * add` pre-provisions the box, so there is no "created after the provider
 * deployed" to express: the machine existed all along and the only question is
 * whether it was in the pool. The bug is specifically about hosts celilo
 * PROVISIONS, so the container path is the only one that can observe it.
 *
 * NOT A DUPLICATE OF `modules/knot-unbound-internal/e2e/aspect-fanout.test.ts`.
 * That suite is the Phase 1 proof of the fan-out itself and it is thorough — it
 * asserts resolv.conf on three systems across three zones. Every one of them is
 * a pre-provisioned MACHINE, added to the pool before the resolver deploys, so
 * all three are in the "existed at fan-out time" half and the suite is
 * structurally incapable of expressing the other one. It passes today and will
 * keep passing while the bug is live, which is exactly the failure mode
 * celilo#891 is about.
 *
 * MODELLED ON `modules/caddy-internal/e2e/caddy-internal-container-service.test.ts`,
 * which stands up the same fleet — the same zones, the same resolver, the same
 * ingress deployed straight after it — and asserts everything about it except
 * the one thing that was broken. No firewall is deployed and none is needed:
 * knot's `firewall` capability is optional (it exists to DNAT a DNS ingress for
 * `internal`-zone devices), and every target here is in a protected zone, which
 * the role points straight at `knot_server_ip`.
 *
 * WHY THE ASSERTION IS ON THE FILE AND NOT ON A DNS LOOKUP. The aspect's whole
 * contract is the contents of `/etc/resolv.conf`; that is what it writes and
 * what it failed to write. A lookup would additionally depend on routing and on
 * knot's zone data, so a failure would no longer name the aspect — and those
 * are already covered by the split-horizon suites.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  PROXMOX_SIM_IP,
  ZONE_GATEWAYS,
  ZONE_SUBNETS,
  network,
  progress,
  publicResolverIp,
} from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const MODULES_DIR = join(import.meta.dir, '..', '..', 'modules');
const KNOT_DIR = join(MODULES_DIR, 'knot-unbound-internal');
const CADDY_INTERNAL_DIR = join(MODULES_DIR, 'caddy-internal');

/** Flag/env only by design — never an interview question. Any value works. */
const TOKEN_ID = 'celilo@pve!e2e';
const TOKEN_SECRET = '00000000-0000-0000-0000-000000000000';
const SERVICE = 'Proxmox E2E';

/**
 * Two zones, on purpose. The resolver's manifest pins it to `dmz`; the system
 * that must be reached BEFORE it is in `app`. Both are inside the aspect's
 * `applicable_zones` ([dmz, app, secure, internal]), so zone coverage is not
 * what separates the two cases — only creation order is.
 */
const ZONES = ['dmz', 'app'] as const;

const DOMAIN = 'iamtheinternet.org';
const FQDN = `vpn.${DOMAIN}`;
const TSIG_KEY = 'Y2VsaWxvLWludGVybmFsLWRucy10ZXN0LWtleQ==';

/** Deployed BEFORE the resolver. Simplest module in the tree, needs no capabilities. */
const EARLY_MODULE = 'homebridge';
/** Provisioned AFTER the resolver — and the module that carried this defect in the field. */
const LATE_MODULE = 'caddy-internal';

/** The marker `dns-client-config` writes. Its presence is the aspect's signature. */
const ASPECT_MARKER = "Managed by celilo's base-module aspect";

let net: NetworkHandle;
let stageError: string | null = null;
/** IPAM-allocated when the resolver deploys; what every target must end up naming. */
let resolverIp = '';

function requireStage(stage: string): void {
  if (stageError) throw new Error(`Skipped: ${stage} stage failed — ${stageError}`);
}

function fail(stage: string, err: unknown): never {
  stageError = `${stage}: ${err instanceof Error ? err.message : String(err)}`;
  throw err;
}

/** The `target_ip` a module's generated inventory carries — its host's address. */
async function targetIpOf(moduleId: string): Promise<string> {
  // NO `$(...)` here: dockerExec wraps the command for an outer host shell,
  // which would evaluate the substitution before it reached the container — the
  // documented foot-gun, and it returns an empty string rather than an error.
  const hostVars = await net.exec(
    'management',
    `grep -rh "^target_ip:" /root/.local/share/celilo/modules/${moduleId}/generated`,
  );
  return hostVars.stdout.replace('target_ip:', '').trim();
}

/**
 * Assert a module's host has been pointed at the fleet resolver.
 *
 * The failure message carries what the file ACTUALLY says, because the symptom
 * an operator meets is several layers downstream — on celilo#902 it surfaced as
 * Playwright timing out on a login form, which names the browser and not the
 * cause. One line naming the host, the expected resolver and the real contents
 * turns that into a diagnosis.
 */
async function expectResolverConfigured(moduleId: string, why: string): Promise<void> {
  const resolv = await net.execOnModuleHost(moduleId, 'cat /etc/resolv.conf');
  const contents = resolv.stdout.trim();
  if (!contents.includes(`nameserver ${resolverIp}`)) {
    const indented = contents.replace(/^/gm, '    ');
    throw new Error(
      `${moduleId}'s host has not been pointed at the internal resolver (${why}).
  expected: nameserver ${resolverIp}
  actual /etc/resolv.conf:
${indented}
The dns-client-config aspect never ran on this host, so every internal FQDN it looks up resolves through public DNS.`,
    );
  }
  expect(contents).toContain(ASPECT_MARKER);
}

describe('base-module aspects reach systems created after the provider deployed', () => {
  afterAll(async () => {
    await net?.stop();
  });

  // ── Stage 1: the container service and its zones ─────────────────────────
  test('stage 1: a container service backs both zones', async () => {
    try {
      net = await network().managementZone('secure-mgmt').withProxmoxSim().start();

      progress('staging interview answers', 'responder attached');
      await net.respondWith({
        interview: {
          'service-add:proxmox.name': SERVICE,
          'service-add:proxmox.zones': [...ZONES],
          'service-add:proxmox.ip_address': PROXMOX_SIM_IP,
          'service-add:proxmox.port': '8006',
          'service-add:proxmox.default_target_node': 'pve1',
          'service-add:proxmox.storage': 'local-lvm',
          'service-add:proxmox.lxc_template': 'ubuntu-22.04-standard_22.04-1_amd64.tar.zst',
          'service-add:proxmox.vm_template_build': false,
          'service-add:proxmox.vm_template_manual': '',
        },
      });

      progress('adding the proxmox container service', 'service added');
      await net.celilo(
        `service add proxmox --api-token-id '${TOKEN_ID}' --api-token-secret '${TOKEN_SECRET}'`,
        120_000,
      );

      // Zone networking. The machine-pool path never needs any of it — a machine
      // arrives already addressed — so its absence is the first thing the
      // container path trips over. Every value comes from the rig's own address
      // plan; the VLAN tag is the subnet's third octet, which is how the rig
      // already numbers its zones, so the two cannot drift.
      progress('configuring the zone networks', 'zones configured');
      await net.celilo('system config set network.bridge vmbr0', 60_000);
      for (const zone of ZONES) {
        const subnet = ZONE_SUBNETS[zone];
        await net.celilo(`system config set network.${zone}.subnet "${subnet}"`, 60_000);
        await net.celilo(
          `system config set network.${zone}.gateway "${ZONE_GATEWAYS[zone]}"`,
          60_000,
        );
        await net.celilo(`system config set network.${zone}.vlan ${subnet.split('.')[2]}`, 60_000);
      }
      // `internal` too, and not incidentally: a template naming
      // `$system:network.internal.*` fails at GENERATION without it, which would
      // catch a defect by a rig artifact rather than by the mechanism under test.
      const internalSubnet = ZONE_SUBNETS.internal;
      await net.celilo(`system config set network.internal.subnet "${internalSubnet}"`, 60_000);
      await net.celilo(
        `system config set network.internal.gateway "${ZONE_GATEWAYS.internal}"`,
        60_000,
      );
      await net.celilo(
        `system config set network.internal.vlan ${internalSubnet.split('.')[2]}`,
        60_000,
      );

      // PUBLISHED from the working tree, not imported from whatever the rig's
      // registry holds — otherwise this suite could report on code that is not
      // the code under test.
      progress('publishing local modules', 'modules published');
      await net.publishModule(KNOT_DIR);
      await net.publishModule(CADDY_INTERNAL_DIR);

      progress.done('container service ready');
    } catch (err) {
      fail('service', err);
    }
  }, 900_000);

  // ── Stage 2: a system that exists BEFORE the resolver ────────────────────
  test('stage 2: an early system is provisioned before the resolver exists', async () => {
    requireStage('service');
    try {
      progress(`deploying ${EARLY_MODULE}`, 'early system provisioned');
      await net.celilo(`module import ${EARLY_MODULE}`, 120_000);
      await net.celilo(`module deploy ${EARLY_MODULE}`, 600_000);

      // Pre-assert, so stage 3 cannot pass vacuously. A host that already
      // named the right resolver would make the fan-out assertion meaningless,
      // and the rig deliberately boots every target on a PUBLIC nameserver
      // (packages/e2e/config/routing/target-setup.sh) — a faithful model of a
      // box celilo has not configured yet.
      const before = await net.execOnModuleHost(EARLY_MODULE, 'cat /etc/resolv.conf');
      expect(before.stdout).not.toContain(ASPECT_MARKER);

      progress.done('early system running, unconfigured');
    } catch (err) {
      fail('early', err);
    }
  }, 900_000);

  // ── Stage 3: system-then-provider — the path that works today ────────────
  test('stage 3: deploying the resolver configures the system that already existed', async () => {
    requireStage('early');
    try {
      progress('deploying the internal resolver', 'resolver deployed');
      await net.celilo('module import knot-unbound-internal --accept-aspects', 120_000);
      await net.celilo(`module secret set knot-unbound-internal tsig_key ${TSIG_KEY}`, 60_000);
      await net.celilo(`module config set knot-unbound-internal domain ${DOMAIN}`, 60_000);
      // REQUIRED here even though the manifest marks it optional, and the reason
      // is specific to what this suite proves. `upstream_dns` defaults to
      // 1.1.1.1, which the rig does not have, so unbound answers nothing for
      // external names.
      //
      // Every other suite gets away without it. Terraform provisions each LXC
      // with `nameserver "<knot> <knot> <public>"` — knot plus a PUBLIC
      // FALLBACK — so apt keeps working through the fallback no matter what
      // knot can resolve. The aspect's whole job is to replace that file with
      // knot alone, which removes the fallback. So the moment the aspect
      // actually reaches a host, that host needs knot to have a real upstream.
      //
      // Measured, not guessed: without this line stage 4's caddy-internal
      // deploy dies on "Failed to update apt cache after 5 retries" AFTER the
      // aspect applied cleanly (ok=3 changed=1). That is not a rig artifact —
      // it is the same thing that would happen to a real fleet whose resolver
      // has no working upstream, and it was invisible before only because the
      // aspect never reached hosts created after the resolver (celilo#902).
      await net.celilo(
        `module config set knot-unbound-internal upstream_dns ${publicResolverIp()}`,
        60_000,
      );
      await net.celilo('module deploy knot-unbound-internal', 600_000);

      resolverIp = await targetIpOf('knot-unbound-internal');
      expect(resolverIp).toMatch(/^\d+\.\d+\.\d+\.\d+$/);

      // THE CONTROL. The `on_install` fan-out enumerated the fleet and found
      // this host, because it existed. If this fails, the aspect is broken
      // outright and stage 4 would be reporting the wrong defect.
      progress('checking the early system was configured', 'fan-out reached it');
      await expectResolverConfigured(
        EARLY_MODULE,
        'it existed when the resolver deployed, so the on_install fan-out covered it',
      );

      progress.done('fan-out reached the pre-existing system');
    } catch (err) {
      fail('fanout', err);
    }
  }, 900_000);

  // ── Stage 4: provider-then-system — THE GATE ─────────────────────────────
  test('stage 4: a system provisioned after the resolver is configured too', async () => {
    requireStage('fanout');
    try {
      progress(`deploying ${LATE_MODULE}`, 'late system provisioned');
      await net.celilo(`module import ${LATE_MODULE}`, 120_000);
      await net.celilo(`module config set ${LATE_MODULE} hostnames '["${FQDN}"]'`, 60_000);
      await net.celilo(`module deploy ${LATE_MODULE}`, 600_000);

      // This host did not exist when the resolver deployed, so no fan-out has
      // ever included it. Nothing in celilo re-runs one, and nothing reports
      // the gap — the deploy above succeeds and the fleet looks healthy.
      progress('checking the late system was configured', 'convergence reached it');
      await expectResolverConfigured(
        LATE_MODULE,
        'it was created AFTER the resolver deployed — celilo#902',
      );

      progress.done('a system created after the provider is configured');
    } catch (err) {
      fail('late', err);
    }
  }, 900_000);
});
