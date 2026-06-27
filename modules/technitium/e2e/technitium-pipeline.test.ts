/**
 * Technitium DNS Pipeline Test
 *
 * Deploys internal DNS infrastructure in layers on a single network:
 *   1. Infrastructure: greenwave, iptables
 *   2. Technitium DNS: deploy, verify service, DNS resolution
 *   3. DHCP propagation: verify DHCP client gets updated DNS
 *
 * Each stage depends on the previous. If technitium fails, DHCP is skipped.
 *
 * Replaces: technitium-dns, technitium-dhcp
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { greenwaveRouterIp, network, progress, publicResolverIp } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

describe('technitium DNS pipeline', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(stage: string) {
    if (stageError) {
      throw new Error(`Skipped: ${stage} stage failed — ${stageError}`);
    }
  }

  afterAll(async () => {
    await net?.stop();
  });

  // Stage 0: Start network with DNS server + DMZ + DHCP client
  test('start network and configure modules', async () => {
    net = await network()
      .internal({ 'dns-int': '192.168.0.53' })
      .dmz({ caddy: '10.0.10.10' })
      // App-zone machine for homebridge — the register/deregister vehicle in
      // the event-driven DNS stage below.
      .app({ homebridge: '10.0.20.20' })
      .withDhcpClient()
      .start();

    // Honest model: the firewall provides the dmz + app zones before any
    // service is placed in them. (internal is pre-seeded.)
    progress('deploying firewall (provides dmz + app)', 'firewall deployed');
    await net.deployFirewall({ zones: ['dmz', 'app'] });

    progress('adding machines', 'machines added');
    await net.celilo(`machine add ${greenwaveRouterIp()} --ssh-user root --earmark greenwave`);
    await net.celilo('machine add 192.168.0.53 --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone internal');
    await net.celilo('machine add 10.0.10.10 --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone dmz');
    await net.celilo('machine add 10.0.20.20 --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone app');

    progress('importing modules', 'modules imported');
    await net.celilo('module import namecheap');
    await net.celilo('module import greenwave');
    // technitium declares a base-module aspect; --accept-aspects approves it
    // non-interactively (ISS-0045) — without it the import hangs on the prompt.
    await net.celilo('module import technitium --accept-aspects');

    progress('configuring modules', 'modules configured');
    // Two registrar-managed domains. technitium imports the dns_registrar
    // computed `domain_list` (= keys of this map) and must create a Primary
    // split-horizon zone for EACH — the multi-domain path
    // (v2/INTERNAL_DNS_DHCP_AND_SPLIT_HORIZON.md step 3). celilo.computer is
    // the second zone: it is NOT technitium's own `domain`, and no other
    // assertion in this test resolves a name under it — so making technitium
    // authoritative for it can't collide with the recursive-resolution checks
    // (which use ns1.park-your-domain.com, deliberately left un-managed so it
    // still forwards upstream; strict-shadowing vs forward-on-miss is D4/step 6).
    await net.celilo(
      `module secret set namecheap ddns_passwords '{"iamtheinternet.org":"test123","celilo.computer":"test456"}'`,
    );
    await net.celilo(`module config set greenwave router_ip ${greenwaveRouterIp()}`);
    await net.celilo('module secret set greenwave router_username admin');
    await net.celilo('module secret set greenwave router_password admin');
    // Only user-source config is operator-settable. target_ip / vmid / gateway /
    // vlan are `source: infrastructure` — derived from the placed machine
    // (192.168.0.53, zone internal, added above) and its zone config. Setting
    // them via `module config set` now errors ("not operator-settable"); that
    // failure used to abort this setup before the secrets below were set, so the
    // technitium deploy then failed asking for an unset admin_password (ISS-0155).
    await net.celilo(`module config set technitium upstream_dns ${publicResolverIp()}`);
    await net.celilo('module config set technitium hostname dns-int');
    await net.celilo('module config set technitium domain iamtheinternet.org');
    await net.celilo('module secret set technitium admin_password technitium-admin-pass');
    await net.celilo('module secret set technitium api_token test-api-token');

    progress.done('network ready, modules configured');
  }, 120_000);

  // Stage 1: Deploy infrastructure
  test('deploy infrastructure (namecheap, greenwave, iptables)', async () => {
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

    const leaseCheck = await net.exec('dhcp-client', 'cat /var/lib/dhcp/dhclient.leases 2>/dev/null');
    expect(leaseCheck.exitCode).toBe(0);
    expect(leaseCheck.stdout).toContain(greenwaveRouterIp());
    progress.done(`DHCP client has default DNS (${greenwaveRouterIp()})`);
  }, 30_000);

  // Stage 3: Deploy technitium and verify DNS
  test('deploy technitium and verify DNS resolution', async () => {
    try {
      requireStage('infrastructure');

      progress('deploying technitium', 'technitium deployed');
      await net.celilo('module deploy technitium', 180_000);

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
          const result = await net.exec('dns-int', "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:5380/");
          return result.stdout.trim() === '200' || result.stdout.trim() === '302';
        },
        30_000,
        'Technitium web UI responding',
      );

      // Verify DNS port 53
      await net.waitFor(
        async () => {
          const result = await net.exec('dns-int', 'dig @127.0.0.1 version.server CH TXT +short +time=2');
          return result.exitCode === 0;
        },
        30_000,
        'Technitium DNS port 53 responding',
      );

      // Update system DNS config
      progress('updating system DNS to technitium', 'system DNS updated');
      const setDns = await net.celilo('system config set dns.primary 192.168.0.53');
      expect(setDns.exitCode).toBe(0);

      // Verify recursive resolution — query a record Technitium does NOT own
      // but that exists in the simulated DNS (ns1.park-your-domain.com → 100.64.0.55).
      progress('verifying recursive DNS resolution', 'recursive DNS works');
      await net.waitFor(
        async () => {
          const result = await net.exec('dns-int', 'dig @127.0.0.1 ns1.park-your-domain.com +short +time=5');
          return result.exitCode === 0 && result.stdout.trim().includes('100.64.0.55');
        },
        30_000,
        'Technitium forwarding to upstream resolver',
      );

      // Verify authoritative zone — query the SOA for the zone itself
      progress('verifying authoritative zone', 'authoritative zone responding');
      const internalZone = await net.exec('dns-int', 'dig @127.0.0.1 iamtheinternet.org SOA +short +time=5');
      expect(internalZone.exitCode).toBe(0);
      expect(internalZone.stdout.trim().length).toBeGreaterThan(0);

      // Verify the SECOND registrar domain also became an authoritative
      // Primary zone — proves multi-domain split-horizon (step 3). This zone
      // is NOT technitium's configured `domain`; it came from the dns_registrar
      // computed `domain_list` via the variables.imports path.
      progress('verifying second managed zone', 'second managed zone authoritative');
      const secondZone = await net.exec(
        'dns-int',
        'dig @127.0.0.1 celilo.computer SOA +short +time=5',
      );
      expect(secondZone.exitCode).toBe(0);
      expect(secondZone.stdout.trim().length).toBeGreaterThan(0);

      // Verify multi-zone REGISTRATION, not just that the zone exists. The
      // on_system_event hook (run by the provider's deploy-time backfill)
      // registers technitium's own per-system identity A record in EVERY managed
      // zone, namespaced under <host>.infra.<domain> (ISS-0101) — and the
      // infra.celilo.computer record comes ONLY from that hook (Ansible seeds the
      // primary `domain` zone only). So this directly exercises multi-zone
      // auto-registration; it would catch a regression where records land in
      // the wrong zone (v2/EVENT_DRIVEN_HOOK_SUBSCRIPTIONS.md,
      // v2/INTERNAL_DNS_DHCP_AND_SPLIT_HORIZON.md D2/D5).
      progress('verifying multi-zone DNS registration', 'second-zone A record registered');
      const secondZoneRecord = await net.exec(
        'dns-int',
        'dig @127.0.0.1 dns-int.infra.celilo.computer +short +time=5',
      );
      expect(secondZoneRecord.exitCode).toBe(0);
      expect(secondZoneRecord.stdout.trim()).toBe('192.168.0.53');

      // Verify cross-zone resolution (DMZ → internal) — use a forwarded record
      progress('verifying cross-zone DNS', 'cross-zone DNS works');
      await net.waitFor(
        async () => {
          const result = await net.exec('caddy', 'dig @192.168.0.53 ns1.park-your-domain.com +short +time=5');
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

  // Stage 4: Verify DHCP propagation
  test('DHCP client gets updated DNS after technitium deploy', async () => {
    requireStage('technitium');

    // Restart dnsmasq to serve updated config from on_install hook
    progress('restarting dnsmasq', 'dnsmasq restarted');
    await net.exec('fw-isp', 'pkill -9 dnsmasq; sleep 1; dnsmasq --conf-dir=/etc/dnsmasq.d --log-facility=/dev/stderr');

    // Renew DHCP lease
    progress('renewing DHCP lease', 'DHCP lease renewed');
    await net.exec('dhcp-client', 'pkill dhclient 2>/dev/null; rm -f /var/lib/dhcp/dhclient.leases; sleep 1; dhclient -v eth0 2>&1 || true');

    // Verify DHCP client now has Technitium as DNS
    progress('verifying DHCP lease DNS', 'DHCP lease has technitium DNS');
    const leaseAfter = await net.exec('dhcp-client', 'cat /var/lib/dhcp/dhclient.leases 2>/dev/null');
    expect(leaseAfter.stdout).toContain('192.168.0.53');

    // Verify DHCP client can resolve through Technitium
    // dns-int.iamtheinternet.org is registered by Ansible during deploy
    progress('verifying DHCP client DNS resolution', 'DHCP client resolves through technitium');
    const digResult = await net.exec('dhcp-client', 'dig @192.168.0.53 dns-int.iamtheinternet.org +short +time=5');
    expect(digResult.exitCode).toBe(0);
    expect(digResult.stdout.trim()).toBe('192.168.0.53');

    progress.done('DHCP DNS propagation verified');
  }, 120_000);

  // Stage 5: Event-driven registration + deregistration (L6).
  // Everything above rode deploy-time BACKFILL (modules deployed before the
  // resolver). This stage exercises the EVENT path: with a real dispatcher
  // running, a system that deploys AFTER the resolver auto-registers via its
  // system.created event, and removing it deregisters via system.destroyed —
  // both through the provider's on_system_event hook. This is the only stage
  // that covers deregistration and the dispatcher-delivered register path.
  // v2/EVENT_DRIVEN_HOOK_SUBSCRIPTIONS.md, v2/INTERNAL_DNS_DHCP_AND_SPLIT_HORIZON.md D5.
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
      // machine's OWN IP (10.0.20.20), not an IPAM zone IP (ISS-0008 fixed).
      // The assertions below check that exact address — they'd catch a
      // regression to the old IPAM-allocated behavior (10.0.20.10).

      progress('deploying homebridge (after the resolver)', 'homebridge deployed');
      await net.celilo('module deploy homebridge', 180_000);

      progress('verifying event-path registration', 'homebridge registered via event');
      await net.waitFor(
        async () => {
          const r = await net.exec(
            'dns-int',
            'dig @127.0.0.1 homebridge.infra.iamtheinternet.org +short +time=5',
          );
          return r.exitCode === 0 && r.stdout.trim() === '10.0.20.20';
        },
        45_000,
        'homebridge.infra.iamtheinternet.org registered via the event path',
      );
      // ...and in the second managed zone too (multi-zone via the event path).
      await net.waitFor(
        async () => {
          const r = await net.exec(
            'dns-int',
            'dig @127.0.0.1 homebridge.infra.celilo.computer +short +time=5',
          );
          return r.exitCode === 0 && r.stdout.trim() === '10.0.20.20';
        },
        15_000,
        'homebridge.infra.celilo.computer registered via the event path',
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
