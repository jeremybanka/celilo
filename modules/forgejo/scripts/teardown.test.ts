/**
 * Tests for the forgejo on_uninstall hook. Covers the firewall
 * unexpose + Caddy unregister calls that unwind Phase 1.5 + 1.2.
 *
 * Failure tolerance: every unwind step is best-effort. A transient
 * outage in Caddy or the firewall API shouldn't strand a module in
 * a half-removed state; terraform destroy follows regardless. The
 * tests verify the warned-but-non-fatal pattern.
 */

import { describe, expect, test } from 'bun:test';
import { createSilentLogger } from '@celilo/capabilities';
import type {
  DeployedSystem,
  FirewallCapability,
  PublicWebCapability,
  UnexposeServiceRequest,
} from '@celilo/capabilities';
import type { ForgejoConfig } from '../celilo/types';
import { forgejoTeardown } from './teardown';

const baseConfig: ForgejoConfig = {
  hostname: 'forgejo',
  forgejo_version: '9.0.0',
  forgejo_fqdn: 'forgejo.lab.example.com',
  admin_email: 'admin@example.com',
  admin_username: 'forgejo-admin',
  ssh_external_port: 2222,
};

// The container forgejo deployed onto; addresses are already CIDR-stripped.
const baseSystems: DeployedSystem[] = [
  {
    name: 'main',
    hostname: 'forgejo',
    ipv4_address: '10.0.20.42',
    zone: 'app',
    infrastructure: { type: 'container_service' },
  },
];

function makePublicWeb(): PublicWebCapability & { unregisterCalls: number } {
  let unregisterCalls = 0;
  return {
    get unregisterCalls() {
      return unregisterCalls;
    },
    defaultHostname: 'lab.example.com',
    async registerReverseProxy() {
      return { success: true, path: '/' };
    },
    async register_route() {
      return { success: true };
    },
    async publishStaticSite() {
      return { success: true, filesUploaded: 0, contentHash: '' };
    },
    async upload_static_assets() {
      return { success: true, filesUploaded: 0, contentHash: '' };
    },
    async unregister_routes() {
      unregisterCalls += 1;
    },
    async getServerIp() {
      return '10.0.0.1';
    },
  } as unknown as PublicWebCapability & { unregisterCalls: number };
}

function makeFirewall(): FirewallCapability & { unexposeCalls: UnexposeServiceRequest[] } {
  const unexposeCalls: UnexposeServiceRequest[] = [];
  return {
    unexposeCalls,
    async exposeService() {
      return { externalIp: '', natIp: '' };
    },
    async unexposeService(req: UnexposeServiceRequest) {
      unexposeCalls.push(req);
    },
    async listExposedServices() {
      return [];
    },
  } as unknown as FirewallCapability & { unexposeCalls: UnexposeServiceRequest[] };
}

describe('forgejo teardown hook', () => {
  test('closes the SSH port forward with the correct internalIp + port', async () => {
    const firewall = makeFirewall();
    await forgejoTeardown({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { firewall, public_web: makePublicWeb() },
    });
    expect(firewall.unexposeCalls).toHaveLength(1);
    expect(firewall.unexposeCalls[0].internalIp).toBe('10.0.20.42');
    expect(firewall.unexposeCalls[0].ports).toEqual([2222]);
  });

  test('unregisters Caddy routes', async () => {
    const publicWeb = makePublicWeb();
    await forgejoTeardown({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { firewall: makeFirewall(), public_web: publicWeb },
    });
    expect(publicWeb.unregisterCalls).toBe(1);
  });

  test('uses the deployed system ipv4_address as unexposeService internalIp', async () => {
    const firewall = makeFirewall();
    await forgejoTeardown({
      config: baseConfig,
      systems: [{ ...baseSystems[0], ipv4_address: '10.0.20.99' }],
      logger: createSilentLogger(),
      capabilities: { firewall, public_web: makePublicWeb() },
    });
    expect(firewall.unexposeCalls[0].internalIp).toBe('10.0.20.99');
  });

  test('continues teardown when firewall.unexposeService fails', async () => {
    const firewall = makeFirewall();
    firewall.unexposeService = async () => {
      throw new Error('firewall API stuck');
    };
    const publicWeb = makePublicWeb();
    await forgejoTeardown({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { firewall, public_web: publicWeb },
    });
    // Failure in firewall didn't stop the Caddy unwind.
    expect(publicWeb.unregisterCalls).toBe(1);
  });

  test('continues teardown when public_web.unregister_routes fails', async () => {
    const publicWeb = makePublicWeb();
    publicWeb.unregister_routes = async () => {
      throw new Error('caddy unreachable');
    };
    // Teardown itself completes — no throw.
    await expect(
      forgejoTeardown({
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: { firewall: makeFirewall(), public_web: publicWeb },
      }),
    ).resolves.toBeUndefined();
  });

  test('warns but does not throw when firewall capability is missing', async () => {
    await expect(
      forgejoTeardown({
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: { public_web: makePublicWeb() },
      }),
    ).resolves.toBeUndefined();
  });

  test('warns but does not throw when public_web capability is missing', async () => {
    await expect(
      forgejoTeardown({
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: { firewall: makeFirewall() },
      }),
    ).resolves.toBeUndefined();
  });
});
