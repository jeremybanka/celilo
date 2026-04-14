/**
 * DHCP Server Capability Functions for GreenWave Router
 *
 * Exposes DHCP DNS configuration on the C4000XG ISP router.
 * Consumers (e.g., technitium) can set the DNS servers that
 * the router hands out to DHCP clients.
 */

import { defineCapabilityFunction } from '@celilo/capabilities';
import type { GreenwaveConfig } from '../conductor/types';
import { createIspRouter } from './isp-router-functions';

interface GreenwaveDhcpSecrets {
  router_username: string;
  router_password: string;
  [key: string]: string;
}

export default defineCapabilityFunction<'dhcp_server', GreenwaveConfig, GreenwaveDhcpSecrets>({
  capability: 'dhcp_server',
  handler: ({ config, secrets }) => {
    const router = createIspRouter({
      routerIp: config.router_ip,
      routerUsername: secrets.router_username,
      routerPassword: secrets.router_password,
    });

    return {
      async setDnsServers(servers: string[]): Promise<void> {
        await router.setDhcpDns(servers);
      },

      async getDnsServers(): Promise<string[]> {
        return router.getDhcpDns();
      },

      async setDomainName(domain: string): Promise<void> {
        await router.setDhcpDomainName(domain);
      },

      async getDomainName(): Promise<string> {
        return router.getDhcpDomainName();
      },
    };
  },
});
