/**
 * E2E test: base-module aspect fan-out via knot-unbound-internal.
 *
 * This is the Phase 1 validation milestone for v2/CELILO_BASE.md
 * — the focused proof-of-concept that all of SC1–SC6 ship a
 * working end-to-end mechanism. No caddy, no authentik, no
 * forgejo. Pure fan-out.
 *
 * Topology (ISS-0156: resolver now lives in the dmz):
 *   dns-int    10.0.10.53       dmz zone     — runs knot+unbound
 *   dmz-fleet  10.0.10.20       dmz zone     — should get resolv.conf
 *   app-fleet  10.0.20.20       app zone     — should get resolv.conf
 *   sec-fleet  10.0.30.20       secure zone  — should get resolv.conf
 *
 * What the test proves:
 *   1. The knot module is imported WITHOUT --accept-aspects, so its
 *      base-module aspect consent is NOT pre-recorded. At deploy time the
 *      framework emits `aspect.required` and the HEADLESS responder
 *      (respondWith({ aspects: { '*': true } })) approves it — the #262
 *      path that hung the ISS-0156 production cutover until the responder
 *      learned to answer aspect.required.
 *   2. After `module deploy knot-unbound-internal`, the framework
 *      detects the approved aspect (SC4) and fans it out (SC3) to
 *      every non-api_only system in the declared zones.
 *   3. Each fleet system's /etc/resolv.conf contains
 *      `nameserver 10.0.10.53` (the knot server's dmz IP), pushed by
 *      the dns-client-config role. All three fleet systems are in
 *      PROTECTED zones (dmz/app/secure), so the aspect points them at
 *      knot_server_ip directly (only the `internal` zone would use the
 *      dns_ingress_ip — see dns-client-config/tasks/main.yml).
 *
 * Stages use the same `requireStage` skip pattern as other e2e
 * tests so a failure in stage 1 doesn't drown the output.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { network, progress, publicResolverIp } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const MODULE_DIR = join(import.meta.dir, '..');
// iptables too: deployFirewall does `module import iptables`, and the ISS-0156
// egress-NAT change needs the local source — publish it so the import picks up
// local source, not the registry copy.
const IPTABLES_MODULE_DIR = join(import.meta.dir, '..', '..', 'iptables');

const DOMAIN = 'iamtheinternet.org';
// The resolver lives in the dmz now (ISS-0156). Every protected-zone fleet
// system gets this dmz IP as its nameserver via the aspect.
const DNS_IP = '10.0.10.53';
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
      // dns-int and dmz-fleet are both in the dmz, so they go in one .dmz({...}).
      net = await network()
        .dmz({ 'dns-int': DNS_IP, 'dmz-fleet': '10.0.10.20' })
        .app({ 'app-fleet': '10.0.20.20' })
        .secure({ 'sec-fleet': '10.0.30.20' })
        .start();

      // Honest model: the firewall provides the dmz, app, and secure
      // zones before any fleet system is placed in them.
      progress('deploying firewall (provides dmz, app, secure)', 'firewall deployed');
      await net.deployFirewall({ zones: ['dmz', 'app', 'secure'] });

      // Publish the LOCAL knot module so the test picks up the
      // current source (manifest changes, new base-module-aspect
      // tree). Without this, `module import` would pull a stale
      // baked-into-the-registry version. iptables likewise (its local
      // egress-NAT source must back deployFirewall's `module import iptables`).
      progress('publishing local modules', 'modules published');
      await net.publishModule(MODULE_DIR);
      await net.publishModule(IPTABLES_MODULE_DIR);

      progress('adding machines', 'machines added');
      const sshKeyFlag = '--ssh-key-file /root/.ssh/id_ed25519';
      await net.celilo(`machine add ${DNS_IP} --ssh-user root ${sshKeyFlag} --zone dmz`);
      for (const fleet of FLEET_SYSTEMS) {
        await net.celilo(`machine add ${fleet.ip} --ssh-user root ${sshKeyFlag} --zone ${fleet.zone}`);
      }

      progress('importing modules', 'modules imported');
      await net.celilo('module import namecheap');
      // #262 repro + regression: import WITHOUT --accept-aspects, so aspect
      // consent is NOT pre-recorded. The deploy below then emits
      // `aspect.required.knot-unbound-internal.dns-client-config` at deploy time
      // and the headless responder (attached just before deploy) must approve it.
      // Before the responder handled aspect.required this deploy HUNG forever
      // (busInterview timeoutMs:0) — the ISS-0156 cutover failure.
      await net.celilo('module import knot-unbound-internal');

      progress('configuring modules', 'modules configured');
      await net.celilo(
        `module secret set namecheap ddns_passwords '${JSON.stringify({ [DOMAIN]: 'test123' })}'`,
      );
      await net.celilo(`module secret set knot-unbound-internal tsig_key ${TSIG_KEY}`);
      await net.celilo(`module config set knot-unbound-internal upstream_dns ${publicResolverIp()}`);
      await net.celilo(`module config set knot-unbound-internal domain ${DOMAIN}`);

      progress('deploying namecheap (registers dns_registrar capability)', 'namecheap deployed');
      await net.celilo('module deploy namecheap');

      // Attach the headless responder BEFORE deploying: knot's base_module_aspect
      // needs deploy-time consent (aspect.required) since we did NOT
      // --accept-aspects. `aspects: { '*': true }` approves it the way a headless
      // CD pipeline / operator responder would — exercising the exact path that
      // hung in production until the responder learned to answer aspect.required.
      progress('attaching responder (approves aspect consent headlessly)', 'responder attached');
      await net.respondWith({ aspects: { '*': true } });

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
