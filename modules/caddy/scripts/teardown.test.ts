import { describe, expect, test } from 'bun:test';
import type { DeployedSystem } from '@celilo/capabilities';
import { createMockRunner, createSilentLogger } from '@celilo/capabilities';
import type {
  ExposeServiceRequest,
  FirewallCapability,
  UnexposeServiceRequest,
} from '@celilo/capabilities';
import type { CaddyConfig } from '../celilo/types';
import { caddyTeardown } from './teardown';

/** Mock runner: every ssh succeeds. Returns the runner + its recorded calls. */
function okRunner() {
  return createMockRunner([{ match: /^ssh /, result: { ok: true, stdout: '', stderr: '' } }]);
}

const baseConfig = {
  hostname: 'caddy-lxc',
  hostnames: ['www.iamtheinternet.org'],
  acme_email: 'admin@iamtheinternet.org',
  acme_ca: '',
} as unknown as CaddyConfig;

const baseSystems: DeployedSystem[] = [
  {
    name: 'main',
    hostname: 'caddy-lxc',
    ipv4_address: '10.0.10.10',
    zone: 'dmz',
    infrastructure: { type: 'container_service' },
  },
];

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
      return { externalIp: '203.0.113.100', natIp: '192.168.0.253' };
    },
    async unexposeService(req) {
      unexposeCalls.push(req);
    },
    async listExposedServices() {
      return [];
    },
  };
}

describe('caddyTeardown', () => {
  test('calls firewall.unexposeService with [80, 443] for the configured target_ip', async () => {
    const firewall = makeFirewall();

    await caddyTeardown({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { firewall },
      run: okRunner().run,
    });

    expect(firewall.unexposeCalls).toEqual([{ internalIp: '10.0.10.10', ports: [80, 443] }]);
  });

  test('uses the deployed system ipv4_address for unexposeService', async () => {
    const firewall = makeFirewall();

    await caddyTeardown({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { firewall },
      run: okRunner().run,
    });

    expect(firewall.unexposeCalls[0].internalIp).toBe('10.0.10.10');
  });

  test('stops + disables caddy and clears state on the host', async () => {
    const firewall = makeFirewall();
    const mock = okRunner();

    await caddyTeardown({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { firewall },
      run: mock.run,
    });

    const cmds = mock.calls.map((c) => c.cmd);
    expect(
      cmds.some((c) => c.includes('root@10.0.10.10') && c.includes('systemctl stop caddy')),
    ).toBe(true);
    expect(cmds.some((c) => c.includes('systemctl disable caddy'))).toBe(true);
    expect(cmds.some((c) => c.includes('rm -rf /etc/caddy/Caddyfile'))).toBe(true);
    // Web roots go too, so a machine teardown lands where a container teardown
    // does (terraform destroy takes /srv/www with the LXC).
    expect(cmds.some((c) => c.includes('/srv/www'))).toBe(true);
  });

  test('skips DNAT cleanup when firewall capability is missing (logs warning, does not throw)', async () => {
    const mock = okRunner();
    const logger = createSilentLogger();

    await caddyTeardown({
      config: baseConfig,
      systems: baseSystems,
      logger,
      capabilities: {},
      run: mock.run,
    });

    expect(
      logger.messages.some(
        (m) => m.level === 'warn' && m.message.includes('firewall capability not available'),
      ),
    ).toBe(true);
    // Host-side cleanup should still run.
    expect(mock.calls.some((c) => c.cmd.includes('systemctl stop caddy'))).toBe(true);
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
    const mock = okRunner();
    const logger = createSilentLogger();

    await caddyTeardown({
      config: baseConfig,
      systems: baseSystems,
      logger,
      capabilities: { firewall },
      run: mock.run,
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
    expect(mock.calls.some((c) => c.cmd.includes('systemctl stop caddy'))).toBe(true);
  });

  test('serviceCtl stop failure is logged and tolerated', async () => {
    const firewall = makeFirewall();
    const logger = createSilentLogger();
    // stop fails (host unreachable); everything else succeeds.
    const mock = createMockRunner([
      {
        match: 'systemctl stop caddy',
        result: { ok: false, stdout: '', stderr: 'ssh: no route to host' },
      },
      { match: /^ssh /, result: { ok: true, stdout: '', stderr: '' } },
    ]);

    await caddyTeardown({
      config: baseConfig,
      systems: baseSystems,
      logger,
      capabilities: { firewall },
      run: mock.run,
    });

    expect(
      logger.messages.some(
        (m) => m.level === 'warn' && m.message.includes('Failed to stop caddy service'),
      ),
    ).toBe(true);
    // unexpose still ran
    expect(firewall.unexposeCalls).toHaveLength(1);
  });

  test('skips host-side cleanup entirely when no system is deployed', async () => {
    const firewall = makeFirewall();
    const mock = okRunner();
    const logger = createSilentLogger();

    await caddyTeardown({
      config: baseConfig,
      systems: [],
      logger,
      capabilities: { firewall },
      run: mock.run,
    });

    expect(mock.calls).toEqual([]);
    expect(firewall.unexposeCalls).toEqual([]);
    expect(logger.messages.some((m) => m.message.includes('No container IP configured'))).toBe(
      true,
    );
  });
});
