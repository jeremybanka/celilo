/**
 * Set the DHCP DNS server on the C4000XG router.
 * Run with: bun run modules/greenwave/scripts/set-dhcp-dns.ts <router_ip> <username> <password> <dns_ip>
 *
 * Example: bun run modules/greenwave/scripts/set-dhcp-dns.ts 192.168.0.1 admin mypass 192.168.0.151
 */

import { extractParam, routerGet, routerLogin, routerLogout, routerSet } from './router-api';

async function main() {
  const [routerIp, username, password, dnsIp] = process.argv.slice(2);

  if (!routerIp || !username || !password || !dnsIp) {
    console.error('Usage: bun run set-dhcp-dns.ts <router_ip> <username> <password> <dns_ip>');
    process.exit(1);
  }

  const session = await routerLogin(routerIp, username, password);

  try {
    // Read current setting
    const before = await routerGet(session, 'Device.DHCPv4.Server.Pool.1.');
    const currentDns = extractParam(before, 'DNSServers');
    console.log(`Current DNSServers: ${currentDns}`);

    // Set new DNS
    console.log(`Setting DNSServers to: ${dnsIp}`);
    const result = await routerSet(session, 'Device.DHCPv4.Server.Pool.1.', {
      DNSServers: dnsIp,
    });
    console.log('Set result:', JSON.stringify(result, null, 2));

    // Verify
    const after = await routerGet(session, 'Device.DHCPv4.Server.Pool.1.');
    const newDns = extractParam(after, 'DNSServers');
    console.log(`Verified DNSServers: ${newDns}`);

    if (newDns.includes(dnsIp)) {
      console.log('\nSuccess! DHCP clients will now receive Technitium as their DNS server.');
      console.log(
        'Note: Existing clients need to renew their lease (or reconnect) to pick up the change.',
      );
    } else {
      console.log('\nWarning: Value may not have been applied. Check the router web UI.');
    }
  } finally {
    await routerLogout(session);
  }
}

main().catch(console.error);
