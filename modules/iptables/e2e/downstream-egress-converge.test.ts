/**
 * The outage, as a test (openspec/changes/firewall-converge-safety).
 *
 * A `module deploy caddy` took the whole fleet offline. The firewall converge
 * renders the COMPLETE ruleset and applies it atomically, so anything the
 * renderer does not emit ceases to exist — and on a DOWNSTREAM firewall (no WAN
 * of its own, default route via an upstream router) the renderer emitted
 * `-A FORWARD -o <uplink> -j ACCEPT` and no POSTROUTING at all, on the reasoning
 * that "upstream does it". Every zone lost internet the moment a deploy
 * converged, and the failure surfaced two modules away as a DDNS timeout.
 *
 * The suite had no downstream-firewall coverage, which is why nothing caught it:
 * the caddy tests all run the `direct-internet` topology, where fw-main owns a
 * WAN interface and takes the blanket-MASQUERADE path. This test runs the
 * DEFAULT topology, where fw-main has only RFC1918 legs and routes out through
 * fw-isp — the production shape.
 *
 * ONE thing here is deliberately made stricter than the shared simulator: the
 * test deletes fw-isp's static routes back to the zone subnets. The simulator
 * installs them at boot, so un-SNAT'd zone traffic gets answered anyway and the
 * reachability assertion below would pass with or without the fix. A real
 * consumer ISP router has no such routes — it NATs its own LAN and knows nothing
 * of the zone subnets — which is exactly why the downstream firewall must
 * translate for itself. Raising the simulator's fidelity is what lets this test
 * fail; it is not a cheat in the other direction.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  SIMULATOR_IPS,
  ZONE_SUBNETS,
  greenwaveRouterIp,
  network,
  progress,
  publicResolverIp,
} from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const IPTABLES_MODULE_DIR = join(import.meta.dir, '..');
const KNOT_MODULE_DIR = join(import.meta.dir, '..', '..', 'knot-unbound-internal');

const DOMAIN = 'iamtheinternet.org';
const DNS_IP = '10.226.10.53';
const CADDY_IP = '10.226.10.10';
const TSIG_KEY = 'Y2VsaWxvLWludGVybmFsLWRucy10ZXN0LWtleQ==';

/** A public simulator on `internet-external` — the far side of both firewalls. */
const PUBLIC_TARGET = SIMULATOR_IPS.ISITUP;

describe('downstream firewall keeps its zones on the internet across a converge', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(stage: string) {
    if (stageError) throw new Error(`Skipped: ${stage} stage failed — ${stageError}`);
  }

  /** Can a box in the dmz reach the simulated public internet? */
  async function dmzReachesInternet(): Promise<boolean> {
    const r = await net.exec(
      'dns-int',
      `curl -s -o /dev/null --max-time 5 -w '%{http_code}' http://${PUBLIC_TARGET}:8080/ || true`,
    );
    return /^[1-5]\d\d$/.test(r.stdout.trim());
  }

  afterAll(async () => {
    await net?.stop();
  });

  test('a converge on a firewall with no external edge does not cut the zones off', async () => {
    try {
      // DEFAULT topology: fw-main has internal/dmz/app/secure legs and no WAN.
      net = await network().dmz({ 'dns-int': DNS_IP, caddy: CADDY_IP }).start();

      progress('publishing local modules', 'modules published');
      await net.publishModule(IPTABLES_MODULE_DIR);
      await net.publishModule(KNOT_MODULE_DIR);

      progress('deploying firewall (provides dmz)', 'firewall deployed');
      await net.deployFirewall();

      // Model a real upstream. See the header: without this the simulator
      // answers un-SNAT'd zone traffic and the regression cannot show.
      progress('removing the upstream router zone back-routes', 'upstream router is realistic');
      for (const zone of ['dmz', 'app', 'secure'] as const) {
        await net.exec('fw-isp', `ip route del ${ZONE_SUBNETS[zone]} 2>/dev/null || true`);
      }
      const routes = await net.exec('fw-isp', 'ip route show');
      expect(routes.stdout).not.toContain(ZONE_SUBNETS.dmz);

      // BASELINE. The provider deployment has converged egress NAT. Before a
      // consumer changes the registry and converges again, prove that traffic
      // reaches the internet; otherwise the later assertion proves nothing.
      progress('baseline: dmz reaches the internet after provider converge', 'baseline confirmed');
      await net.waitFor(dmzReachesInternet, 60_000, 'dmz egress before converge');

      // Deploy a module that exposes a service. Its `exposeService` is what
      // triggers the converge — the same trigger as the caddy deploy that took
      // the fleet down. Nothing about this module is special; the converge is.
      progress('adding the dmz machine', 'machine added');
      await net.celilo(
        `machine add ${DNS_IP} --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone dmz`,
      );

      // The UPSTREAM firewall. On this topology fw-main has no external edge, so
      // `exposeService` for a publicly-fronted service delegates the external
      // half to greenwave, which DNATs to fw-main's natIp. Without it, caddy's
      // on_install fails at exposeService before its consumer-triggered converge.
      progress('adding the upstream router', 'upstream router added');
      await net.celilo(`machine add ${greenwaveRouterIp()} --ssh-user root --earmark greenwave`);

      progress('importing modules', 'modules imported');
      await net.celilo('module import namecheap');
      await net.celilo('module import greenwave');
      await net.celilo('module import knot-unbound-internal --accept-aspects');

      progress('configuring modules', 'modules configured');
      await net.celilo(
        `module secret set namecheap ddns_passwords '${JSON.stringify({ [DOMAIN]: 'test123' })}'`,
      );
      await net.celilo(`module secret set knot-unbound-internal tsig_key ${TSIG_KEY}`);
      await net.celilo(
        `module config set knot-unbound-internal upstream_dns ${publicResolverIp()}`,
      );
      await net.celilo(`module config set knot-unbound-internal domain ${DOMAIN}`);
      await net.celilo(`module config set greenwave router_ip ${greenwaveRouterIp()}`);
      await net.celilo('module secret set greenwave router_username admin');
      await net.celilo('module secret set greenwave router_password admin');

      progress('deploying namecheap + the upstream firewall', 'infrastructure deployed');
      await net.celilo('module deploy namecheap');
      await net.celilo('module deploy greenwave');

      progress('deploying a module that converges the firewall', 'converge triggered');
      await net.celilo('module deploy knot-unbound-internal', 180_000);

      progress.done('firewall converged');
    } catch (err) {
      stageError = `converge: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 300_000);

  // THE regression. Before the fix this is the assertion that fails: the
  // converge rendered a table permitting egress with nothing to translate it,
  // so the dmz box's packets left with 10.226.10.x sources and were never
  // answered.
  test('the dmz box still reaches the internet AFTER the converge', async () => {
    requireStage('converge');
    await net.waitFor(dmzReachesInternet, 30_000, 'dmz egress after converge');
  }, 60_000);

  test('the converged ruleset translates the zone out the uplink', async () => {
    requireStage('converge');
    const nat = await net.exec('fw-main', 'iptables-save -t nat');
    // Scoped to the zone subnet, out the default-route interface — not a blanket
    // MASQUERADE, which would also rewrite LAN-to-LAN traffic crossing the box.
    expect(nat.stdout).toMatch(
      new RegExp(
        `-A POSTROUTING -s ${ZONE_SUBNETS.dmz.replace(/[./]/g, '\\$&')}\\S* -o \\S+ -j MASQUERADE`,
      ),
    );
    // And the permission it pairs with really is present, so the assertion above
    // is about translation and not about egress being denied outright.
    const filter = await net.exec('fw-main', 'iptables-save -t filter');
    expect(filter.stdout).toMatch(/-A FORWARD -o \S+ -j ACCEPT/);
  }, 60_000);

  // The other half of the incident: `module deploy caddy` re-registered only its
  // OWN forwards, and the converge — rendering the complete table — dropped the
  // DNS ingress another module had installed. The registry, not the applied
  // ruleset, has to be the source of truth for that not to happen.
  test("deploying a second module does not remove the first module's forwards", async () => {
    requireStage('converge');

    const before = await net.exec('fw-main', 'iptables-save -t nat');
    const dnsDnats = before.stdout
      .split('\n')
      .filter((l) => l.includes('--dport 53') && l.includes('DNAT'));
    expect(dnsDnats.length).toBeGreaterThan(0);

    progress('adding the caddy machine', 'machine added');
    await net.celilo(
      `machine add ${CADDY_IP} --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone dmz`,
    );

    progress('importing and configuring caddy', 'caddy configured');
    await net.celilo('module import caddy');
    await net.celilo('module config set caddy hostname www');
    await net.celilo(`module config set caddy hostnames '${JSON.stringify([`www.${DOMAIN}`])}'`);
    await net.celilo(`module config set caddy acme_email admin@${DOMAIN}`);
    await net.configureAcme();

    progress('deploying caddy (converges the firewall again)', 'caddy deployed');
    await net.celilo('module deploy caddy', 240_000);

    const after = await net.exec('fw-main', 'iptables-save -t nat');
    // caddy's own forwards arrived…
    expect(after.stdout).toMatch(/--dport 443 .*-j DNAT/);
    // …and the resolver's DNS ingress is still there, rule for rule.
    for (const rule of dnsDnats) {
      expect(after.stdout).toContain(rule.trim());
    }

    // And the zones are still on the internet after the second converge.
    await net.waitFor(dmzReachesInternet, 30_000, 'dmz egress after the second converge');

    progress.done("both modules' forwards survive a converge");
  }, 300_000);
});
