/**
 * The container-service deploy path, end to end.
 *
 * Every other suite in this repo places modules on the MACHINE POOL. Not one
 * uses a `container_service`, so the entire Proxmox path — IPAM allocation, the
 * deployed-system recording that makes a host addressable, the
 * infrastructure-variable resolver, the DNS-ingress reservation — has never been
 * executed by a test. `cele2e run --all` goes green without touching any of it,
 * and the deploy output announces this on every single run:
 *
 *   (auto-managed, not applicable this deploy: vmid, target_node, lxc_template,
 *    target_ip, gateway, vlan, dns_ingress_ip)
 *
 * Same shape as the defect behind the 2026-08-14 outage: a gate structurally
 * unable to observe the failing case, reporting success with confidence.
 *
 * **No machine is added for the module's zone.** That is the point — celilo
 * prefers a container service over the machine pool, so the absence of a machine
 * is what forces the container path. If someone later adds one, these assertions
 * would quietly start testing the old path again, which is why the test asserts
 * on the ALLOCATED address rather than merely on the deploy succeeding.
 *
 * What makes this real rather than a mock: creating an LXC against the simulator
 * starts an actual container on the requested zone network at the address IPAM
 * chose, running sshd from the same image the machine pool uses. So "Ansible
 * configured the host" means a host was genuinely configured.
 */

import { afterAll, describe, expect, test } from 'bun:test';
// PROXMOX_SIM_IP is imported rather than written out: a literal here pins an
// address to a role and drifts the moment the address plan moves.
import { PROXMOX_SIM_IP, ZONE_GATEWAYS, ZONE_SUBNETS, network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

/**
 * Credentials are flag/env only by design, never an interview question, so they
 * go on the command line. Any value works: the fake reports whoever the token
 * claims to be.
 */
const TOKEN_ID = 'celilo@pve!e2e';
const TOKEN_SECRET = '00000000-0000-0000-0000-000000000000';

const SERVICE = 'Proxmox E2E';
/** Simplest module in the tree, and it needs no capabilities. */
const MODULE = 'homebridge';
/** The zone homebridge declares. */
const ZONE = 'app';

describe('deploying through a container service', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('provisions a container and deploys onto it', async () => {
    net = await network().managementZone('secure-mgmt').withProxmoxSim().start();

    // `service add proxmox` is entirely bus-interview driven, so it answers
    // headlessly like everything else — an open question (D7) that needed no
    // celilo change. A test-only bypass would have been a prohibited cheat.
    progress('staging interview answers', 'responder attached');
    await net.respondWith({
      interview: {
        'service-add:proxmox.name': SERVICE,
        'service-add:proxmox.zones': ['app'],
        'service-add:proxmox.ip_address': PROXMOX_SIM_IP,
        'service-add:proxmox.port': '8006',
        'service-add:proxmox.default_target_node': 'pve1',
        'service-add:proxmox.storage': 'local-lvm',
        // Deliberately the template the fake's STORAGE already holds, not the
        // newest the catalog advertises: `templateExists` is a substring match
        // over storage content, and matching it models the ordinary operator
        // case (template already downloaded) without dragging the download flow
        // into this test.
        'service-add:proxmox.lxc_template': 'ubuntu-22.04-standard_22.04-1_amd64.tar.zst',
        // No VM templates exist and none is wanted — group 6 is out of scope.
        // Declining the build then asks for a name; blank skips it.
        'service-add:proxmox.vm_template_build': false,
        'service-add:proxmox.vm_template_manual': '',
      },
    });

    progress('adding the proxmox container service', 'service added');
    await net.celilo(
      `service add proxmox --api-token-id '${TOKEN_ID}' --api-token-secret '${TOKEN_SECRET}'`,
      120_000,
    );

    // `service add` verifies as part of adding, and verification is where
    // privilege separation is inferred — from the permission COUNT, which is why
    // the fake returns a full non-separated set rather than only the eleven
    // permissions it strictly needs (D5). A separated token lands here as
    // "Status: Unverified", so asserting Verified asserts that too.
    //
    // Read from `service list` rather than by calling `service verify <x>`,
    // because that command takes the service ID (`proxmox-e2e`) while this test
    // knows the display name, and deriving one from the other in a test just
    // encodes a slug rule that is not this test's business.
    progress('confirming the service verified', 'service verified');
    const services = await net.celilo('service list', 60_000);
    expect(services.stdout).toContain(SERVICE);
    expect(services.stdout).toContain('Verified');

    // The zone's network config. The machine-pool path never needs any of it —
    // a machine arrives already addressed — so no existing suite sets it, and
    // its absence is the first thing the container path trips over: first IPAM
    // has nothing to allocate from, then the Terraform template has no
    // `$self:vlan` or `$self:gateway`.
    //
    // Every value comes from the rig's own address plan rather than being
    // written out. The VLAN tag is the subnet's third octet, which is how the
    // rig already numbers its zones (10.226.20.0/24 → tag 20) — so the two
    // cannot drift apart.
    const subnet = ZONE_SUBNETS[ZONE];
    const vlan = subnet.split('.')[2];
    progress('configuring the zone network', 'zone configured');
    await net.celilo('system config set network.bridge vmbr0', 60_000);
    await net.celilo(`system config set network.${ZONE}.subnet "${subnet}"`, 60_000);
    await net.celilo(`system config set network.${ZONE}.gateway "${ZONE_GATEWAYS[ZONE]}"`, 60_000);
    await net.celilo(`system config set network.${ZONE}.vlan ${vlan}`, 60_000);

    progress('importing the module', 'module imported');
    await net.celilo(`module import ${MODULE}`, 120_000);

    // The deploy: no machine exists in `app`, so placement must choose the
    // container service and provision one.
    progress('deploying through the container service', 'deployed onto a provisioned container');
    await net.celilo(`module deploy ${MODULE}`, 300_000);

    // --- what the machine-pool path structurally cannot assert ---------------
    //
    // Everything below is only true if a container was ALLOCATED and PROVISIONED.
    // On the machine pool these values are the ones the deploy reports as "not
    // applicable", so no existing suite can check any of them.

    // 1. The deployed-system record. `module status` reads placement LIVE from
    //    Proxmox, so this asserts the full round trip: celilo asks the
    //    simulator where the guest lives and is told the truth.
    progress('checking the deployed-system record', 'placement recorded');
    const status = await net.celilo(`module status ${MODULE}`, 60_000);
    expect(status.stdout).toContain('INSTALLED');
    expect(status.stdout).toMatch(/vmid \d+/);
    expect(status.stdout).toContain(`zone ${ZONE}`);

    // 2. `target_ip` reached the generated Ansible inventory. This is the value
    //    IPAM allocated before Terraform ran, carried through the
    //    infrastructure-variable resolver into host_vars — the chain that
    //    `IPAM allocation not found` reports the loss of.
    progress('checking target_ip reached host_vars', 'inventory carries the address');
    // NO `$(...)` here on purpose: dockerExec wraps the command for an outer
    // host shell, which would evaluate the substitution before it ever reached
    // the container — the documented foot-gun, and it returned an empty string
    // rather than an error, which read as "target_ip is missing".
    const hostVars = await net.exec(
      'management',
      `grep -rh "^target_ip:" /root/.local/share/celilo/modules/${MODULE}/generated`,
    );
    const targetIp = hostVars.stdout.replace('target_ip:', '').trim();
    expect(targetIp).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
    // Inside the zone it was placed in, not merely any address.
    expect(targetIp.startsWith(subnet.split('.').slice(0, 3).join('.'))).toBe(true);

    // 3. Ansible genuinely reached the host. The deploy succeeding already
    //    implies it, but only by inference; SSHing to the same address from the
    //    same box Ansible used proves the provisioned container is a real,
    //    reachable machine rather than a bookkeeping entry.
    progress('checking the provisioned host is reachable', 'host answers over SSH');
    const ssh = await net.exec(
      'management',
      `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=10 root@${targetIp} 'hostname'`,
    );
    expect(ssh.stdout.trim()).toBeTruthy();

    // 3b. …and the same host is reachable WITHOUT the test knowing how it came
    //     to exist. `exec('<name>', …)` would fail here: there is no compose
    //     service for a host celilo provisioned. This is what lets a suite run
    //     either way, which is the prerequisite for celilo#815's conversions.
    progress('reaching the host without knowing its provenance', 'host resolved');
    const host = await net.moduleHost(MODULE);
    expect(host.reach).toBe('plain');
    expect(host.vmid).toBeGreaterThan(0);

    const viaHelper = await net.execOnModuleHost(MODULE, 'hostname');
    expect(viaHelper.stdout.trim()).toBe(ssh.stdout.trim());

    // 4. TEARDOWN. `terraform destroy` and the provisioner's `destroyGuest` have
    //    no coverage anywhere else: on the machine pool `module remove` tears
    //    down no infrastructure, because the deploy never created any. Here the
    //    container must actually stop existing.
    //
    //    Asked of the SIMULATOR rather than the host, because the simulator is
    //    the thing holding the Docker socket — and it is also the honest place
    //    to ask, since it is what created the container in the first place.
    progress('reading the provisioned vmid', 'vmid known');
    const placement = await net.celilo(`module status ${MODULE}`, 60_000);
    const vmid = /vmid (\d+)/.exec(placement.stdout)?.[1];
    expect(vmid).toBeTruthy();

    const before = await net.exec(
      'proxmox-sim',
      `docker ps -a --filter name=celilo-e2e-lxc-${vmid} --format {{.Names}}`,
    );
    // Pre-assert, so "it is gone afterwards" cannot pass vacuously.
    expect(before.stdout).toContain(`celilo-e2e-lxc-${vmid}`);

    progress('removing the module', 'module removed');
    await net.celilo(`module remove ${MODULE} --force`, 300_000);

    progress('checking the container is gone', 'container destroyed');
    const after = await net.exec(
      'proxmox-sim',
      `docker ps -a --filter name=celilo-e2e-lxc-${vmid} --format {{.Names}}`,
    );
    expect(after.stdout).not.toContain(`celilo-e2e-lxc-${vmid}`);

    progress.done('container provisioned, deployed onto, and destroyed');
  }, 1_200_000);
});
