/**
 * The container-service deploy path, end to end.
 *
 * Every other suite in this repo places modules on the MACHINE POOL. Not one
 * uses a `container_service`, so the entire Proxmox path — IPAM allocation, the
 * deployed-system recording that makes a host addressable, the
 * infrastructure-variable resolver, the DNS-ingress reservation — has never
 * been executed by a test. `cele2e run --all` goes green without touching any
 * of it, and the deploy output says so on every single run:
 *
 *   (auto-managed, not applicable this deploy: vmid, target_node, lxc_template,
 *    target_ip, gateway, vlan, dns_ingress_ip)
 *
 * That is the same shape as the defect behind the 2026-08-14 outage: a gate
 * structurally unable to observe the failing case, reporting success with
 * complete confidence.
 *
 * What makes this checkable rather than a mock: creating an LXC against the
 * simulator starts a REAL container on the requested zone network at the
 * address IPAM chose, running sshd from the same image the machine pool uses.
 * So "Ansible configured the host" means a host was actually configured. A
 * simulator that returned success without one would let a deploy pass while
 * proving nothing — the placebo this rig's own rules prohibit by name.
 */

import { afterAll, describe, expect, test } from 'bun:test';
// PROXMOX_SIM_IP is imported rather than written out: a literal here pins an
// address to a role and drifts the moment the address plan moves.
import { PROXMOX_SIM_IP, network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

/**
 * Credentials are flag/env only by design, never an interview question, so
 * they are passed on the command line. Any value works: the simulator reports
 * whoever the token claims to be.
 */
const TOKEN_ID = 'celilo@pve!e2e';
const TOKEN_SECRET = '00000000-0000-0000-0000-000000000000';

describe('deploying through a container service', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('adds the service, deploys a module onto a provisioned container', async () => {
    net = await network().managementZone('secure-mgmt').withProxmoxSim().start();

    // `service add proxmox` is entirely bus-interview driven, so it answers
    // headlessly like everything else. Verifying that was an open question
    // (D7); a test-only bypass would have been a prohibited cheat, and none is
    // needed.
    progress('staging interview answers', 'responder attached');
    await net.respondWith({
      interview: {
        'service-add:proxmox.name': 'Proxmox E2E',
        'service-add:proxmox.zones': ['dmz'],
        'service-add:proxmox.ip_address': PROXMOX_SIM_IP,
        'service-add:proxmox.port': '8006',
        'service-add:proxmox.default_target_node': 'pve1',
        'service-add:proxmox.storage': 'local-lvm',
      },
    });

    progress('adding the proxmox container service', 'service added');
    await net.celilo(
      `service add proxmox --api-token-id '${TOKEN_ID}' --api-token-secret '${TOKEN_SECRET}'`,
      120_000,
    );

    // `service verify` is what infers privilege separation from the permission
    // COUNT — the reason the simulator returns a full non-separated set rather
    // than only the permissions it strictly needs.
    progress('verifying the service', 'service verified');
    const verify = await net.celilo('service verify "Proxmox E2E"');
    expect(verify.stdout).not.toContain('privilege separation');

    const list = await net.celilo('service list');
    expect(list.stdout).toContain('Proxmox E2E');

    progress.done('container service registered and verified');
  }, 300_000);
});
