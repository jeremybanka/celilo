/**
 * The private ingress, provisioned the way production provisions it.
 *
 * `caddy-internal-private.test.ts` places every module on the MACHINE POOL, so
 * celilo reports `Terraform skipped (using existing machine)` and the module's
 * `terraform/main.tf.tpl` is never rendered. That suite passed 9/9 while the
 * template was pinned to the wrong zone, and the defect reached production
 * through it (celilo#879).
 *
 * This suite exists to make that class of bug observable. No machine is added
 * for `dmz` — the absence is the point, because it forces placement onto the
 * container service and runs Terraform for real.
 *
 * WHY THE GATEWAY IS THE ASSERTION. `packages/e2e/src/proxmox-provisioner.ts`
 * attaches a guest to the rig network chosen by `zoneForGateway(net.gw)` —
 * deliberately keyed off the RENDERED GATEWAY rather than the VLAN tag. So a
 * template naming the wrong zone hands the provisioner one zone's gateway and
 * another zone's address.
 *
 * VERIFIED by reintroducing the literal and re-running. Terraform is handed:
 *
 *   net0 = "name=eth0,bridge=vmbr0,gw=10.226.1.254,tag=1,ip=10.226.10.11/24"
 *
 * an `internal` gateway on a `dmz` address — the same shape that reached
 * production as `10.0.10.14/24` with `gw = 192.168.0.1`. Note where it dies:
 * the rig fails at CREATION (`docker: no configured subnet or ip-range contain
 * the IP address 10.226.10.11`), not at the SSH wait, because Docker refuses an
 * address outside the chosen network's subnet where real Proxmox creates the
 * container happily and only fails 180s later in the SSH wait. The simulator is
 * STRICTER than production here: same cause, caught earlier and more legibly.
 * The reachability assertion below is therefore a backstop rather than the
 * tripwire — do not weaken it on the assumption that creation always catches
 * this, since a topology whose zones share a subnet would let creation succeed.
 *
 * Both modules deployed here declare `dmz` and both had the defect:
 * caddy-internal's manifest said dmz while its template said internal, and
 * knot-unbound-internal carries the identical mismatch (found by the sweep in
 * the same pass, never fired only because the fleet runs technitium instead).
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

const MODULES_DIR = join(import.meta.dir, '..', '..');
const CADDY_INTERNAL_DIR = join(MODULES_DIR, 'caddy-internal');
const KNOT_DIR = join(MODULES_DIR, 'knot-unbound-internal');

/** Flag/env only by design — never an interview question. Any value works. */
const TOKEN_ID = 'celilo@pve!e2e';
const TOKEN_SECRET = '00000000-0000-0000-0000-000000000000';
const SERVICE = 'Proxmox E2E';

/** The zone BOTH modules declare, and the one whose derivation is under test. */
const ZONE = 'dmz';
const DOMAIN = 'iamtheinternet.org';
const FQDN = `vpn.${DOMAIN}`;
const TSIG_KEY = 'Y2VsaWxvLWludGVybmFsLWRucy10ZXN0LWtleQ==';

const dmzPrefix = (): string => ZONE_SUBNETS[ZONE].split('.').slice(0, 3).join('.');

describe('caddy-internal provisioned through a container service', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('renders its own zone, and the provisioned host is reachable', async () => {
    net = await network().managementZone('secure-mgmt').withProxmoxSim().start();

    progress('staging interview answers', 'responder attached');
    await net.respondWith({
      interview: {
        'service-add:proxmox.name': SERVICE,
        'service-add:proxmox.zones': [ZONE],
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

    // The zone's network config, from the rig's own address plan. The VLAN tag
    // is the subnet's third octet, which is how the rig numbers its zones, so
    // the two cannot drift. `$self:vlan` / `$self:gateway` resolve from these
    // via the module's declared zone — the mechanism under test.
    const subnet = ZONE_SUBNETS[ZONE];
    const vlan = subnet.split('.')[2];
    progress('configuring the zone network', 'zone configured');
    await net.celilo('system config set network.bridge vmbr0', 60_000);
    await net.celilo(`system config set network.${ZONE}.subnet "${subnet}"`, 60_000);
    await net.celilo(`system config set network.${ZONE}.gateway "${ZONE_GATEWAYS[ZONE]}"`, 60_000);
    await net.celilo(`system config set network.${ZONE}.vlan ${vlan}`, 60_000);

    // The `internal` zone is configured too, and it is NOT incidental. Without
    // it a template naming `$system:network.internal.*` fails at GENERATION
    // ("System variable not found") — which catches the defect, but by a rig
    // artifact rather than by the mechanism that broke production. Production
    // had internal configured, so generation succeeded there and the container
    // was built with a gateway from the wrong zone; it died in the SSH wait.
    // Configuring it here makes the reachability assertion below the real gate,
    // failing for the same reason the real deploy did (Rule 7.6 — verified by
    // reintroducing the literal and watching this test go red at step 4).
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

    // The resolver first: caddy-internal's on_install THROWS without a
    // dns_internal provider, so without this the deploy below would fail for a
    // reason that has nothing to do with the template.
    // PUBLISHED from the working tree, not imported from whatever the rig's
    // registry happens to hold. Without this the suite could deploy a stale
    // copy and report on code that is not the code under test.
    progress('publishing local modules', 'modules published');
    await net.publishModule(KNOT_DIR);
    await net.publishModule(CADDY_INTERNAL_DIR);

    progress('deploying the internal resolver', 'resolver deployed');
    await net.celilo('module import knot-unbound-internal --accept-aspects', 120_000);
    await net.celilo(`module secret set knot-unbound-internal tsig_key ${TSIG_KEY}`, 60_000);
    await net.celilo(`module config set knot-unbound-internal domain ${DOMAIN}`, 60_000);
    // REQUIRED, and this suite passed for a long time without it only because of
    // a bug. `upstream_dns` defaults to 1.1.1.1, which the rig does not have, so
    // unbound answers nothing for external names.
    //
    // Terraform provisions each LXC with `nameserver "<knot> <knot> <public>"` —
    // knot plus a PUBLIC FALLBACK — so caddy-internal's apt worked through the
    // fallback no matter what knot could resolve. knot's dns-client-config aspect
    // exists to replace that file with knot alone, which removes the fallback...
    // but caddy-internal is created AFTER the resolver, and until celilo#902 the
    // aspect never reached systems created after their provider deployed. So the
    // aspect never ran here, the fallback survived, and apt kept working.
    //
    // With celilo#902 fixed the aspect does reach this host, and without this line
    // the deploy dies on "Failed to update apt cache after 5 retries" AFTER the
    // aspect applies cleanly (ok=3 changed=1). Measured, not predicted. Fifteen
    // other suites already set this; this one did not need to, for the wrong reason.
    await net.celilo(
      `module config set knot-unbound-internal upstream_dns ${publicResolverIp()}`,
      60_000,
    );
    await net.celilo('module deploy knot-unbound-internal', 600_000);

    progress('deploying the private ingress', 'ingress deployed');
    await net.celilo('module import caddy-internal', 120_000);
    await net.celilo(`module config set caddy-internal hostnames '["${FQDN}"]'`, 60_000);
    await net.celilo('module deploy caddy-internal', 600_000);

    // --- what the machine-pool suite structurally cannot assert -------------

    // 1. Placement is what the manifest declares, read LIVE from the simulator.
    progress('checking placement', 'placed in dmz');
    const status = await net.celilo('module status caddy-internal', 60_000);
    expect(status.stdout).toContain(`zone ${ZONE}`);
    expect(status.stdout).toMatch(/vmid \d+/);

    // 2. The address IPAM allocated is inside the declared zone's subnet, and
    //    reached the generated inventory.
    progress('checking the allocated address', 'address is in dmz');
    const hostVars = await net.exec(
      'management',
      'grep -rh "^target_ip:" /root/.local/share/celilo/modules/caddy-internal/generated',
    );
    const targetIp = hostVars.stdout.replace('target_ip:', '').trim();
    expect(targetIp).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
    expect(targetIp.startsWith(dmzPrefix())).toBe(true);

    // 3. THE GATE. The rendered gateway is the DECLARED zone's, not a literal
    //    one. Read from the generated Terraform rather than inferred, so a
    //    failure names the defect instead of a symptom.
    progress('checking the rendered gateway follows the zone', 'template is zone-aware');
    const rendered = await net.exec(
      'management',
      'grep -rh "gw " /root/.local/share/celilo/modules/caddy-internal/generated/terraform/main.tf',
    );
    expect(rendered.stdout).toContain(ZONE_GATEWAYS[ZONE]);

    // 4. …and the consequence, which is what actually broke production: with
    //    the wrong gateway the provisioner attaches the guest to another zone's
    //    network and this SSH times out exactly as the real deploy did.
    progress('checking the provisioned host is reachable', 'host answers over SSH');
    const ssh = await net.exec(
      'management',
      `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=10 root@${targetIp} 'hostname'`,
    );
    expect(ssh.stdout.trim()).toBeTruthy();

    progress.done('the private ingress provisions into its declared zone and is reachable');
  }, 1_800_000);
});
