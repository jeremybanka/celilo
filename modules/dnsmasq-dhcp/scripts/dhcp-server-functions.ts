import { execFileSync } from 'node:child_process';
import { defineCapabilityFunction, execRunner, probe } from '@celilo/capabilities';
import type { Runner } from '@celilo/capabilities';
import type { DnsmasqDhcpConfig } from '../celilo/types';
import { convergeDnsmasq } from './converge';
import {
  MANAGED_CONFIG_PATH,
  normalizeDnsServers,
  readDnsServers,
  readDomainName,
  renderDnsmasqConfig,
} from './dhcp-config';

type EmptySecrets = Record<string, string>;

function persistConfig(key: 'dns_servers' | 'domain_name', value: unknown): void {
  // escape-hatch: a capability mutation must update its provider's declared module config;
  // celilo has no capability primitive for a provider to persist its own desired state.
  const encoded = Array.isArray(value) ? JSON.stringify(value) : String(value);
  execFileSync('celilo', ['module', 'config', 'set', 'dnsmasq-dhcp', key, encoded]);
}

function readManagedConfig(config: DnsmasqDhcpConfig, run: Runner): string {
  const result = probe(
    { ipv4_address: config.server_ip },
    { kind: 'command', command: `cat ${MANAGED_CONFIG_PATH}` },
    run,
    { timeoutMs: 30_000 },
  );
  if (!result.healthy) throw new Error(`Could not read managed dnsmasq config: ${result.detail}`);
  return result.detail;
}

export function createDhcpServer(config: DnsmasqDhcpConfig, run: Runner = execRunner) {
  return {
    async setDnsServers(servers: string[]): Promise<void> {
      const dns = normalizeDnsServers(servers);
      const next = { ...config, dns_servers: dns };
      renderDnsmasqConfig(next);
      persistConfig('dns_servers', dns);
      convergeDnsmasq(next, run);
    },
    async getDnsServers(): Promise<string[]> {
      return readDnsServers(readManagedConfig(config, run));
    },
    async setDomainName(domain: string): Promise<void> {
      const next = { ...config, domain_name: domain };
      renderDnsmasqConfig(next);
      persistConfig('domain_name', domain);
      convergeDnsmasq(next, run);
    },
    async getDomainName(): Promise<string> {
      return readDomainName(readManagedConfig(config, run));
    },
  };
}

export default defineCapabilityFunction<'dhcp_server', DnsmasqDhcpConfig, EmptySecrets>({
  capability: 'dhcp_server',
  handler: ({ config }) => createDhcpServer(config),
});
