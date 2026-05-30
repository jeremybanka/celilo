import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

/**
 * celilo-mgmt deploy — the progressive-disclosure feature end-to-end
 * (v2/NETWORK_CONFIG_TO_FIREWALL.md).
 *
 * Asserts:
 *   1. celilo-mgmt deploys NON-INTERACTIVELY — no responder is started,
 *      so if the deploy emitted any config/secret interview event it
 *      would hang and time out. Success proves the interview is empty.
 *   2. on_install DISCOVERED the network: network.internal.* + dns.* are
 *      set, and a fleet SSH key was GENERATED (ssh.public_key — which the
 *      harness never seeds, so its presence can only come from celilo-mgmt).
 *   3. PROGRESSIVE DISCLOSURE: dmz does not exist until a firewall provides
 *      it. Before deployFirewall, `network.dmz.subnet` is absent; after,
 *      it's present.
 */

const MGMT_TARGET_IP = '192.168.0.50';
// The module source dir (parent of this e2e/ dir) — published to the e2e
// registry so the deploy uses the current local source.
const CELILO_MGMT_MODULE_DIR = `${import.meta.dir}/..`;

describe('celilo-mgmt deploy', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('deploys non-interactively, discovers network, and discloses zones progressively', async () => {
    net = await network().internal({ 'celilo-mgr': MGMT_TARGET_IP }).start();

    // Progressive disclosure precondition: dmz must NOT exist yet — no
    // firewall has been deployed.
    progress('asserting dmz absent before any firewall', 'dmz absent confirmed');
    const dmzBefore = await net.celilo('system config get network.dmz.subnet', { check: false });
    expect(dmzBefore.exitCode).not.toBe(0);

    progress('publishing celilo-mgmt to the e2e registry', 'module published');
    await net.publishModule(CELILO_MGMT_MODULE_DIR);

    progress('adding the management target machine', 'machine added');
    await net.celilo(
      `machine add ${MGMT_TARGET_IP} --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --earmark celilo-mgmt`,
    );

    progress('importing + configuring celilo-mgmt', 'module configured');
    await net.celilo('module import celilo-mgmt');
    // Keep the target light: skip Docker/Terraform installs (not needed to
    // exercise discovery + the empty interview).
    await net.celilo('module config set celilo-mgmt install_docker false');
    await net.celilo('module config set celilo-mgmt install_terraform false');
    // on_install runs on the celilo CONTROLLER and writes the discovered
    // config (+ generated fleet key) to config.db_path. In production
    // self-deploy controller == target, so db_path IS the controller's
    // own DB. The e2e management container uses the dev-default data dir,
    // so point db_path there — otherwise on_install would write to a
    // separate DB and this test couldn't observe the discovery.
    await net.celilo(
      'module config set celilo-mgmt db_path /root/.local/share/celilo/celilo.db',
    );

    // No responder is started — an empty interview is the whole point.
    progress('deploying celilo-mgmt (non-interactive)', 'celilo-mgmt deployed');
    await net.celilo('module deploy celilo-mgmt', 240_000);

    progress('verifying discovery wrote network + DNS + fleet key', 'discovery verified');
    const internal = await net.celilo('system config get network.internal.subnet');
    expect(internal.stdout).toContain('192.168.0.0/24');
    const dnsPrimary = await net.celilo('system config get dns.primary');
    expect(dnsPrimary.stdout.replace(/dns\.primary\s*=\s*/, '').trim().length).toBeGreaterThan(0);
    // The harness never seeds ssh.public_key — its presence proves
    // celilo-mgmt's on_install generated the fleet key.
    const sshKey = await net.celilo('system config get ssh.public_key');
    expect(sshKey.stdout).toContain('ssh-ed25519');

    // dmz STILL absent — celilo-mgmt does not provide it.
    progress('asserting dmz still absent after celilo-mgmt', 'dmz still absent');
    const dmzAfterMgmt = await net.celilo('system config get network.dmz.subnet', {
      check: false,
    });
    expect(dmzAfterMgmt.exitCode).not.toBe(0);

    // Deploy the firewall → dmz comes into existence (progressive disclosure).
    progress('deploying firewall to provide dmz', 'dmz unlocked');
    await net.deployFirewall({ zones: ['dmz'] });
    const dmzAfterFw = await net.celilo('system config get network.dmz.subnet');
    expect(dmzAfterFw.stdout).toContain('10.0.10.0/24');

    progress.done('celilo-mgmt: empty interview + discovery + progressive disclosure');
  }, 300_000);
});
