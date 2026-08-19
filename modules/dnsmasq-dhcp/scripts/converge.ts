import { applyRenderedConfig, execRunner } from '@celilo/capabilities';
import type { Runner } from '@celilo/capabilities';
import type { DnsmasqDhcpConfig } from '../celilo/types';
import { MANAGED_CONFIG_PATH, RENDERED_CONFIG_PATH, renderDnsmasqConfig } from './dhcp-config';

export function convergeDnsmasq(config: DnsmasqDhcpConfig, run: Runner = execRunner): void {
  const result = applyRenderedConfig({
    target: { ipv4_address: config.server_ip },
    // Modules execute the published capabilities package, whose current
    // applyRenderedConfig API stores its transactional artifacts beside path.
    // Render in Celilo's state directory and expose the result through a
    // symlink so dnsmasq never parses .celilo-bak or .celilo-prev as config.
    path: RENDERED_CONFIG_PATH,
    content: renderDnsmasqConfig(config),
    validate: 'dnsmasq --test --conf-file={path}',
    apply: [
      `rm -f ${MANAGED_CONFIG_PATH}.celilo-bak ${MANAGED_CONFIG_PATH}.celilo-prev`,
      `ln -sfn ${RENDERED_CONFIG_PATH} ${MANAGED_CONFIG_PATH}`,
      'systemctl restart dnsmasq',
    ].join(' && '),
    runner: run,
    timeoutMs: 30_000,
  });
  if (!result.ok) {
    throw new Error(
      `dnsmasq converge failed on ${config.server_ip}: ${result.stderr || result.stdout}`,
    );
  }
}
