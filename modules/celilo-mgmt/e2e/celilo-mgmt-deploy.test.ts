import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

/**
 * celilo-mgmt self-deploy — the real bootstrap path + progressive
 * disclosure, end-to-end (openspec/specs/progressive-zone-disclosure/spec.md,
 * openspec/specs/bootstrap-meta-package/spec.md).
 *
 * A management box deploys celilo-mgmt to ITSELF over Ansible's LOCAL
 * connection — `machine add 127.0.0.1 --local` (no SSH, no key), inventory
 * `ansible_connection=local`. This is exactly what `apt install
 * celilo-bootstrap`'s postinst does. (celilo-mgmt always self-deploys;
 * there's no "deploy a management server to a remote box" case.)
 *
 * Asserts:
 *   1. NON-INTERACTIVE — no responder is started, so an empty deploy
 *      interview is required (otherwise the deploy hangs and times out).
 *   2. LOCAL CONNECTION — the deploy succeeds against 127.0.0.1 with no
 *      SSH key, proving `ansible_connection=local` works.
 *   3. DISCOVERY — on_install set network.internal.* + dns.* and GENERATED
 *      the fleet ssh key (ssh.public_key — never seeded by the harness).
 *   4. PROGRESSIVE DISCLOSURE — dmz is absent until a firewall provides it.
 */

// The module source dir (parent of this e2e/ dir) — published to the e2e
// registry so the deploy uses the current local source.
const CELILO_MGMT_MODULE_DIR = `${import.meta.dir}/..`;

describe('celilo-mgmt self-deploy (local connection)', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('self-deploys over the local connection, discovers network, discloses zones progressively', async () => {
    net = await network().start();

    // Progressive disclosure precondition: dmz must NOT exist yet — no
    // firewall has been deployed.
    progress('asserting dmz absent before any firewall', 'dmz absent confirmed');
    const dmzBefore = await net.celilo('system config get network.dmz.subnet', { check: false });
    expect(dmzBefore.exitCode).not.toBe(0);

    progress('publishing celilo-mgmt to the e2e registry', 'module published');
    await net.publishModule(CELILO_MGMT_MODULE_DIR);

    // Register THIS box via the LOCAL connection — 127.0.0.1 implies the
    // local connection (no SSH, no key). --zone internal is explicit
    // (127.0.0.1 matches no zone subnet, and no firewall has run yet).
    // This is the exact command celilo-bootstrap's postinst runs.
    progress('registering self (127.0.0.1, local connection)', 'self registered');
    await net.celilo('machine add 127.0.0.1 --zone internal --earmark celilo-mgmt');

    progress('importing + configuring celilo-mgmt', 'module configured');
    await net.celilo('module import celilo-mgmt');
    // Keep it light: skip Docker/Terraform installs.
    await net.celilo('module config set celilo-mgmt install_docker false');
    await net.celilo('module config set celilo-mgmt install_terraform false');
    // on_install runs on the controller (== this box, for a self-deploy)
    // and writes discovered config + the generated key to config.db_path.
    // Point it at this box's actual celilo DB so the test observes it.
    await net.celilo('module config set celilo-mgmt db_path /root/.local/share/celilo/celilo.db');

    // No responder is started — an empty interview is the whole point.
    progress('deploying celilo-mgmt to self (non-interactive, local)', 'celilo-mgmt deployed');
    await net.celilo('module deploy celilo-mgmt', 240_000);

    progress('verifying discovery wrote network + DNS + fleet key', 'discovery verified');
    const internal = await net.celilo('system config get network.internal.subnet');
    expect(internal.stdout).toContain('10.226.1.0/24');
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
    expect(dmzAfterFw.stdout).toContain('10.226.10.0/24');

    progress.done('celilo-mgmt self-deploy: local connection + discovery + progressive disclosure');
  }, 300_000);
});
