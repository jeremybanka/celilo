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
        await routerSet(session, 'Device.DHCPv4.Server.Pool.1.', {
          DNSServers: servers.join(','),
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
