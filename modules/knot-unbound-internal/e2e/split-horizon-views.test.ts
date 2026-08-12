/**
 * Source-based split-horizon views (ISS-0156, openspec/specs/internal-dns-zone-views/spec.md).
 *
 * The recurrence gate for the reboot-wipes-the-pin class. Instead of each
 * consumer pinning /etc/hosts, the internal resolver — placed in a PROTECTED zone
 * (dmz) so it can see each querying client's real source IP — answers a
 * caddy-fronted hostname by the client's zone:
 *   - from a PROTECTED zone (dmz/app/secure) → caddy's dmz IP (routed directly;
 *     protected↔protected is NOT NAT'd, so the resolver sees the real source)
 *   - from `internal` (no route into the 10-net) → the firewall natIp, reached
 *     via a dedicated DNS-ingress DNAT (which preserves the client source, so the
 *     resolver sees an internal-zone address → no protected view → natIp default)
 *
 * The app→resolver assertion is the load-bearing one: it crosses fw-main yet must
 * preserve the source (no NAT between protected zones), proving the architecture.
 *
 * NOTE (2026-06-26): rewritten for the resolver-in-dmz architecture; needs a
 * validation run (cele2e build-infra + run) — see ISS-0156 design doc §Build.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  VantageProbe,
  createObserverTransport,
  internalNatIp,
  network,
  progress,
  publicResolverIp,
} from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const KNOT_MODULE_DIR = join(import.meta.dir, '..');
const CADDY_MODULE_DIR = join(import.meta.dir, '..', '..', 'caddy');
// iptables too: deployFirewall does `module import iptables`, and this test
// exercises the local iptables egress-NAT change (ISS-0156) — publish it so the
// import picks up local source, not the registry copy.
const IPTABLES_MODULE_DIR = join(import.meta.dir, '..', '..', 'iptables');

const DOMAIN = 'iamtheinternet.org';
const FRONTED_HOST = `www.${DOMAIN}`;
const DNS_DMZ_IP = '10.226.10.53'; // resolver now lives in the dmz (protected zone)
const CADDY_DMZ_IP = '10.226.10.10'; // caddy's dmz address = its zoneRoutableValue
const APP_PROBE_IP = '10.226.20.20'; // placeholder so the app network exists for the appSystem vantage
const NAT_IP = internalNatIp(); // firewall natIp = the `internal`-zone answer
const TSIG_KEY = 'Y2VsaWxvLWludGVybmFsLWRucy10ZXN0LWtleQ==';

describe('split-horizon views: per-zone resolution of a caddy-fronted hostname', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;
  let dnsIngressIp = ''; // IPAM-allocated; discovered after the resolver deploys

  function requireStage(stage: string) {
    if (stageError) throw new Error(`Skipped: ${stage} stage failed — ${stageError}`);
  }

  afterAll(async () => {
    await net?.stop();
  });

  test('deploy resolver (in dmz) + caddy; caddy fronts a hostname', async () => {
    try {
      net = await network()
        .dmz({ caddy: CADDY_DMZ_IP, 'dns-int': DNS_DMZ_IP })
        .app({ 'app-probe': APP_PROBE_IP })
        .topology('default')
        .observe('dmzSystem', 'appSystem', 'internalDevice')
        .start();

      progress('publishing local modules', 'modules published');
      await net.publishModule(KNOT_MODULE_DIR);
      await net.publishModule(CADDY_MODULE_DIR);
      await net.publishModule(IPTABLES_MODULE_DIR);

      // Firewall provides dmz + app (writes network.<zone>.subnet + nat_ip), and
      // is what DNATs the resolver's dedicated DNS-ingress IP for `internal`.
      progress('deploying firewall (provides dmz + app + natIp)', 'firewall deployed');
      await net.deployFirewall({ zones: ['dmz', 'app'] });

      // The UPSTREAM firewall. On the `default` topology fw-main holds only RFC1918
      // legs and owns no external edge, so `exposeService` delegates the public half
      // to greenwave — the box that actually knows the fleet's address.
      await net.deployGreenwave();

      progress('adding machines', 'machines added');
      await net.celilo(
        `machine add ${DNS_DMZ_IP} --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone dmz`,
      );
      await net.celilo(
        `machine add ${CADDY_DMZ_IP} --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone dmz`,
      );

      progress('importing modules', 'modules imported');
      await net.celilo('module import namecheap');
      await net.celilo('module import knot-unbound-internal --accept-aspects');
      await net.celilo('module import caddy');

      progress('configuring modules', 'modules configured');
      await net.celilo(
        `module secret set namecheap ddns_passwords '${JSON.stringify({ [DOMAIN]: 'test123' })}'`,
      );
      await net.celilo(`module secret set knot-unbound-internal tsig_key ${TSIG_KEY}`);
      await net.celilo(
        `module config set knot-unbound-internal upstream_dns ${publicResolverIp()}`,
      );
      await net.celilo(`module config set knot-unbound-internal domain ${DOMAIN}`);
      await net.celilo('module config set caddy hostname www');
      await net.celilo(`module config set caddy hostnames '${JSON.stringify([FRONTED_HOST])}'`);
      await net.celilo(`module config set caddy acme_email admin@${DOMAIN}`);
      await net.configureAcme();

      progress('deploying namecheap (dns_registrar)', 'namecheap deployed');
      await net.celilo('module deploy namecheap');

      // Resolver BEFORE caddy: caddy's on_install consumes dns_internal, and the
      // resolver needs network.<zone>.subnet (set by the firewall) for its views.
      // The resolver's generate allocates a dns_ingress_ip from the internal
      // subnet and its on_install DNATs :53 onto it via the firewall.
      progress('deploying knot-unbound-internal (dmz + DNS-ingress DNAT)', 'resolver deployed');
      await net.celilo('module deploy knot-unbound-internal', 180_000);

      // caddy fronts FRONTED_HOST → registers natIp default + zoneRoutableValue
      // (its dmz IP); the registration wrapper fires reconcile_views.
      progress('deploying caddy (fronts the hostname)', 'caddy deployed');
      await net.celilo('module deploy caddy', 240_000);

      // Discover the IPAM-allocated DNS-ingress IP for the internal-zone query.
      const cfg = await net.celilo('module show-config knot-unbound-internal', { check: false });
      dnsIngressIp = (
        cfg.stdout.match(/dns_ingress_ip[^\n]*?(\d+\.\d+\.\d+\.\d+)/)?.[1] ?? ''
      ).trim();
      console.log(`[dns_ingress_ip] ${dnsIngressIp || '(not found)'}`);

      progress.done('resolver (dmz) + caddy deployed, hostname fronted');
    } catch (err) {
      stageError = `deploy: ${err instanceof Error ? err.message : String(err)}`;
      console.error('DEPLOY FAILED:', stageError);
      throw err;
    }
  }, 300_000);

  test('protected zones resolve to caddy dmz IP; internal resolves to natIp', async () => {
    requireStage('deploy');
    const probe = new VantageProbe(createObserverTransport(net));

    // dmz → resolver (same protected zone, no fw-main hop) → dmz view → caddy IP.
    progress('asserting dmzSystem → caddy dmz IP', 'dmz answer correct');
    await probe.assertResolvesTo({
      from: 'dmzSystem',
      name: FRONTED_HOST,
      method: 'dns',
      server: DNS_DMZ_IP,
      expected: CADDY_DMZ_IP,
    });

    // app → resolver: crosses fw-main but protected↔protected is NOT NAT'd, so the
    // resolver sees the real app source → app view → caddy IP. The load-bearing case.
    progress(
      'asserting appSystem → caddy dmz IP (protected↔protected, no NAT)',
      'app answer correct',
    );
    await probe.assertResolvesTo({
      from: 'appSystem',
      name: FRONTED_HOST,
      method: 'dns',
      server: DNS_DMZ_IP,
      expected: CADDY_DMZ_IP,
    });

    // internal → DNS-ingress DNAT → resolver (source preserved as an internal-zone address) → no
    // protected view → natIp default.
    expect(dnsIngressIp).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
    progress('asserting internalDevice → natIp (via DNS-ingress DNAT)', 'internal answer correct');
    await probe.assertResolvesTo({
      from: 'internalDevice',
      name: FRONTED_HOST,
      method: 'dns',
      server: dnsIngressIp,
      expected: NAT_IP,
    });

    progress.done('source-based split-horizon verified end-to-end (ISS-0156)');
  }, 120_000);
});
