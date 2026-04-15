import { afterAll, describe, expect, test } from 'bun:test';
import { TECHNITIUM_STACK } from '@celilo/e2e/fixtures';
import type { NetworkHandle } from '@celilo/e2e/types';

describe('technitium DNS deployment', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('deploys technitium and provides cross-zone DNS resolution', async () => {
    net = await TECHNITIUM_STACK().start();

    // --- Phase 0: Add machines ---
    await net.celilo('machine add 192.168.0.1 --ssh-user root --earmark greenwave');
    await net.celilo('machine add 192.168.0.254 --ssh-user root --earmark iptables');
    await net.celilo(
      'machine add 192.168.0.53 --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone internal',
    );
    await net.celilo(
      'machine add 10.0.10.10 --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone dmz',
    );

    // --- Phase 1: Import modules ---
    await net.celilo('module import /celilo/modules/greenwave');
    await net.celilo('module import /celilo/modules/iptables');
    await net.celilo('module import /celilo/modules/technitium');

    // --- Phase 2: Configure modules ---
    await net.celilo('module config set greenwave router_ip 192.168.0.1');
    await net.celilo('module secret set greenwave router_username admin');
    await net.celilo('module secret set greenwave router_password admin');
    await net.celilo('module config set iptables nat_ip 192.168.0.253');
    await net.celilo('module config set iptables zones \'["internal","dmz"]\'');

    // Technitium - primary_zone auto-derived from system primary_domain
    // Set infrastructure vars manually (no IPAM for internal zone yet)
    await net.celilo('module config set technitium upstream_dns 100.100.0.1');
    await net.celilo('module config set technitium container_ip 192.168.0.53/24');
    await net.celilo('module config set technitium vmid 9999');
    await net.celilo('module config set technitium hostname dns-int');
    await net.celilo('module config set technitium primary_zone iamtheinternet.org');
    await net.celilo('module config set technitium gateway 192.168.0.254');
    await net.celilo('module config set technitium vlan 0');
    await net.celilo('module secret set technitium admin_password technitium-admin-pass');
    await net.celilo('module secret set technitium api_token test-api-token');

    // --- Phase 3: Deploy infrastructure modules ---
    const greenwave = await net.celilo('module deploy greenwave --no-interactive');
    expect(greenwave.exitCode).toBe(0);

    const iptables = await net.celilo('module deploy iptables');
    expect(iptables.exitCode).toBe(0);

    // --- Phase 4: Deploy Technitium ---
    const technitium = await net.celilo('module deploy technitium --no-interactive', 180_000);
    expect(technitium.exitCode).toBe(0);

    // Verify Technitium service is running
    await net.waitFor(
      async () => {
        const result = await net.exec('dns-int', 'systemctl is-active dns 2>/dev/null');
        return result.stdout.trim() === 'active';
      },
      30_000,
      'Technitium service active',
    );

    // Verify web UI / API responding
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

    // Verify DNS port 53 is responding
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

    // --- Phase 5: Update system DNS config to point at Technitium ---
    const setDns = await net.celilo('system config set dns.primary 192.168.0.53');
    expect(setDns.exitCode).toBe(0);

    const dnsConfig = await net.celilo('system config get dns.primary');
    expect(dnsConfig.stdout).toContain('192.168.0.53');

    // --- Phase 6: Verify recursive resolution (external names) ---
    // Technitium should forward external queries to the upstream resolver
    await net.waitFor(
      async () => {
        const result = await net.exec(
          'dns-int',
          'dig @127.0.0.1 iamtheinternet.org +short +time=5',
        );
        return result.exitCode === 0 && result.stdout.trim().length > 0;
      },
      30_000,
      'Technitium resolving external names via upstream',
    );

    // --- Phase 7: Verify authoritative zone ---
    // Technitium should be authoritative for the internal zone we configured
    const internalZone = await net.exec(
      'dns-int',
      'dig @127.0.0.1 home.iamtheinternet.org SOA +short +time=5',
    );
    expect(internalZone.exitCode).toBe(0);
    expect(internalZone.stdout.trim().length).toBeGreaterThan(0);

    // --- Phase 8: Verify cross-zone DNS resolution ---
    // A DMZ machine (10.0.10.10) should reach Technitium (192.168.0.53)
    // through the firewall and resolve names
    await net.waitFor(
      async () => {
        const result = await net.exec(
          'caddy',
          'dig @192.168.0.53 iamtheinternet.org +short +time=5',
        );
        return result.exitCode === 0 && result.stdout.trim().length > 0;
      },
      30_000,
      'DMZ machine resolving through Technitium (cross-zone)',
    );
  }, 300_000);
});
