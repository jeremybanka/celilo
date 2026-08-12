import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

/**
 * celilo-mgr on its OWN control-plane network, deploying a module end-to-end.
 *
 * THE TOPOLOGY THE SUITE COULD NOT EXPRESS. Until now the management container
 * was hardwired to the internal LAN in the compose generator, so every test ran
 * the one topology where "the trusted subnet is network.internal.subnet" was
 * accidentally true. That is why the control-plane bug reached production: there
 * was no test that could disagree with the hardcoded assumption.
 *
 * In production celilo-mgr sits on its own management network while
 * network.internal.subnet describes the semi-trusted LAN. The consequences were
 * silent and in two different subsystems:
 *
 *   - the firewall's trusted sources didn't cover celilo-mgr, so a default-DROP
 *     FORWARD chain could block celilo's own SSH to every deployed box;
 *   - the internal resolver had no split-horizon view for that source, so it
 *     answered NOERROR with ZERO records and names fell through to public DNS,
 *     where celilo-mgr tried to hairpin off its own WAN IP. `apt-get update`
 *     against the celilo-hosted apt repo timed out — three layers from the cause.
 *
 * What this asserts:
 *   1. celilo-mgr on `secure-mgmt` can deploy a module to a segmented zone at all
 *      — the control plane reaches the fleet from off the internal LAN.
 *   2. The firewall's trusted source is the CONTROL-PLANE subnet, not the
 *      internal LAN — i.e. derived from where celilo-mgmt lives.
 *
 * Deliberately NOT asserted here: the split-horizon DNS view. That needs a real
 * dns_internal provider deployed; `split-horizon-views` owns that surface, and
 * the unit tests in dns-internal-functions.test.ts pin the secure-mgmt entry.
 */

const CELILO_MGMT_MODULE_DIR = `${import.meta.dir}/..`;

/** Where the harness puts celilo-mgr when it has its own control-plane network. */
const CONTROL_PLANE_SUBNET = '10.226.120.0/24';
const INTERNAL_SUBNET = '10.226.1.0/24';

describe('control plane on its own network', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('celilo-mgr on secure-mgmt deploys a module and is the trusted firewall source', async () => {
    net = await network()
      .topology('default')
      .managementZone('secure-mgmt')
      .dmz({ caddy: '10.226.10.10' })
      .start();

    // Precondition: celilo-mgr really is off the internal LAN. Without this the
    // test would pass vacuously on the old topology.
    progress('asserting celilo-mgr is off the internal LAN', 'topology confirmed');
    const addr = await net.exec('management', 'ip -4 -o addr show scope global');
    expect(addr.stdout).toContain('10.226.120.');
    expect(addr.stdout).not.toContain('10.226.1.');

    const internal = await net.celilo('system config get network.internal.subnet');
    expect(internal.stdout).toContain(INTERNAL_SUBNET);
    const mgmtSubnet = await net.celilo('system config get network.secure-mgmt.subnet');
    expect(mgmtSubnet.stdout).toContain(CONTROL_PLANE_SUBNET);

    // Tell celilo where its control plane lives, by deploying celilo-mgmt to
    // this box. `trustedSubnets` is derived from this — not from a hardcoded zone.
    // This runs BEFORE the firewall on purpose: celilo-mgmt is the first module
    // deployed in a real fleet, and the firewall's trusted sources are computed
    // when its rules are generated. If the control plane were not yet recorded,
    // that derivation would have nothing to read and would fall back to `internal`.
    progress('publishing + self-deploying celilo-mgmt', 'control plane registered');
    await net.publishModule(CELILO_MGMT_MODULE_DIR);
    await net.celilo('machine add 127.0.0.1 --zone secure-mgmt --earmark celilo-mgmt');
    await net.celilo('module import celilo-mgmt');
    await net.celilo('module config set celilo-mgmt install_docker false');
    await net.celilo('module config set celilo-mgmt install_terraform false');
    await net.celilo('module config set celilo-mgmt db_path /root/.local/share/celilo/celilo.db');
    await net.celilo('module deploy celilo-mgmt', 240_000);

    progress('deploying firewall (provides dmz)', 'firewall deployed');
    await net.deployFirewall({ zones: ['dmz'] });

    // The UPSTREAM firewall. On the `default` topology fw-main holds only RFC1918
    // legs and owns no external edge, so `exposeService` delegates the public half
    // to greenwave — the box that actually knows the fleet's address.
    await net.deployGreenwave();

    // ── Assertion 1: the control plane can actually deploy from off the LAN ──
    progress('deploying a module to the dmz from the control plane', 'module deployed');
    await net.celilo('machine add 10.226.10.10 --ssh-user root');
    await net.celilo('module import namecheap');
    await net.celilo('module import caddy');
    await net.celilo(
      `module secret set namecheap ddns_passwords '{"iamtheinternet.org":"test123"}'`,
    );
    await net.celilo('module config set caddy hostname www');
    await net.celilo(`module config set caddy hostnames '["www.iamtheinternet.org"]'`);
    await net.celilo('module config set caddy acme_email admin@iamtheinternet.org');
    await net.configureAcme();
    await net.celilo('module deploy namecheap');
    await net.celilo('module deploy caddy', 240_000);

    const status = await net.celilo('module status caddy');
    expect(status.stdout).toContain('VERIFIED');

    // ── Assertion 2: trust follows the control plane, not the internal LAN ──
    progress('asserting the firewall trusts the control-plane subnet', 'trust verified');
    const rules = await net.exec(
      'fw-main',
      `iptables-save -t filter | grep -E '^-A FORWARD -s [0-9./]+ -d [0-9./]+ -j ACCEPT' || true`,
    );
    // The control-plane subnet reaches the segmented tier...
    expect(rules.stdout).toContain(`-s ${CONTROL_PLANE_SUBNET} -d 10.226.10.0/24`);
    // ...and the pre-fix behaviour (trusting the internal LAN as a stand-in for
    // "celilo's own network") is gone. This is the line that fails before the fix.
    expect(rules.stdout).not.toContain(`-s ${INTERNAL_SUBNET} -d 10.226.10.0/24`);

    progress.done('control plane on its own network: deploys the fleet and is the trusted source');
  }, 300_000);
});
