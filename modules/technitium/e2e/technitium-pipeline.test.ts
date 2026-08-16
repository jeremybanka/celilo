/**
 * Technitium DNS Pipeline Test
 *
 * Deploys internal DNS infrastructure in layers on a single network. ISS-0156
 * moved the resolver out of `internal` and into the dmz (a PROTECTED zone) so it
 * can see each querying client's real source IP, and technitium now implements
 * SOURCE-BASED split-horizon: a caddy-fronted hostname is served by a Technitium
 * "Split Horizon" APP record —
 *   - protected-zone clients (dmz/app/secure) → caddy's dmz IP (routed directly;
 *     protected↔protected is NOT NAT'd, so the resolver sees the real source)
 *   - `internal` clients (no route into the 10-net) → the firewall natIp, reached
 *     via a dedicated DNS-ingress DNAT (which preserves the client source, so the
 *     resolver sees an internal-zone address → no protected view → natIp default)
 *
 * Stages:
 *   0. Start network (resolver in dmz, caddy in dmz, homebridge in app), firewall.
 *   1. Infrastructure: namecheap, greenwave.
 *   2. DHCP client has default DNS (before technitium).
 *   3. Deploy technitium + caddy; verify DNS resolution, multi-zone, recursion.
 *   4. DHCP propagation: internal client reaches the dmz resolver via the
 *      DNS-ingress IP (it cannot route the raw dmz IP).
 *   5. Split-horizon: per-zone resolution of the caddy-fronted hostname.
 *   6. Event-driven register / deregister.
 *
 * Each stage depends on the previous. If technitium fails, downstream is skipped.
 *
 * Replaces: technitium-dns, technitium-dhcp
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  VantageProbe,
  createObserverTransport,
  greenwaveRouterIp,
  internalNatIp,
  network,
  progress,
  publicResolverIp,
} from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

// Host-filesystem module dirs: publishModule packages + `docker compose cp`s
// from the HOST, so these are host paths (resolve()'d), NOT the /celilo mount.
const TECHNITIUM_MODULE_DIR = join(import.meta.dir, '..');
const CADDY_MODULE_DIR = join(import.meta.dir, '..', '..', 'caddy');
// iptables too: deployFirewall does `module import iptables`, and this test
// exercises the local DNS-ingress DNAT / egress-NAT change (ISS-0156) — publish
// it so the import picks up local source, not the registry copy.
const IPTABLES_MODULE_DIR = join(import.meta.dir, '..', '..', 'iptables');

const DOMAIN = 'iamtheinternet.org';
const FRONTED_HOST = `www.${DOMAIN}`;
const DNS_DMZ_IP = '10.226.10.53'; // resolver now lives in the dmz (protected zone)
const CADDY_DMZ_IP = '10.226.10.10'; // caddy's dmz address = its zoneRoutableValue
const HOMEBRIDGE_APP_IP = '10.226.20.20'; // app-zone machine (register/deregister vehicle + app vantage)
const NAT_IP = internalNatIp(); // firewall natIp = the `internal`-zone answer

describe('technitium DNS pipeline', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;
  let dnsIngressIp = ''; // IPAM-allocated; discovered after the resolver deploys

  function requireStage(stage: string) {
    if (stageError) {
      throw new Error(`Skipped: ${stage} stage failed — ${stageError}`);
    }
  }

  afterAll(async () => {
    await net?.stop();
  });

  // Stage 0: Start network with the resolver in the dmz + caddy in the dmz +
  // homebridge in app + a DHCP client on the internal LAN.
  test('start network and configure modules', async () => {
    net = await network()
      // Resolver + caddy both in the dmz (protected zone). caddy's dmz address is
      // its zoneRoutableValue — the protected-zone answer for the fronted host.
      .dmz({ 'dns-int': DNS_DMZ_IP, caddy: CADDY_DMZ_IP })
      // App-zone machine for homebridge — the register/deregister vehicle in the
      // event-driven DNS stage below, and the appSystem vantage location.
      .app({ homebridge: HOMEBRIDGE_APP_IP })
      .withDhcpClient()
      // Vantages for the split-horizon assertion (ISS-0156).
      .observe('dmzSystem', 'appSystem', 'internalDevice')
      .start();

    progress('publishing local modules', 'modules published');
    // technitium source changed (split-horizon) so it MUST be published locally.
    await net.publishModule(TECHNITIUM_MODULE_DIR);
    // caddy fronts the hostname (registers zoneRoutableValue → Split Horizon APP
    // record); publish it so the import picks up local source.
    await net.publishModule(CADDY_MODULE_DIR);
    // deployFirewall does `module import iptables`; publish so it picks up the
    // local egress-NAT / DNS-ingress DNAT change (ISS-0156), not the registry copy.
    await net.publishModule(IPTABLES_MODULE_DIR);

    // The firewall provides the dmz + app zones (writes network.<zone>.subnet +
    // nat_ip) before any service is placed in them, AND DNATs the resolver's
    // dedicated DNS-ingress IP for `internal`. Must run BEFORE the machine adds.
    progress('deploying firewall (provides dmz + app + natIp)', 'firewall deployed');
    await net.deployFirewall();

    progress('adding machines', 'machines added');
    await net.celilo(`machine add ${greenwaveRouterIp()} --ssh-user root --earmark greenwave`);
    await net.celilo(
      `machine add ${DNS_DMZ_IP} --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone dmz`,
    );
    await net.celilo(
      `machine add ${CADDY_DMZ_IP} --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone dmz`,
    );
    await net.celilo(
      `machine add ${HOMEBRIDGE_APP_IP} --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone app`,
    );

    progress('importing modules', 'modules imported');
    await net.celilo('module import namecheap');
    await net.celilo('module import greenwave');
    // technitium declares a base-module aspect; --accept-aspects approves it
    // non-interactively (ISS-0045) — without it the import hangs on the prompt.
    await net.celilo('module import technitium --accept-aspects');
    await net.celilo('module import caddy');

    progress('configuring modules', 'modules configured');
    // Two registrar-managed domains. technitium imports the dns_registrar
    // computed `domain_list` (= keys of this map) and must create a Primary
    // split-horizon zone for EACH — the multi-domain path
    // (openspec/specs/internal-dns-split-horizon/spec.md step 3). example.net is the
    // second zone: it is NOT technitium's own `domain`, and no other assertion
    // in this test resolves a name under it — so making technitium authoritative
    // for it can't collide with the recursive-resolution checks (which use
    // ns1.park-your-domain.com, deliberately left un-managed so it still forwards
    // upstream; strict-shadowing vs forward-on-miss is D4/step 6).
    // example.net, NOT celilo.computer: celilo.computer is reserved for the
    // website-sim, and DDNS-managing it here clobbers its apex (e2e-confidence
    // #257). example.net's password matches the simulator's env (test789).
    await net.celilo(
      `module secret set namecheap ddns_passwords '{"iamtheinternet.org":"test123","example.net":"test789"}'`,
    );
    await net.celilo(`module config set greenwave router_ip ${greenwaveRouterIp()}`);
    await net.celilo('module secret set greenwave router_username admin');
    await net.celilo('module secret set greenwave router_password admin');
    // Only user-source config is operator-settable. target_ip / vmid / gateway /
    // vlan are `source: infrastructure` — derived from the placed machine
    // (10.226.1.53, zone internal, added above) and its zone config. Setting
    // them via `module config set` now errors ("not operator-settable"); that
    // failure used to abort this setup before the secrets below were set, so the
    // technitium deploy then failed asking for an unset admin_password (ISS-0155).
    await net.celilo(`module config set technitium upstream_dns ${publicResolverIp()}`);
    // Resolver lives in the dmz on a pool machine: target_ip/vmid/gateway/vlan are
    // infrastructure-managed (resolved from `machine add 10.226.10.53 --zone dmz`),
    // NOT settable via config — mirror the knot split-horizon test (user vars only).
    await net.celilo('module config set technitium hostname dns-int');
    await net.celilo('module config set technitium domain iamtheinternet.org');
    await net.celilo('module secret set technitium admin_password technitium-admin-pass');
    await net.celilo('module secret set technitium api_token test-api-token');

    // caddy fronts FRONTED_HOST → registers natIp default + zoneRoutableValue
    // (its dmz IP); the registration wrapper fires the resolver's reconcile_views.
    await net.celilo('module config set caddy hostname www');
    await net.celilo(`module config set caddy hostnames '${JSON.stringify([FRONTED_HOST])}'`);
    await net.celilo(`module config set caddy acme_email admin@${DOMAIN}`);
    await net.configureAcme();

    progress.done('network ready, modules configured');
    // 300s, not 120s. This stage does more setup than any other suite's: the
    // same startNetwork + deployFirewall({dmz,app}) that is ALL of
    // iptables-deploy (budgeted 180s on its own), plus 3 publishModule, 4
    // machine adds, 4 module imports, ~15 config/secret sets and configureAcme.
    // At 120s it was the only multi-heavy-op setup stage in the repo under
    // 300s; its two structural twins (caddy-route-lifecycle-*, knot
    // split-horizon-views) both get 300s for the same four heavy ops.
    //
    // Blowing the budget did not read as a timeout. bun kills in-flight child
    // processes when a test times out ("killed 1 dangling process"), so
    // whichever `celilo module import` was running died with `exit 130`,
    // stderr `canceled` — which looks exactly like a SIGINT nobody sent, and
    // was chased as one across four runs. The import that dies varies with
    // wall-clock, so the module named in the failure is meaningless.
  }, 300_000);

  // Stage 1: Deploy infrastructure
  test('deploy infrastructure (namecheap, greenwave)', async () => {
    try {
      requireStage('network');

      progress('deploying namecheap', 'namecheap deployed');
      await net.celilo('module deploy namecheap');

      progress('deploying greenwave', 'greenwave deployed');
      await net.celilo('module deploy greenwave');

      progress.done('infrastructure deployed');
    } catch (err) {
      stageError = `infrastructure: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 120_000);

  // Stage 2: Verify DHCP client has default DNS (before technitium)
  test('DHCP client has default DNS before technitium', async () => {
    requireStage('infrastructure');

    const leaseCheck = await net.exec(
      'dhcp-client',
      'cat /var/lib/dhcp/dhclient.leases 2>/dev/null',
    );
    expect(leaseCheck.exitCode).toBe(0);
    expect(leaseCheck.stdout).toContain(greenwaveRouterIp());
    progress.done(`DHCP client has default DNS (${greenwaveRouterIp()})`);
  }, 30_000);

  // Stage 3: Deploy technitium (+ caddy) and verify DNS
  test('deploy technitium and verify DNS resolution', async () => {
    try {
      requireStage('infrastructure');

      // Resolver BEFORE caddy: caddy's on_install consumes dns_internal, and the
      // resolver needs network.<zone>.subnet (set by the firewall) for its views.
      // The resolver's generate allocates a dns_ingress_ip from the internal
      // subnet and its on_install DNATs :53 onto it via the firewall.
      progress('deploying technitium (dmz + DNS-ingress DNAT)', 'technitium deployed');
      await net.celilo('module deploy technitium', 180_000);

      // caddy fronts FRONTED_HOST → registers natIp default + its zoneRoutableValue
      // (dmz IP); the registration fires the resolver's reconcile_views, which
      // builds the Split Horizon APP record. Deploy AFTER the resolver so the
      // record exists for the split-horizon assertion (Stage 5).
      progress('deploying caddy (fronts the hostname)', 'caddy deployed');
      await net.celilo('module deploy caddy', 240_000);

      // Discover the IPAM-allocated DNS-ingress IP — internal-zone clients query
      // the dmz resolver through this address (they cannot route the raw dmz IP).
      // No `check: false`: this command is expected to succeed. Swallowing its
      // exit code turned a fatal SQLITE_BUSY into an empty string that only
      // failed 200 lines later, as a DNS assertion that looked like a resolver
      // bug and was not one (#798).
      const cfg = await net.celilo('module show-config technitium');
      dnsIngressIp = (
        cfg.stdout.match(/dns_ingress_ip[^\n]*?(\d+\.\d+\.\d+\.\d+)/)?.[1] ?? ''
      ).trim();
      if (!dnsIngressIp) {
        throw new Error(
          `module show-config technitium reported no dns_ingress_ip. Its output was:\n${cfg.stdout}`,
        );
      }
      console.log(`[dns_ingress_ip] ${dnsIngressIp}`);

      // Verify service is running
      progress('verifying technitium service', 'technitium service active');
      await net.waitFor(
        async () => {
          const result = await net.exec('dns-int', 'systemctl is-active dns 2>/dev/null');
          return result.stdout.trim() === 'active';
        },
        30_000,
        'Technitium service active',
      );

      // Verify web UI responding
      await net.waitFor(
        async () => {
          const result = await net.exec(
            'dns-int',
            "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:5380/",
          );
          return result.stdout.trim() === '200' || result.stdout.trim() === '302';
        },
        30_000,
        'Technitium web UI responding',
      );

      // Verify DNS port 53
      await net.waitFor(
        async () => {
          const result = await net.exec(
            'dns-int',
            'dig @127.0.0.1 version.server CH TXT +short +time=2',
          );
          return result.exitCode === 0;
        },
        30_000,
        'Technitium DNS port 53 responding',
      );

      // Update system DNS config to point at the resolver's dmz IP.
      progress('updating system DNS to technitium', 'system DNS updated');
      const setDns = await net.celilo(`system config set dns.primary ${DNS_DMZ_IP}`);
      expect(setDns.exitCode).toBe(0);

      // Verify recursive resolution — query a record Technitium does NOT own
      // but that exists in the simulated DNS (ns1.park-your-domain.com → 100.64.0.55).
      progress('verifying recursive DNS resolution', 'recursive DNS works');
      await net.waitFor(
        async () => {
          const result = await net.exec(
            'dns-int',
            'dig @127.0.0.1 ns1.park-your-domain.com +short +time=5',
          );
          return result.exitCode === 0 && result.stdout.trim().includes('100.64.0.55');
        },
        30_000,
        'Technitium forwarding to upstream resolver',
      );

      // Verify authoritative zone — query the SOA for the zone itself
      progress('verifying authoritative zone', 'authoritative zone responding');
      const internalZone = await net.exec(
        'dns-int',
        'dig @127.0.0.1 iamtheinternet.org SOA +short +time=5',
      );
      expect(internalZone.exitCode).toBe(0);
      expect(internalZone.stdout.trim().length).toBeGreaterThan(0);

      // Verify the SECOND registrar domain also became an authoritative
      // Primary zone — proves multi-domain split-horizon (step 3). This zone
      // is NOT technitium's configured `domain`; it came from the dns_registrar
      // computed `domain_list` via the variables.imports path.
      progress('verifying second managed zone', 'second managed zone authoritative');
      const secondZone = await net.exec('dns-int', 'dig @127.0.0.1 example.net SOA +short +time=5');
      expect(secondZone.exitCode).toBe(0);
      expect(secondZone.stdout.trim().length).toBeGreaterThan(0);

      // Verify multi-zone REGISTRATION, not just that the zone exists. The
      // on_system_event hook (run by the provider's deploy-time backfill)
      // registers technitium's own per-system identity A record in EVERY managed
      // zone, namespaced under <host>.infra.<domain> (ISS-0101) — and the
      // infra.example.net record comes ONLY from that hook (Ansible seeds the
      // primary `domain` zone only). So this directly exercises multi-zone
      // auto-registration; it would catch a regression where records land in
      // the wrong zone (openspec/specs/event-driven-hook-subscriptions/spec.md,
      // openspec/specs/internal-dns-split-horizon/spec.md D2/D5). The A record is the
      // resolver's own dmz address now.
      progress('verifying multi-zone DNS registration', 'second-zone A record registered');
      const secondZoneRecord = await net.exec(
        'dns-int',
        'dig @127.0.0.1 dns-int.infra.example.net +short +time=5',
      );
      expect(secondZoneRecord.exitCode).toBe(0);
      expect(secondZoneRecord.stdout.trim()).toBe(DNS_DMZ_IP);

      // Verify cross-zone resolution (caddy dmz machine → resolver) — use a
      // forwarded record. caddy is in the same protected zone as the resolver.
      progress('verifying cross-zone DNS', 'cross-zone DNS works');
      await net.waitFor(
        async () => {
          const result = await net.exec(
            'caddy',
            `dig @${DNS_DMZ_IP} ns1.park-your-domain.com +short +time=5`,
          );
          return result.exitCode === 0 && result.stdout.trim().includes('100.64.0.55');
        },
        30_000,
        'DMZ machine resolving through Technitium',
      );

      progress.done('technitium DNS fully operational');
    } catch (err) {
      stageError = `technitium: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 300_000);

  // Stage 4: Verify DHCP propagation.
  // The internal DHCP client must now reach the dmz-resident resolver via the
  // DNS-ingress IP (the firewall DNATs it to the resolver's :53) — the internal
  // LAN cannot route the raw dmz IP (10.226.10.53). So the lease's DNS server is
  // the ingress IP, and the client digs THROUGH the ingress IP.
  test('DHCP client gets updated DNS after technitium deploy', async () => {
    requireStage('technitium');

    expect(dnsIngressIp).toMatch(/^\d+\.\d+\.\d+\.\d+$/);

    // Restart dnsmasq to serve updated config from on_install hook
    progress('restarting dnsmasq', 'dnsmasq restarted');
    await net.exec(
      'fw-isp',
      'pkill -9 dnsmasq; sleep 1; dnsmasq --conf-dir=/etc/dnsmasq.d --log-facility=/dev/stderr',
    );

    // Renew DHCP lease
    progress('renewing DHCP lease', 'DHCP lease renewed');
    await net.exec(
      'dhcp-client',
      'pkill dhclient 2>/dev/null; rm -f /var/lib/dhcp/dhclient.leases; sleep 1; dhclient -v eth0 2>&1 || true',
    );

    // Verify DHCP client now has the DNS-ingress IP as its DNS server — NOT the
    // raw dmz IP, which the internal LAN can't route to.
    progress('verifying DHCP lease DNS', 'DHCP lease has DNS-ingress IP');
    const leaseAfter = await net.exec(
      'dhcp-client',
      'cat /var/lib/dhcp/dhclient.leases 2>/dev/null',
    );
    expect(leaseAfter.stdout).toContain(dnsIngressIp);

    // Verify DHCP client can resolve through Technitium via the ingress IP.
    // dns-int.iamtheinternet.org is registered by Ansible during deploy; its A
    // record is the resolver's own dmz address (the ANSWER is the real dmz IP for
    // this non-fronted infra name — only the QUERY path goes via the ingress).
    progress('verifying DHCP client DNS resolution', 'DHCP client resolves via DNS-ingress IP');
    const digResult = await net.exec(
      'dhcp-client',
      `dig @${dnsIngressIp} dns-int.iamtheinternet.org +short +time=5`,
    );
    expect(digResult.exitCode).toBe(0);
    expect(digResult.stdout.trim()).toBe(DNS_DMZ_IP);

    progress.done('DHCP DNS propagation verified (via DNS-ingress IP)');
  }, 120_000);

  // Stage 5: Source-based split-horizon (ISS-0156, the technitium-parity validation).
  // caddy fronts FRONTED_HOST; technitium's reconcile_views built a Split Horizon
  // APP record. Assert per-zone resolution of that name:
  //   - protected zones (dmz, app) querying the resolver directly → caddy's dmz IP
  //     (protected↔protected is NOT NAT'd, so the resolver sees the real source).
  //   - `internal` querying via the DNS-ingress IP (source preserved as an internal-zone address)
  //     → no protected view → natIp default.
  test('split-horizon: protected zones resolve to caddy dmz IP; internal resolves to natIp', async () => {
    requireStage('technitium');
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

  // Stage 6: Event-driven registration + deregistration (L6).
  // Everything above rode deploy-time BACKFILL (modules deployed before the
  // resolver). This stage exercises the EVENT path: with a real dispatcher
  // running, a system that deploys AFTER the resolver auto-registers via its
  // system.created event, and removing it deregisters via system.destroyed —
  // both through the provider's on_system_event hook. This is the only stage
  // that covers deregistration and the dispatcher-delivered register path.
  // openspec/specs/event-driven-hook-subscriptions/spec.md, openspec/specs/internal-dns-split-horizon/spec.md D5.
  test('event-driven DNS: late deploy registers, removal deregisters', async () => {
    requireStage('technitium');
    try {
      // Start the event-bus dispatcher the way production's systemd unit does
      // (`celilo events run`). The e2e mgmt box has no systemd, so run it
      // detached (nohup + disown, like the cele2e responder). It delivers
      // system.created/destroyed to the resolver's hook subscriptions.
      progress('starting event dispatcher', 'dispatcher running');
      // Clean single command (no embedded quotes / pkill prefix — those got
      // mangled by dockerExec's host-shell `bash -c` wrapping and the
      // dispatcher never started). --concurrency is passed explicitly:
      // `celilo events run` without it crashes SQLITE_MISMATCH (fixed in
      // event-bus, v2/issues/ISS-0010; passing it is also belt-and-suspenders).
      await net.exec(
        'management',
        'nohup celilo events run --poll-ms 500 --concurrency 4 > /tmp/cele2e-dispatcher.log 2>&1 < /dev/null & disown',
      );
      // Brief settle so the dispatcher is polling before the deploy fires its
      // event (mirrors the responder's startup settle; the assertions below
      // poll the real DNS condition, so this isn't masking a race).
      await new Promise((r) => setTimeout(r, 1000));

      // Import + configure homebridge HERE (not at setup): when technitium
      // deployed, homebridge didn't yet exist, so technitium's backfill never
      // saw it. Its record can therefore come ONLY from the event path:
      // system.created.homebridge → dispatcher → on_system_event. (A separate
      // bug — backfill registering merely-imported, undeployed modules — is
      // tracked as v2/issues/ISS-0009.)
      progress('importing + configuring homebridge', 'homebridge configured');
      await net.celilo('module import homebridge');
      await net.celilo('module config set homebridge hostname homebridge');
      // No target_ip pin: a machine deploy now resolves target_ip to the
      // machine's OWN IP (10.226.20.20), not an IPAM zone IP (ISS-0008 fixed).
      // The assertions below check that exact address — they'd catch a
      // regression to the old IPAM-allocated behavior (10.226.20.10).

      progress('deploying homebridge (after the resolver)', 'homebridge deployed');
      await net.celilo('module deploy homebridge', 180_000);

      progress('verifying event-path registration', 'homebridge registered via event');
      await net.waitFor(
        async () => {
          const r = await net.exec(
            'dns-int',
            'dig @127.0.0.1 homebridge.infra.iamtheinternet.org +short +time=5',
          );
          return r.exitCode === 0 && r.stdout.trim() === HOMEBRIDGE_APP_IP;
        },
        45_000,
        'homebridge.infra.iamtheinternet.org registered via the event path',
      );
      // ...and in the second managed zone too (multi-zone via the event path).
      await net.waitFor(
        async () => {
          const r = await net.exec(
            'dns-int',
            'dig @127.0.0.1 homebridge.infra.example.net +short +time=5',
          );
          return r.exitCode === 0 && r.stdout.trim() === HOMEBRIDGE_APP_IP;
        },
        15_000,
        'homebridge.infra.example.net registered via the event path',
      );

      // Remove homebridge → system.destroyed → dispatcher → on_system_event
      // (op: deregister) deletes its A records from every managed zone.
      progress('removing homebridge', 'homebridge removed');
      await net.celilo('module remove homebridge --force', 120_000);

      progress('verifying deregistration', 'homebridge deregistered');
      await net.waitFor(
        async () => {
          const r = await net.exec(
            'dns-int',
            'dig @127.0.0.1 homebridge.infra.iamtheinternet.org +short +time=5',
          );
          // dig +short prints nothing once the record is gone.
          return r.exitCode === 0 && r.stdout.trim() === '';
        },
        45_000,
        'homebridge.infra.iamtheinternet.org deregistered after module remove',
      );

      progress.done('event-driven register + deregister verified');
    } catch (err) {
      stageError = `event-driven-dns: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 300_000);
});
