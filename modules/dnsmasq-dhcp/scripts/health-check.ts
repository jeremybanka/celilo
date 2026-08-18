import { defineHook, execRunner, probe } from '@celilo/capabilities';
import type { HealthCheckItem, HealthCheckOutput, HookLogger, Runner } from '@celilo/capabilities';
import type { DnsmasqDhcpConfig } from '../celilo/types';
import { MANAGED_CONFIG_PATH } from './dhcp-config';

export async function healthCheck(
  config: DnsmasqDhcpConfig,
  logger: HookLogger,
  run: Runner,
): Promise<HealthCheckOutput> {
  const target = { ipv4_address: config.server_ip };
  const opts = { timeoutMs: 30_000 };
  const checks: HealthCheckItem[] = [];
  const service = probe(target, { kind: 'systemd', unit: 'dnsmasq' }, run, opts);
  checks.push({
    name: 'dnsmasq_service',
    status: service.healthy ? 'pass' : 'fail',
    message: service.detail,
  });
  const syntax = probe(
    target,
    { kind: 'command', command: `dnsmasq --test --conf-file=${MANAGED_CONFIG_PATH}` },
    run,
    opts,
  );
  checks.push({
    name: 'managed_config',
    status: syntax.healthy ? 'pass' : 'fail',
    message: syntax.detail,
  });
  const listener = probe(
    target,
    { kind: 'command', command: `ss -ulnp | grep -E '(^|[[:space:]])[^[:space:]]*:67[[:space:]]'` },
    run,
    opts,
  );
  checks.push({
    name: 'dhcp_listener',
    status: listener.healthy ? 'pass' : 'fail',
    message: listener.healthy ? 'UDP/67 is listening' : listener.detail,
  });
  const status = checks.some((check) => check.status === 'fail') ? 'unhealthy' : 'healthy';
  logger[status === 'healthy' ? 'success' : 'error'](`dnsmasq DHCP is ${status}`);
  return { status, checks };
}

export default defineHook<DnsmasqDhcpConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, logger }) => healthCheck(config, logger, execRunner),
});
