/**
 * Firewall Capability Functions for GreenWave Router
 *
 * Wraps isp_router functions as the firewall capability for the
 * 'internal' zone. This router has an external interface (internet),
 * so exposeService can complete the chain without upstream delegation.
 *
 * Migrated to HOOK_API_V2 Phase 8: defineCapabilityFunction with the
 * canonical FirewallCapability interface from @celilo/capabilities.
 * The framework's wrapWithLogging decorator (Phase 6) auto-logs every
 * method call.
 */

import { defineCapabilityFunction } from '@celilo/capabilities';
import type { GreenwaveConfig } from '../celilo/types';
import { createIspRouter } from './isp-router-functions';
import { registerPortForward, unregisterPortForward } from './port-forward-registry';

interface GreenwaveFirewallSecrets {
  router_username: string;
  router_password: string;
  [key: string]: string;
}

export default defineCapabilityFunction<'firewall', GreenwaveConfig, GreenwaveFirewallSecrets>({
  capability: 'firewall',
  handler: ({ config, secrets }) => {
    const router = createIspRouter({
      routerIp: config.router_ip,
      routerUsername: secrets.router_username,
      routerPassword: secrets.router_password,
    });

    return {
      async exposeService(opts) {
        // Greenwave has an external interface — create port forwards directly
        const ports = opts.ports.map((p) => (typeof p === 'number' ? p : p.start));
        const protocol = opts.protocol || 'TCP';

        for (const port of ports) {
          await router.addPortForward({
            externalPort: port,
            internalPort: port,
            internalIp: opts.internalIp,
            protocol,
            description: opts.description,
          });
          registerPortForward({
            externalPort: port,
            internalPort: port,
            internalIp: opts.internalIp,
            protocol,
            description: opts.description,
          });
        }

        const externalIp = await router.getPublicIp();
        return { externalIp, natIp: opts.internalIp };
      },

      async unexposeService(opts) {
        const ports = opts.ports.map((p) => (typeof p === 'number' ? p : p.start));
        const protocol = opts.protocol || 'TCP';

        for (const port of ports) {
          unregisterPortForward(port, protocol);
        }
        // Physical removal from router is not yet implemented — forwards persist
        // until manually removed via the router UI.
      },

      async listExposedServices() {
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
  },
});
