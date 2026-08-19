import { describe, expect, test } from 'bun:test';
import { createMockRunner } from '@celilo/capabilities';
import type { DnsmasqDhcpConfig } from '../celilo/types';
import { convergeDnsmasq } from './converge';

const config: DnsmasqDhcpConfig = {
  server_ip: '192.168.0.35',
  interface: 'enp3s0',
  subnet: '10.77.20.0/24',
  gateway: '10.77.20.1',
  pool_start: '10.77.20.100',
  pool_end: '10.77.20.199',
  dns_servers: ['1.1.1.1', '9.9.9.9'],
  domain_name: 'home.arpa',
  lease_time: '12h',
};

describe('convergeDnsmasq', () => {
  test('uses the atomic rendered-config primitive with syntax validation and restart', () => {
    const mock = createMockRunner([
      { match: /^ssh /, result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' } },
    ]);

    convergeDnsmasq(config, mock.run);

    expect(mock.calls).toHaveLength(1);
    expect(mock.calls[0].cmd).toContain('/etc/dnsmasq.d/celilo-internal.conf');
    expect(mock.calls[0].cmd).toContain('/var/lib/celilo/config-state/dnsmasq-internal.conf');
    expect(mock.calls[0].cmd).toContain('dnsmasq --test --conf-file=');
    expect(mock.calls[0].cmd).toContain('ln -sfn');
    expect(mock.calls[0].cmd).toContain('systemctl restart dnsmasq');
    expect(mock.calls[0].input).toContain('dhcp-range=10.77.20.100,10.77.20.199');
    expect(mock.calls[0].input).toContain('interface=enp3s0');
  });

  test('surfaces an activation failure', () => {
    const mock = createMockRunner([
      { match: /^ssh /, result: { ok: false, stdout: '', stderr: 'restart failed' } },
    ]);
    expect(() => convergeDnsmasq(config, mock.run)).toThrow('restart failed');
  });

  test('keeps Celilo state outside the dnsmasq include directory', () => {
    const mock = createMockRunner([
      { match: /^ssh /, result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' } },
    ]);

    convergeDnsmasq(config, mock.run);

    const command = mock.calls[0].cmd;
    expect(command).toContain('/var/lib/celilo/config-state/dnsmasq-internal.conf.celilo-bak');
    expect(command).toContain('/var/lib/celilo/config-state/dnsmasq-internal.conf.celilo-prev');
    expect(command).toContain('/etc/dnsmasq.d/celilo-internal.conf.celilo-bak');
    expect(command).toContain('/etc/dnsmasq.d/celilo-internal.conf.celilo-prev');
  });
});
