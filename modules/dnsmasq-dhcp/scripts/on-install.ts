import { defineHook, execRunner, runAppCommand, serviceCtl } from '@celilo/capabilities';
import type { HookLogger, Runner } from '@celilo/capabilities';
import type { DnsmasqDhcpConfig } from '../celilo/types';
import { convergeDnsmasq } from './converge';

export async function installDnsmasq(
  config: DnsmasqDhcpConfig,
  logger: HookLogger,
  run: Runner,
): Promise<{ success: boolean }> {
  const target = { ipv4_address: config.server_ip };
  // escape-hatch: apt is the host package manager; celilo has no modeled package-install primitive.
  const install = runAppCommand(
    target,
    'command -v dnsmasq >/dev/null 2>&1 || (DEBIAN_FRONTEND=noninteractive apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y dnsmasq)',
    run,
    { timeoutMs: 180_000 },
  );
  if (!install.ok)
    throw new Error(`Could not install dnsmasq: ${install.stderr || install.stdout}`);

  const enable = serviceCtl(target, 'dnsmasq', 'enable', run, { timeoutMs: 30_000 });
  if (!enable.ok) throw new Error(`Could not enable dnsmasq: ${enable.stderr || enable.stdout}`);
  convergeDnsmasq(config, run);
  logger.success(`dnsmasq is serving DHCP on ${config.interface}`);
  return { success: true };
}

export default defineHook<DnsmasqDhcpConfig, [], [], 'on_install'>({
  hook: 'on_install',
  requires: [],
  handler: async ({ config, logger }) => installDnsmasq(config, logger, execRunner),
});
