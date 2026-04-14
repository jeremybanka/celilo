/**
 * ISP Router Capability Functions
 *
 * Provides get_public_ip, add_port_forward, and list_port_forwards
 * as capability functions that other modules can call via context.capabilities.isp_router.
 */

import {
  type PortForward,
  type RouterPortForward,
  addPortForward,
  extractParam,
  getPublicIp,
  listPortForwards,
  routerGet,
  routerLogin,
  routerLogout,
  routerSet,
} from './router-api';

interface RouterCredentials {
  routerIp: string;
  routerUsername: string;
  routerPassword: string;
}

/**
 * Create an ISP router capability interface
 */
export function createIspRouter(creds: RouterCredentials) {
  /**
   * Execute an operation with automatic login/logout
   */
  async function withSession<T>(fn: (session: Awaited<ReturnType<typeof routerLogin>>) => Promise<T>): Promise<T> {
    const session = await routerLogin(creds.routerIp, creds.routerUsername, creds.routerPassword);
    try {
      return await fn(session);
    } finally {
      await routerLogout(session);
    }
  }

  return {
    /**
     * Get the router's WAN public IP address
     */
    async getPublicIp(): Promise<string> {
      return withSession((session) => getPublicIp(session));
    },

    /**
     * Add a port forwarding rule
     */
    async addPortForward(forward: PortForward): Promise<void> {
      return withSession(async (session) => {
        // Check for conflicts first
        const existing = await listPortForwards(session);
        const conflict = existing.find(
          (r) =>
            r.externalPort === forward.externalPort &&
            r.protocol === forward.protocol &&
            r.enabled,
        );

        if (conflict) {
          if (conflict.internalIp === forward.internalIp && conflict.internalPort === forward.internalPort) {
            // Same rule already exists — idempotent
            return;
          }
          throw new Error(
            `Port ${forward.externalPort}/${forward.protocol} is already forwarded to ${conflict.internalIp}:${conflict.internalPort} (${conflict.description})`,
          );
        }

        await addPortForward(session, forward);

        // Verify the rule was actually created (router silently rejects some adds)
        const afterAdd = await listPortForwards(session);
        const created = afterAdd.find(
          (r) =>
            r.externalPort === forward.externalPort &&
            r.protocol === forward.protocol &&
            r.internalIp === forward.internalIp &&
            r.enabled,
        );
        if (!created) {
          throw new Error(
            `Router accepted the request but did not create the rule. ` +
              `This usually means the router cannot forward to ${forward.internalIp} ` +
              `(it may be on a different subnet than the router).`,
          );
        }
      });
    },

    /**
     * List current port forwarding rules
     */
    async listPortForwards(): Promise<RouterPortForward[]> {
      return withSession((session) => listPortForwards(session));
    },

    /**
     * Get the DNS servers currently configured for DHCP clients
     */
    async getDhcpDns(): Promise<string[]> {
      return withSession(async (session) => {
        const data = await routerGet(session, 'Device.DHCPv4.Server.Pool.1.');
        const dnsServers = extractParam(data, 'DNSServers');
        return dnsServers.split(',').map((s) => s.trim()).filter(Boolean);
      });
    },

    /**
     * Set the DNS servers handed out to DHCP clients
     */
    async setDhcpDns(servers: string[]): Promise<void> {
      return withSession(async (session) => {
        await routerSet(session, 'Device.DHCPv4.Server.Pool.1.', {
          DNSServers: servers.join(','),
        });
      });
    },

    /**
     * Get the search domain currently configured for DHCP clients
     */
    async getDhcpDomainName(): Promise<string> {
      return withSession(async (session) => {
        const data = await routerGet(session, 'Device.DHCPv4.Server.Pool.1.');
        return extractParam(data, 'DomainName');
      });
    },

    /**
     * Set the search domain handed out to DHCP clients
     */
    async setDhcpDomainName(domain: string): Promise<void> {
      return withSession(async (session) => {
        await routerSet(session, 'Device.DHCPv4.Server.Pool.1.', {
          DomainName: domain,
        });
      });
    },
  };
}
