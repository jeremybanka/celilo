/**
 * Firewall Capability Functions for GreenWave Router
 *
 * Wraps isp_router functions as the firewall capability for the 'internal' zone.
 * This router has an external interface (internet), so exposeService can
 * complete the chain without upstream delegation.
 */

import { createIspRouter } from './isp-router-functions';

interface RouterCredentials {
  routerIp: string;
  routerUsername: string;
  routerPassword: string;
}

interface ExposeServiceOpts {
  internalIp: string;
  ports: Array<number | { start: number; end: number }>;
  protocol?: 'TCP' | 'UDP';
  description: string;
}

interface ExposeServiceResult {
  externalIp: string;
  natIp: string;
}

interface ExposedService {
  externalPort: number;
  internalIp: string;
  internalPort: number;
  protocol: string;
  description: string;
}

/**
 * Create a firewall capability interface for the greenwave router
 */
export function createFirewall(creds: RouterCredentials) {
  const router = createIspRouter(creds);

  return {
    async exposeService(opts: ExposeServiceOpts): Promise<ExposeServiceResult> {
      // Greenwave has an external interface — create port forwards directly
      const ports = opts.ports.map((p) => (typeof p === 'number' ? p : p.start));

      for (const port of ports) {
        await router.addPortForward({
          externalPort: port,
          internalPort: port,
          internalIp: opts.internalIp,
          protocol: opts.protocol || 'TCP',
          description: opts.description,
        });
      }

      const externalIp = await router.getPublicIp();
      return { externalIp, natIp: opts.internalIp };
    },

    async unexposeService(opts: {
      internalIp: string;
      ports: number[];
    }): Promise<void> {
      // TODO: implement port forward removal on greenwave
      // For now, port forwards persist until manually removed
    },

    async listExposedServices(): Promise<ExposedService[]> {
      const forwards = await router.listPortForwards();
      return forwards
        .filter((f) => f.enabled)
        .map((f) => ({
          externalPort: f.externalPort,
          internalIp: f.internalIp,
          internalPort: f.internalPort,
          protocol: f.protocol,
          description: f.description,
        }));
    },
  };
}
