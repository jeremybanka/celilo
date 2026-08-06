import { describe, expect, test } from 'bun:test';
import { createMockRunner, createSilentLogger } from '@celilo/capabilities';
import type { IptablesConfig } from '../celilo/types';
import { iptablesHealthCheck } from './health-check';

const baseConfig = {
  firewall_ip: '192.168.0.254',
  nat_ip: '192.168.0.253',
  zones: ['internal'],
  nat_rules: [],
} as unknown as IptablesConfig;

describe('iptablesHealthCheck', () => {
  test('returns unhealthy and short-circuits when SSH fails', async () => {
    const { run, calls } = createMockRunner([
      { match: 'hostname', result: { ok: false, stdout: '', stderr: 'connection refused' } },
    ]);

    const result = await iptablesHealthCheck({
      run,
      config: baseConfig,
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('unhealthy');
    expect(result.checks).toHaveLength(1);
    expect(result.checks[0].name).toBe('ssh_access');
    expect(calls).toHaveLength(1);
  });

  test('healthy when SSH + iptables + NAT all respond (even with no DNAT rules)', async () => {
    const { run } = createMockRunner([
      { match: 'hostname', result: { ok: true, stdout: 'fw01', stderr: '' } },
      { match: 'iptables -L -n', result: { ok: true, stdout: 'Chain INPUT', stderr: '' } },
      {
        match: 'iptables -t nat -L PREROUTING',
        result: { ok: true, stdout: 'Chain PREROUTING (policy ACCEPT)', stderr: '' },
      },
    ]);

    const result = await iptablesHealthCheck({
      run,
      config: baseConfig,
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('healthy');
    const nat = result.checks.find((c) => c.name === 'nat_rules');
    expect(nat?.status).toBe('pass');
    expect(nat?.message).toContain('No DNAT rules');
  });

  test('counts DNAT rules from nat table output', async () => {
    const natOut = [
      'DNAT       tcp  --  0.0.0.0/0   192.168.0.253   tcp dpt:80 to:10.0.10.10:80',
      'DNAT       tcp  --  0.0.0.0/0   192.168.0.253   tcp dpt:443 to:10.0.10.10:443',
    ].join('\n');
    const { run } = createMockRunner([
      { match: 'hostname', result: { ok: true, stdout: 'fw01', stderr: '' } },
      { match: 'iptables -L -n', result: { ok: true, stdout: 'Chain INPUT', stderr: '' } },
      { match: 'iptables -t nat -L PREROUTING', result: { ok: true, stdout: natOut, stderr: '' } },
    ]);

    const result = await iptablesHealthCheck({
      run,
      config: baseConfig,
      logger: createSilentLogger(),
    });

    const nat = result.checks.find((c) => c.name === 'nat_rules');
    expect(nat?.message).toContain('2 DNAT rule(s) active');
    expect(nat?.details).toContain('DNAT');
  });

  test('unhealthy when iptables check fails', async () => {
    const { run } = createMockRunner([
      { match: 'hostname', result: { ok: true, stdout: 'fw01', stderr: '' } },
      { match: 'iptables -L -n', result: { ok: false, stdout: '', stderr: 'permission denied' } },
      { match: 'iptables -t nat -L PREROUTING', result: { ok: true, stdout: '', stderr: '' } },
    ]);

    const result = await iptablesHealthCheck({
      run,
      config: baseConfig,
      logger: createSilentLogger(),
    });

    expect(result.status).toBe('unhealthy');
  });
});
