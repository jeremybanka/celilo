/**
 * E2E test: base-module aspect fan-out via knot-unbound-internal.
 *
 * This is the Phase 1 validation milestone for v2/CELILO_BASE.md
 * — the focused proof-of-concept that all of SC1–SC6 ship a
 * working end-to-end mechanism. No caddy, no authentik, no
 * forgejo. Pure fan-out.
 *
 * Topology:
 *   dns-int    192.168.0.10     internal zone — runs knot+unbound
 *   dmz-fleet  10.0.10.20       dmz zone     — should get resolv.conf
 *   app-fleet  10.0.20.20       app zone     — should get resolv.conf
 *   sec-fleet  10.0.30.20       secure zone  — should get resolv.conf
 *
 * What the test proves:
 *   1. The knot module imports cleanly with --accept-aspects (SC2).
 *   2. After `module deploy knot-unbound-internal`, the framework
 *      detects the approved aspect (SC4) and fans it out (SC3) to
 *      every non-api_only system in the declared zones.
 *   3. Each fleet system's /etc/resolv.conf contains
 *      `nameserver 192.168.0.10` (the knot server's IP), pushed by
 *      the dns-client-config role.
 *
 * Stages use the same `requireStage` skip pattern as other e2e
 * tests so a failure in stage 1 doesn't drown the output.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { network, progress, publicResolverIp } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const MODULE_DIR = join(import.meta.dir, '..');

const DOMAIN = 'iamtheinternet.org';
const DNS_IP = '192.168.0.10';
const TSIG_KEY = 'Y2VsaWxvLWFzcGVjdC1mYW5vdXQtdGVzdC1rZXk=';

const FLEET_SYSTEMS = [
  { hostname: 'dmz-fleet', ip: '10.0.10.20', zone: 'dmz' },
  { hostname: 'app-fleet', ip: '10.0.20.20', zone: 'app' },
  { hostname: 'sec-fleet', ip: '10.0.30.20', zone: 'secure' },
];

describe('base-module aspect fan-out (knot-unbound-internal)', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(_label: string) {
    if (stageError) throw new Error(`Skipped — prior stage failed (${stageError})`);
  }

  afterAll(async () => {
    await net?.stop();
  });

  // ── Stage 1: bring up topology + deploy knot ────────────────────────────

  test('stage 1: deploy knot-unbound-internal across the fleet', async () => {
    try {
      net = await network()
        .internal({ 'dns-int': DNS_IP })
        .dmz({ 'dmz-fleet': '10.0.10.20' })
        .app({ 'app-fleet': '10.0.20.20' })
        .secure({ 'sec-fleet': '10.0.30.20' })
        .start();

      // Honest model: the firewall provides the dmz, app, and secure
      // zones before any fleet system is placed in them. (internal is
      // pre-seeded.)
      progress('deploying firewall (provides dmz, app, secure)', 'firewall deployed');
      await net.deployFirewall({ zones: ['dmz', 'app', 'secure'] });

      // Publish the LOCAL knot module so the test picks up the
      // current source (manifest changes, new base-module-aspect
      // tree). Without this, `module import` would pull a stale
      // baked-into-the-registry version.
      progress('publishing knot-unbound-internal', 'module published');
      await net.publishModule(MODULE_DIR);

      progress('adding machines', 'machines added');
      const sshKeyFlag = '--ssh-key-file /root/.ssh/id_ed25519';
      await net.celilo(`machine add ${DNS_IP} --ssh-user root ${sshKeyFlag}`);
      for (const fleet of FLEET_SYSTEMS) {
        await net.celilo(`machine add ${fleet.ip} --ssh-user root ${sshKeyFlag}`);
      }

      progress('importing modules', 'modules imported');
      await net.celilo('module import namecheap');
      await net.celilo('module import knot-unbound-internal --accept-aspects');

      progress('configuring modules', 'modules configured');
      await net.celilo(
        `module secret set namecheap ddns_passwords '${JSON.stringify({ [DOMAIN]: 'test123' })}'`,
      );
      await net.celilo(`module secret set knot-unbound-internal tsig_key ${TSIG_KEY}`);
      await net.celilo(`module config set knot-unbound-internal upstream_dns ${publicResolverIp()}`);
      await net.celilo(`module config set knot-unbound-internal domain ${DOMAIN}`);

      progress('deploying namecheap (registers dns_registrar capability)', 'namecheap deployed');
      await net.celilo('module deploy namecheap');

      // Deploying knot triggers its base-module aspect's on_install
      // fan-out. The aspect runs the dns-client-config role on every
      // non-api_only machine in zones {dmz, app, secure, internal} —
      // the three fleet systems above.
      progress('deploying knot-unbound-internal (fans out to fleet)', 'knot deployed');
      await net.celilo('module deploy knot-unbound-internal', 180_000);

      progress.done('stage 1 ok');
    } catch (err) {
      stageError = `deploy: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 240_000);

  // ── Stage 1b: dns_internal handoff — system dns.primary repointed at knot ─

  test(`stage 1b: dns.primary repointed at knot (${DNS_IP})`, async () => {
    requireStage('deploy');
    // knot's on_install performs the dns_internal handoff: it sets the
    // system dns.primary to its own IP (v2/NETWORK_CONFIG_TO_FIREWALL.md D7),
    // demoting the previously-discovered upstream to dns.fallback.
    const primary = await net.celilo('system config get dns.primary');
    expect(primary.stdout).toContain(DNS_IP);
    // The prior upstream (harness-seeded public resolver) is now the fallback.
    const fallback = await net.celilo('system config get dns.fallback');
    expect(fallback.stdout).toContain(publicResolverIp());
  });

  // ── Stage 2: assert resolv.conf landed on every fleet system ────────────

  for (const fleet of FLEET_SYSTEMS) {
    test(`stage 2: ${fleet.hostname} (${fleet.zone}) has nameserver ${DNS_IP} in /etc/resolv.conf`, async () => {
      requireStage('deploy');
      // Wait briefly: the aspect runs at the end of `module deploy`
      // so the file should already be present when we get here, but
      // give Ansible's connection cleanup a moment in case the
      // remote was lagging.
      await net.waitFor(
        async () => {
          const r = await net.exec(fleet.hostname, 'cat /etc/resolv.conf 2>/dev/null');
          return r.exitCode === 0 && r.stdout.includes(`nameserver ${DNS_IP}`);
        },
        15_000,
        `resolv.conf on ${fleet.hostname} contains nameserver ${DNS_IP}`,
      );

      // Inspect the actual contents for sanity.
      const result = await net.exec(fleet.hostname, 'cat /etc/resolv.conf');
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(`nameserver ${DNS_IP}`);
      expect(result.stdout).toContain('Managed by celilo');
    });
  }
});
