/**
 * wireguard — health_check hook.
 *
 * Checks the three things that must all hold for the admin VPN to be useful,
 * and that historically failed independently:
 *
 *   1. the interface is up;
 *   2. the peers config declares are actually loaded;
 *   3. the firewall's RENDERED ruleset still grants the client subnet reach.
 *
 * (3) is the one worth having. Reach used to be maintained out of band, so the
 * tunnel could be perfectly healthy while every converge silently removed the
 * rules that made it reach anything. A green interface proved nothing.
 */

import { defineHook, execRunner, runAppCommand } from '@celilo/capabilities';
import type {
  HealthCheckItem,
  HealthCheckOutput,
  HookLogger,
  Runner,
} from '@celilo/capabilities';
import type { WireguardConfig } from '../celilo/types';
import { type WireguardPeer, parsePeerPublicKeys } from './wireguard-config';

const SSH_TIMEOUT_MS = 30_000;

export interface WireguardHealthDeps {
  config: WireguardConfig;
  logger: HookLogger;
  run?: Runner;
}

export async function wireguardHealthCheck(
  deps: WireguardHealthDeps,
): Promise<HealthCheckOutput> {
  const { config, logger, run = execRunner } = deps;
  const target = { ipv4_address: config.host_ip };
  const opts = { timeoutMs: SSH_TIMEOUT_MS };
  const checks: HealthCheckItem[] = [];

  logger.info(`Checking ${config.interface} on ${config.host_ip}...`);
  // escape-hatch: `wg show` is the only way to read a live tunnel's state; no
  // capability models a wireguard interface.
  const show = runAppCommand(target, `wg show ${config.interface}`, run, opts);
  checks.push({
    name: 'interface_up',
    status: show.ok ? 'pass' : 'fail',
    message: show.ok
      ? `${config.interface} is up`
      : `${config.interface} is not up: ${show.stderr || show.stdout}`,
  });

  if (!show.ok) {
    return { status: 'unhealthy', checks };
  }

  const declared = ((config.peers ?? []) as WireguardPeer[]).filter((p) => p.enabled !== false);
  const live = new Set(parsePeerPublicKeys(show.stdout.replace(/^\s*peer:\s*/gm, 'PublicKey = ')));
  const missing = declared.filter((p) => !live.has(p.public_key));
  checks.push({
    name: 'peers_configured',
    status: missing.length === 0 ? 'pass' : 'fail',
    message:
      missing.length === 0
        ? `${declared.length} declared peer(s) present`
        : `peers declared but not loaded: ${missing.map((p) => p.name).join(', ')}`,
  });

  // escape-hatch: reads the running filter table; the rendered ruleset is the
  // only evidence that reach survives a converge, and no capability exposes it.
  const reach = runAppCommand(
    target,
    `iptables-save -t filter | grep -F -- '-s ${config.client_subnet} -d '`,
    run,
    opts,
  );
  checks.push({
    name: 'zone_reach_granted',
    status: reach.ok ? 'pass' : 'fail',
    message: reach.ok
      ? `${config.client_subnet} reaches the managed zones`
      : `${config.client_subnet} has NO reach into the managed zones — the firewall is not rendering it. Re-run \`celilo module run-hook wireguard on_install\` to re-register the trusted source.`,
  });

  const failed = checks.filter((c) => c.status === 'fail').length;
  return { status: failed === 0 ? 'healthy' : 'unhealthy', checks };
}

export default defineHook<WireguardConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, logger }) => wireguardHealthCheck({ config, logger }),
});
