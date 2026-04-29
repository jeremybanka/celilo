import { describe, expect, test } from 'bun:test';
import { createSilentLogger } from '@celilo/capabilities';
import type {
  ExposeServiceRequest,
  FirewallCapability,
  UnexposeServiceRequest,
} from '@celilo/capabilities';
import type { CaddyConfig } from '../celilo/types';
import type { RemoteExec } from './teardown';
import { caddyTeardown } from './teardown';

const baseConfig = {
  target_ip: '10.0.10.10',
  hostname: 'caddy-lxc',
  hostnames: ['www.iamtheinternet.org'],
  acme_email: 'admin@iamtheinternet.org',
  acme_ca: '',
} as unknown as CaddyConfig;

function makeFirewall(): FirewallCapability & {
  unexposeCalls: UnexposeServiceRequest[];
  exposeCalls: ExposeServiceRequest[];
} {
  const unexposeCalls: UnexposeServiceRequest[] = [];
  const exposeCalls: ExposeServiceRequest[] = [];
  return {
    unexposeCalls,
    exposeCalls,
    async exposeService(req) {
      exposeCalls.push(req);
      return { externalIp: '100.100.0.100', natIp: '192.168.0.253' };
    },
    async unexposeService(req) {
      unexposeCalls.push(req);
    },
    async listExposedServices() {
      return [];
    },
  };
}

function makeRemoteExec(): RemoteExec & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    stopCaddy(host) {
      calls.push(`stopCaddy:${host}`);
    },
    cleanCaddyState(host) {
      calls.push(`cleanCaddyState:${host}`);
    },
  };
}

describe('caddyTeardown', () => {
  test('calls firewall.unexposeService with [80, 443] for the configured target_ip', async () => {
    const firewall = makeFirewall();
    const remoteExec = makeRemoteExec();

    await caddyTeardown({
      config: baseConfig,
      logger: createSilentLogger(),
      capabilities: { firewall },
      remoteExec,
    });

    expect(firewall.unexposeCalls).toEqual([
      { internalIp: '10.0.10.10', ports: [80, 443] },
    ]);
  });

  test('strips CIDR off target_ip before passing to unexposeService', async () => {
    const firewall = makeFirewall();
    const remoteExec = makeRemoteExec();
    const config = { ...baseConfig, target_ip: '10.0.10.10/24' } as unknown as CaddyConfig;

    await caddyTeardown({
      config,
      logger: createSilentLogger(),
      capabilities: { firewall },
      remoteExec,
    });

    expect(firewall.unexposeCalls[0].internalIp).toBe('10.0.10.10');
  });

  test('also stops caddy and cleans state on the host', async () => {
    const firewall = makeFirewall();
    const remoteExec = makeRemoteExec();

    await caddyTeardown({
      config: baseConfig,
      logger: createSilentLogger(),
      capabilities: { firewall },
      remoteExec,
    });

    expect(remoteExec.calls).toEqual([
      'stopCaddy:10.0.10.10',
      'cleanCaddyState:10.0.10.10',
    ]);
  });

  test('skips DNAT cleanup when firewall capability is missing (logs warning, does not throw)', async () => {
    const remoteExec = makeRemoteExec();
    const logger = createSilentLogger();

    await caddyTeardown({
      config: baseConfig,
      logger,
      capabilities: {},
      remoteExec,
    });

    expect(
      logger.messages.some(
        (m) => m.level === 'warn' && m.message.includes('firewall capability not available'),
      ),
    ).toBe(true);
    // Host-side cleanup should still run.
    expect(remoteExec.calls).toContain('stopCaddy:10.0.10.10');
  });

  test('firewall.unexposeService failure is logged and tolerated (best-effort)', async () => {
    const firewall: FirewallCapability = {
      async exposeService() {
        return { externalIp: '', natIp: '' };
      },
      async unexposeService() {
        throw new Error('iptables connection refused');
      },
      async listExposedServices() {
        return [];
      },
    };
    const remoteExec = makeRemoteExec();
    const logger = createSilentLogger();

    await caddyTeardown({
      config: baseConfig,
      logger,
      capabilities: { firewall },
      remoteExec,
    });

    expect(
      logger.messages.some(
        (m) =>
          m.level === 'warn' &&
          m.message.includes('Failed to unexpose service') &&
          m.message.includes('connection refused'),
      ),
    ).toBe(true);
    // Host-side cleanup proceeds despite the firewall failure.
    expect(remoteExec.calls).toContain('stopCaddy:10.0.10.10');
  });

  test('SSH stopCaddy failure is logged and tolerated', async () => {
    const firewall = makeFirewall();
    const logger = createSilentLogger();
    const remoteExec: RemoteExec = {
      stopCaddy() {
        throw new Error('ssh: no route to host');
      },
      cleanCaddyState() {
        // proceeds even after stopCaddy fails
      },
    };

    await caddyTeardown({
      config: baseConfig,
      logger,
      capabilities: { firewall },
      remoteExec,
    });

    expect(
      logger.messages.some(
        (m) => m.level === 'warn' && m.message.includes('Failed to stop caddy service'),
      ),
    ).toBe(true);
    // unexpose still ran
    expect(firewall.unexposeCalls).toHaveLength(1);
  });

  test('skips host-side cleanup entirely when target_ip is empty', async () => {
    const firewall = makeFirewall();
    const remoteExec = makeRemoteExec();
    const logger = createSilentLogger();
    const config = { ...baseConfig, target_ip: '' } as unknown as CaddyConfig;

    await caddyTeardown({
      config,
      logger,
      capabilities: { firewall },
      remoteExec,
    });

    expect(remoteExec.calls).toEqual([]);
    expect(firewall.unexposeCalls).toEqual([]);
    expect(
      logger.messages.some((m) => m.message.includes('No container IP configured')),
    ).toBe(true);
  });
});
