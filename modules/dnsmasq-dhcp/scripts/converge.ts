import { applyRenderedConfig, execRunner } from '@celilo/capabilities';
import type { Runner } from '@celilo/capabilities';
import type { DnsmasqDhcpConfig } from '../celilo/types';
import { MANAGED_CONFIG_PATH, renderDnsmasqConfig } from './dhcp-config';

export function convergeDnsmasq(config: DnsmasqDhcpConfig, run: Runner = execRunner): void {
  const result = applyRenderedConfig({
    target: { ipv4_address: config.server_ip },
    path: MANAGED_CONFIG_PATH,
    // dnsmasq loads every file in /etc/dnsmasq.d. Keep Celilo's rollback and
    // last-render artifacts elsewhere or dnsmasq parses duplicate directives.
    statePath: '/var/lib/celilo/config-state/dnsmasq-internal',
    content: renderDnsmasqConfig(config),
    validate: 'dnsmasq --test --conf-file={path}',
    apply: 'systemctl restart dnsmasq',
    runner: run,
    timeoutMs: 30_000,
  });
  if (!result.ok) {
    throw new Error(
      `dnsmasq converge failed on ${config.server_ip}: ${result.stderr || result.stdout}`,
    );
  }
}
