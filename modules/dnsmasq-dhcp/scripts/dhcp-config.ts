import { isIP } from 'node:net';
import type { DnsmasqDhcpConfig } from '../celilo/types';

export const MANAGED_CONFIG_PATH = '/etc/dnsmasq.d/celilo-internal.conf';
export const RENDERED_CONFIG_PATH = '/var/lib/celilo/config-state/dnsmasq-internal.conf';

export function ipv4ToNumber(address: string): number {
  if (isIP(address) !== 4) throw new Error(`Invalid IPv4 address: ${address}`);
  return address.split('.').reduce((value, octet) => value * 256 + Number(octet), 0) >>> 0;
}

export function parseCidr(cidr: string): { network: number; broadcast: number; mask: string } {
  const match = /^(.+)\/(\d{1,2})$/.exec(cidr);
  if (!match || isIP(match[1]) !== 4) throw new Error(`Invalid IPv4 CIDR: ${cidr}`);
  const prefix = Number(match[2]);
  if (prefix < 1 || prefix > 30)
    throw new Error(`DHCP subnet prefix must be /1 through /30: ${cidr}`);
  const maskNumber = (0xffffffff << (32 - prefix)) >>> 0;
  const address = ipv4ToNumber(match[1]);
  const network = (address & maskNumber) >>> 0;
  const broadcast = (network | (~maskNumber >>> 0)) >>> 0;
  const mask = [24, 16, 8, 0].map((shift) => (maskNumber >>> shift) & 255).join('.');
  return { network, broadcast, mask };
}

export function normalizeDnsServers(raw: unknown): string[] {
  const servers = Array.isArray(raw)
    ? raw.map(String)
    : typeof raw === 'string'
      ? raw.split(',').map((part) => part.trim())
      : [];
  return servers.filter(Boolean);
}

export function validateDhcpConfig(config: DnsmasqDhcpConfig): void {
  if (isIP(config.server_ip) !== 4)
    throw new Error(`Invalid management IPv4 address: ${config.server_ip}`);
  if (!/^[A-Za-z0-9_.:-]+$/.test(config.interface)) throw new Error('Invalid DHCP interface name');
  if (!config.subnet) throw new Error('subnet is unset; define network.internal.subnet');
  if (!config.gateway) throw new Error('gateway is unset; define network.internal.gateway');
  const subnet = parseCidr(config.subnet);
  const start = ipv4ToNumber(config.pool_start);
  const end = ipv4ToNumber(config.pool_end);
  const gateway = ipv4ToNumber(config.gateway);
  for (const [name, value] of [
    ['pool_start', start],
    ['pool_end', end],
    ['gateway', gateway],
  ] as const) {
    if (value <= subnet.network || value >= subnet.broadcast) {
      throw new Error(`${name} must be a usable address inside ${config.subnet}`);
    }
  }
  if (start > end) throw new Error('pool_start must not be greater than pool_end');
  if (gateway >= start && gateway <= end)
    throw new Error('gateway must not be inside the DHCP pool');
  const dns = normalizeDnsServers(config.dns_servers);
  if (dns.length === 0 || dns.some((address) => isIP(address) !== 4)) {
    throw new Error('dns_servers must contain one or more IPv4 addresses');
  }
  if (
    !/^(?=.{1,253}$)([A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(
      config.domain_name,
    )
  ) {
    throw new Error(`Invalid domain name: ${config.domain_name}`);
  }
  if (!/^\d+[smhdw]$/.test(config.lease_time))
    throw new Error('lease_time must look like 30m, 12h, or 1d');
}

export function renderDnsmasqConfig(config: DnsmasqDhcpConfig): string {
  validateDhcpConfig(config);
  const { mask } = parseCidr(config.subnet as string);
  const dns = normalizeDnsServers(config.dns_servers);
  return [
    '# Managed by celilo. DO NOT EDIT BY HAND.',
    '# DHCP only; internal DNS is provided by a separate capability.',
    'port=0',
    `interface=${config.interface}`,
    'bind-dynamic',
    'dhcp-authoritative',
    `dhcp-range=${config.pool_start},${config.pool_end},${mask},${config.lease_time}`,
    `dhcp-option=option:router,${config.gateway}`,
    `dhcp-option=option:dns-server,${dns.join(',')}`,
    `dhcp-option=option:domain-name,${config.domain_name}`,
    `domain=${config.domain_name}`,
    '',
  ].join('\n');
}

export function readDnsServers(content: string): string[] {
  const line = content
    .split('\n')
    .find((value) => value.startsWith('dhcp-option=option:dns-server,'));
  return line ? line.split(',').slice(1).filter(Boolean) : [];
}

export function readDomainName(content: string): string {
  const line = content
    .split('\n')
    .find((value) => value.startsWith('dhcp-option=option:domain-name,'));
  return line?.slice('dhcp-option=option:domain-name,'.length).trim() ?? '';
}
