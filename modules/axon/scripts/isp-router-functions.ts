/**
 * ISP Router Capability Functions
 *
 * Provides get_public_ip, add_port_forward, and list_port_forwards
 * as capability functions that other modules can call via context.capabilities.isp_router.
 *
 * Takes an optional `fetchImpl` so unit tests can run without real network.
 */

import type { Fetcher } from '@celilo/capabilities';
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

export interface CreateIspRouterDeps extends RouterCredentials {
  fetchImpl?: Fetcher;
}

/**
 * Every router request is bounded. These routers will accept a connection and
 * then never answer -- observed on the C4000XG on `Device.DHCPv4.Server.Pool.1.`,
 * where an unbounded fetch consumed a consumer's entire hook budget and surfaced
 * as "Hook total timeout exceeded" with nothing naming the router as the cause.
 * A bounded request fails fast and says who timed out.
 *
 * Kept for the Q1000K on the same firmware lineage. Not re-observed here, and
 * not worth waiting to re-observe: the failure is silent by construction.
 */
const ROUTER_REQUEST_TIMEOUT_MS = 8_000;

/**
 * Wrap a Fetcher so no single router request can hang forever.
 *
 * Races the request against a timer rather than relying solely on the abort
 * signal: aborting only helps if the underlying fetch HONORS the signal, and a
 * transport that ignores it would leave us awaiting a promise that never
 * settles -- reintroducing the exact hang this guards against. The signal is
 * still passed so a well-behaved fetch also releases the socket.
 */
export function withRequestTimeout(inner: Fetcher, timeoutMs: number): Fetcher {
  return async (input, init) => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`router request timed out after ${timeoutMs}ms: ${String(input)}`));
      }, timeoutMs);
    });
    try {
      return await Promise.race([inner(input, { ...init, signal: controller.signal }), expired]);
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * Create an ISP router capability interface.
 */
export function createIspRouter(deps: CreateIspRouterDeps) {
  const fetchImpl = withRequestTimeout(deps.fetchImpl ?? fetch, ROUTER_REQUEST_TIMEOUT_MS);

  async function withSession<T>(
    fn: (session: Awaited<ReturnType<typeof routerLogin>>) => Promise<T>,
  ): Promise<T> {
    const session = await routerLogin(
      deps.routerIp,
      deps.routerUsername,
      deps.routerPassword,
      fetchImpl,
    );
    try {
      return await fn(session);
    } finally {
      await routerLogout(session);
    }
  }

  return {
    async getPublicIp(): Promise<string> {
      return withSession((session) => getPublicIp(session));
    },

    async addPortForward(forward: PortForward): Promise<void> {
      return withSession(async (session) => {
        const existing = await listPortForwards(session);
        const conflict = existing.find(
          (r) =>
            r.externalPort === forward.externalPort && r.protocol === forward.protocol && r.enabled,
        );

        if (conflict) {
          if (
            conflict.internalIp === forward.internalIp &&
            conflict.internalPort === forward.internalPort
          ) {
            // Same rule already exists — idempotent
            return;
          }
          throw new Error(
            `Port ${forward.externalPort}/${forward.protocol} is already forwarded to ${conflict.internalIp}:${conflict.internalPort} (${conflict.description})`,
          );
        }

        await addPortForward(session, forward);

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
            `Router accepted the request but did not create the rule. This usually means the router cannot forward to ${forward.internalIp} (it may be on a different subnet than the router).`,
          );
        }
      });
    },

    async listPortForwards(): Promise<RouterPortForward[]> {
      return withSession((session) => listPortForwards(session));
    },

    async getDhcpDns(): Promise<string[]> {
      return withSession(async (session) => {
        const data = await routerGet(session, 'Device.DHCPv4.Server.Pool.1.');
        const dnsServers = extractParam(data, 'DNSServers');
        return dnsServers
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      });
    },

    async setDhcpDns(servers: string[]): Promise<void> {
      return withSession(async (session) => {
        const value = servers.join(',');

        await routerSet(session, 'Device.DHCPv4.Server.Pool.1.', {
          DNSServers: value,
        });

        // Also point the router's OWN resolver at these servers, because the
        // pool value alone does not survive (celilo#739).
        //
        // The Q1000K regenerates Pool.1.DNSServers from its upstream resolver
        // list — every ~15 minutes and again on any config commit — as
        // `<router-ip>,<first upstream>`. Writing only the pool means the value
        // above is correct when written, reads back correct, and is silently
        // replaced later; whether a given client got the right resolver came
        // down to when its lease happened to renew.
        //
        // X_AXON_CustomServer is the INPUT to that computation, and unlike the
        // pool value it survives both kinds of recompute (verified on live
        // hardware). Setting it does two things: the regenerated pool value
        // becomes `<router-ip>,<our resolver>` instead of an ISP address, and
        // the router itself resolves through `servers`, so a client that is
        // handed the router still gets correct answers. The remaining drift
        // becomes harmless rather than merely brief.
        //
        // The trade-off is real and deliberate: the router now depends on
        // `servers` being reachable for its own name resolution (NTP, firmware
        // checks), where it previously fell back to the ISP's resolvers.
        // Routing, NAT and DHCP do not need DNS, so the degradation is bounded
        // and self-healing. Anything consuming dhcp_server has already decided
        // these servers are the ones this network should use.
        await routerSet(session, 'Device.DNS.X_AXON_CustomServer.', {
          Enable: '1',
          DNSServers: value,
        });
      });
    },

    async getDhcpPool(): Promise<{ start: string; end: string }> {
      return withSession(async (session) => {
        const data = await routerGet(session, 'Device.DHCPv4.Server.Pool.1.');
        return {
          start: extractParam(data, 'MinAddress'),
          end: extractParam(data, 'MaxAddress'),
        };
      });
    },

    async setDhcpPool(start: string, end: string): Promise<void> {
      return withSession(async (session) => {
        await routerSet(session, 'Device.DHCPv4.Server.Pool.1.', {
          MinAddress: start,
          MaxAddress: end,
        });
      });
    },

    async getDhcpDomainName(): Promise<string> {
      return withSession(async (session) => {
        const data = await routerGet(session, 'Device.DHCPv4.Server.Pool.1.');
        return extractParam(data, 'DomainName');
      });
    },

    async setDhcpDomainName(domain: string): Promise<void> {
      return withSession(async (session) => {
        await routerSet(session, 'Device.DHCPv4.Server.Pool.1.', {
          DomainName: domain,
        });
      });
    },
  };
}
