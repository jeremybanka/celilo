/**
 * wireguard — health_check hook.
 *
 * Checks the three things that must all hold for the admin VPN to be useful,
 * and that historically failed independently:
 *
 *   1. the interface is up;
 *   2. the peers config declares are actually loaded;
 *   2a. and NOTHING ELSE is loaded — no peer celilo cannot account for;
 *   3. the firewall's RENDERED ruleset still grants the client subnet reach;
 *   4. the VPN's network is still DECLARED, so the interface stays accounted for.
 *
 * (3) is the one that used to be missing. Reach was maintained out of band, so
 * the tunnel could be perfectly healthy while every converge silently removed
 * the rules that made it reach anything. A green interface proved nothing.
 *
 * (4) guards the newer hazard. The firewall classifies every interface on its
 * host, and one that no declaration accounts for is ALIEN — on a firewall with
 * a recorded baseline, a NEW alien interface is disabled outright (design
 * D5/D12). `network.control-plane-vpn.subnet` is the single declaration that
 * keeps `wg0` attributable. If it goes missing the tunnel still looks healthy
 * by (1)-(3) right up until something re-baselines the box, so the declaration
 * is worth checking on its own.
 *
 * The module does not write that declaration and cannot restore it — celilo
 * owns the network namespace
 * (openspec/changes/networks-are-declared-not-written/specs/network-declaration/spec.md), and
 * `client_subnet` is a READ of it. What (4) catches now is divergence: the
 * network was changed (or removed) after this module last resolved its config,
 * so the subnet the tunnel actually serves is no longer the one on record.
 */

import { execFileSync } from 'node:child_process';
import { defineHook, execRunner, runAppCommand } from '@celilo/capabilities';
import type { HealthCheckItem, HealthCheckOutput, HookLogger, Runner } from '@celilo/capabilities';
import type { WireguardConfig } from '../celilo/types';
import { parseDeclaredPeers, parsePeerPublicKeys } from './wireguard-config';

const SSH_TIMEOUT_MS = 30_000;

export interface WireguardHealthDeps {
  config: WireguardConfig;
  logger: HookLogger;
  run?: Runner;
  /** Reads a system-config key. Injected so the hook is testable. */
  readSystemConfig?: (key: string) => string | null;
}

/** The one declaration that keeps the VPN interface attributable (design D3). */
const VPN_SUBNET_KEY = 'network.control-plane-vpn.subnet';

/**
 * The VALUE out of `celilo system config get <key>`, which prints the whole
 * assignment — `network.control-plane-vpn.subnet = 10.255.255.0/24` — not the
 * value alone.
 *
 * Pure and exported so the parse can be tested against real CLI output. It was
 * previously inline, took `out.trim()` as the value, and so compared an entire
 * assignment line against a bare subnet: the check could only ever fail. Every
 * unit test injected a stub that returned the bare value, so the suite was
 * green over a health check that had never once passed against the real CLI.
 */
export function parseSystemConfigValue(key: string, output: string): string | null {
  const trimmed = output.trim();
  if (trimmed.length === 0) return null;
  const assignment = new RegExp(`^${key.replace(/[.]/g, '\\.')}\\s*=\\s*(.+)$`, 'm').exec(trimmed);
  const value = (assignment?.[1] ?? trimmed).trim();
  return value.length > 0 ? value : null;
}

function realReadSystemConfig(key: string): string | null {
  try {
    const out = execFileSync('celilo', ['system', 'config', 'get', key], { encoding: 'utf-8' });
    return parseSystemConfigValue(key, out);
  } catch {
    // An unset key exits non-zero. That is the case this check exists to catch,
    // so it is a null result rather than a thrown error.
    return null;
  }
}

export async function wireguardHealthCheck(deps: WireguardHealthDeps): Promise<HealthCheckOutput> {
  const { config, logger, run = execRunner, readSystemConfig = realReadSystemConfig } = deps;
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

  // Both sources celilo accounts for: the operator's list and celilo's own
  // record. `registered_peers` is where an adopted or self-service peer lives.
  const accountedFor = [
    ...(parseDeclaredPeers(config.peers) ?? []),
    ...(parseDeclaredPeers(config.registered_peers) ?? []),
  ];
  const declared = accountedFor.filter((p) => p.enabled !== false);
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

  // The OTHER direction, and the one nothing used to watch. A peer loaded on the
  // interface that celilo does not account for was added outside celilo — and
  // this tunnel's clients are a trusted source reaching every managed zone, so
  // an unaccounted-for peer is an unaccounted-for route into the control plane.
  // The module used to carry such a peer across every deploy in silence
  // (celilo#765); a deploy now removes it, and this reports it in between.
  //
  // Only meaningful once celilo has CLAIMED the tunnel, which `registered_peers`
  // existing is the marker for. Before that every running peer would read as
  // drift, on exactly the tunnel this is meant to help an operator take over.
  const adopted = config.registered_peers !== undefined;
  const unknown = [...live].filter((key) => !accountedFor.some((p) => p.public_key === key));
  checks.push({
    name: 'unknown_peers',
    status: !adopted || unknown.length === 0 ? 'pass' : 'fail',
    message: !adopted
      ? `${config.interface} has not been adopted yet — deploy wireguard to import its ${live.size} running peer(s)`
      : unknown.length === 0
        ? `no peers on ${config.interface} beyond the ${accountedFor.length} celilo accounts for`
        : `${config.interface} carries ${unknown.length} peer(s) celilo does not account for (${unknown.join(', ')}). They were added outside celilo and reach every managed zone. Add them to \`celilo module config set wireguard peers\` if they belong; redeploying removes them.`,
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

  // The declaration that keeps `wg0` from classifying alien. celilo owns it;
  // this checks that what the tunnel serves still matches what celilo holds.
  const declaredSubnet = readSystemConfig(VPN_SUBNET_KEY);
  const declarationHolds = declaredSubnet === config.client_subnet;
  checks.push({
    name: 'network_declared',
    status: declarationHolds ? 'pass' : 'fail',
    message: declarationHolds
      ? `${VPN_SUBNET_KEY} = ${config.client_subnet} — ${config.interface} is accounted for`
      : declaredSubnet === null
        ? `${VPN_SUBNET_KEY} is NOT set, so ${config.interface} is unaccounted for and would classify as alien. Set it with \`celilo system config set ${VPN_SUBNET_KEY} <cidr>\`, then redeploy wireguard.`
        : `${VPN_SUBNET_KEY} is ${declaredSubnet} but this module serves ${config.client_subnet} — ${config.interface} is not covered by the declaration and would classify as alien. Redeploy wireguard so it picks up the current range.`,
  });

  const failed = checks.filter((c) => c.status === 'fail').length;
  return { status: failed === 0 ? 'healthy' : 'unhealthy', checks };
}

export default defineHook<WireguardConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, logger }) => wireguardHealthCheck({ config, logger }),
});
