import { describe, expect, test } from 'bun:test';
import type { DnsmasqDhcpConfig } from '../celilo/types';
import {
  readDnsServers,
  readDomainName,
  renderDnsmasqConfig,
  validateDhcpConfig,
} from './dhcp-config';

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

describe('dnsmasq DHCP config', () => {
  test('renders a DHCP-only, interface-bound config', () => {
    const rendered = renderDnsmasqConfig(config);
    expect(rendered).toContain('port=0');
    expect(rendered).toContain('interface=enp3s0');
    expect(rendered).toContain('dhcp-range=10.77.20.100,10.77.20.199,255.255.255.0,12h');
    expect(readDnsServers(rendered)).toEqual(['1.1.1.1', '9.9.9.9']);
    expect(readDomainName(rendered)).toBe('home.arpa');
  });

  test('rejects a pool outside the declared internal subnet', () => {
    expect(() => validateDhcpConfig({ ...config, pool_end: '10.77.21.199' })).toThrow('inside');
  });

  test('rejects a gateway inside the dynamic pool', () => {
    expect(() => validateDhcpConfig({ ...config, gateway: '10.77.20.150' })).toThrow(
      'inside the DHCP pool',
    );
  });

  test('rejects malformed DNS and lease values', () => {
    expect(() => validateDhcpConfig({ ...config, dns_servers: ['nope'] })).toThrow('IPv4');
    expect(() => validateDhcpConfig({ ...config, lease_time: 'forever' })).toThrow('lease_time');
  });

  test('rejects a malformed management address', () => {
    expect(() => validateDhcpConfig({ ...config, server_ip: 'glovary.local' })).toThrow(
      'management IPv4',
    );
  });
});
