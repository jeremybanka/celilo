import { afterAll, describe, expect, test } from 'bun:test';
import { TECHNITIUM_DHCP_STACK } from '@celilo/e2e/fixtures';
import type { NetworkHandle } from '@celilo/e2e/types';

describe('technitium DNS with DHCP propagation', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('deploys technitium, configures DHCP DNS, and DHCP client resolves through it', async () => {
    net = await TECHNITIUM_DHCP_STACK().start();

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
    await net.celilo('module import /celilo/modules/namecheap');
    await net.celilo('module import /celilo/modules/greenwave');
    await net.celilo('module import /celilo/modules/iptables');
    await net.celilo('module import /celilo/modules/technitium');

    // --- Phase 2: Configure modules ---
    await net.celilo('module config set namecheap primary_domain iamtheinternet.org');
    await net.celilo('module secret set namecheap ddns_password test123');
    await net.celilo('module config set namecheap primary_domain iamtheinternet.org');
    await net.celilo('module config set greenwave router_ip 192.168.0.1');
    await net.celilo('module secret set greenwave router_username admin');
    await net.celilo('module secret set greenwave router_password admin');
    await net.celilo('module config set iptables nat_ip 192.168.0.253');
    await net.celilo('module config set iptables zones \'["internal","dmz"]\'');

    // Technitium
    await net.celilo('module config set technitium upstream_dns 100.100.0.1');
    await net.celilo('module config set technitium container_ip 192.168.0.53/24');
    await net.celilo('module config set technitium vmid 9999');
    await net.celilo('module config set technitium hostname dns-int');
    await net.celilo('module config set technitium primary_zone iamtheinternet.org');
    await net.celilo('module config set technitium gateway 192.168.0.254');
    await net.celilo('module config set technitium vlan 0');
    await net.celilo('module secret set technitium admin_password technitium-admin-pass');
    await net.celilo('module secret set technitium api_token test-api-token');

    // --- Phase 3: Verify DHCP client got a lease with default DNS ---
    // Before technitium deploys, the DHCP lease should show 192.168.0.1 as DNS
    const leaseCheck = await net.exec(
      'dhcp-client',
      'cat /var/lib/dhcp/dhclient.leases 2>/dev/null',
    );
    expect(leaseCheck.exitCode).toBe(0);
    expect(leaseCheck.stdout).toContain('192.168.0.1');

    // --- Phase 4: Deploy infrastructure modules ---
    const namecheap = await net.celilo('module deploy namecheap --no-interactive');
    expect(namecheap.exitCode).toBe(0);

    const greenwave = await net.celilo('module deploy greenwave --no-interactive');
    expect(greenwave.exitCode).toBe(0);

    const iptables = await net.celilo('module deploy iptables');
    expect(iptables.exitCode).toBe(0);

    // --- Phase 5: Deploy Technitium ---
    // on_install hook should call dhcp_server.setDnsServers([192.168.0.53])
    // which updates dnsmasq on the greenwave simulator
    const technitium = await net.celilo('module deploy technitium --no-interactive', 180_000);
    expect(technitium.exitCode).toBe(0);

    // --- Phase 6: Restart dnsmasq to apply the updated config ---
    // The on_install hook updated the greenwave simulator's DHCP DNS settings.
    // Restart dnsmasq so it serves the new config.
    await net.exec(
      'fw-isp',
      'pkill -9 dnsmasq; sleep 1; dnsmasq --conf-dir=/etc/dnsmasq.d --log-facility=/dev/stderr',
    );

    // --- Phase 7: Renew DHCP lease on the client ---
    await net.exec(
      'dhcp-client',
      'pkill dhclient 2>/dev/null; rm -f /var/lib/dhcp/dhclient.leases; sleep 1; dhclient -v eth0 2>&1 || true',
    );

    // Verify DHCP client now has Technitium as DNS in lease
    const leaseAfter = await net.exec(
      'dhcp-client',
      'cat /var/lib/dhcp/dhclient.leases 2>/dev/null',
    );
    expect(leaseAfter.stdout).toContain('192.168.0.53');

    // --- Phase 8: Verify DHCP client can resolve through Technitium ---
    // Query the DNS record that was auto-registered during backfill
    const digResult = await net.exec(
      'dhcp-client',
      'dig @192.168.0.53 dns-int.iamtheinternet.org +short +time=5',
    );
    expect(digResult.exitCode).toBe(0);
    expect(digResult.stdout.trim()).toBe('192.168.0.53');
  }, 300_000);
});
