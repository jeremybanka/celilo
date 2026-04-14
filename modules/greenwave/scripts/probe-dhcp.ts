/**
 * Probe the C4000XG router for DHCP-related API endpoints.
 * Run with: bun run modules/greenwave/scripts/probe-dhcp.ts <router_ip> <username> <password>
 *
 * This is a diagnostic script -- not part of the module's normal operation.
 */

import { routerGet, routerLogin, routerLogout } from './router-api';

const DHCP_PATHS = [
  'Device.DHCPv4.',
  'Device.DHCPv4.Server.',
  'Device.DHCPv4.Server.Pool.',
  'Device.DHCPv4.Server.Pool.1.',
  'Device.DHCPv4.Server.Pool.1.Option.',
  'Device.DHCPv4.Server.Pool.1.StaticAddress.',
  'Device.DHCPv4.Client.',
  'Device.DNS.',
  'Device.DNS.Client.',
  'Device.DNS.Client.Server.',
  'Device.DNS.Relay.',
  'Device.IP.Interface.1.',
  'Device.IP.Interface.1.IPv4Address.',
];

async function main() {
  const [routerIp, username, password] = process.argv.slice(2);

  if (!routerIp || !username || !password) {
    console.error('Usage: bun run probe-dhcp.ts <router_ip> <username> <password>');
    process.exit(1);
  }

  console.log(`Probing ${routerIp} for DHCP/DNS endpoints...\n`);

  const session = await routerLogin(routerIp, username, password);

  try {
    for (const path of DHCP_PATHS) {
      try {
        const data = await routerGet(session, path);
        console.log(`=== ${path} ===`);
        console.log(JSON.stringify(data, null, 2));
        console.log();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.log(`=== ${path} === ERROR: ${msg}\n`);
      }
    }
  } finally {
    await routerLogout(session);
  }
}

main().catch(console.error);
