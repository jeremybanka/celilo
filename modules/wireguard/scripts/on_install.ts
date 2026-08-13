/**
 * wireguard — on_install hook.
 *
 * Brings the admin tunnel under celilo's ownership. Four things happen, in an
 * order chosen so a failure never leaves a tunnel that believes it has reach it
 * does not have:
 *
 *   1. CHECK that the active firewall provider can grant zone-wide reach —
 *      before touching anything. A provider that cannot (a consumer router with
 *      no ruleset to render) fails here, loudly, naming itself and the subnet.
 *   2. APPLY the tunnel, adopting existing keys and peers in place.
 *   3. RECORD `network.control-plane-vpn.subnet`, so the firewall and the resolver
 *      consume one declaration rather than each learning of the VPN separately.
 *   4. EXPOSE the listen port and REGISTER the client subnet as a trusted
 *      source, so the reach is in the registry and every converge re-emits it.
 *
 * Step 4 is why this module exists. The VPN's rules previously belonged to no
 * module, so a converge — correctly rebuilding the ruleset from the registry —
 * removed them, and a shell script re-added them every second.
 */

import { execFileSync } from 'node:child_process';
import {
  type HookLogger,
  type Runner,
  applyRenderedConfig,
  defineHook,
  execRunner,
  requireTrustedSources,
  runAppCommand,
} from '@celilo/capabilities';
import type { FirewallCapability } from '@celilo/capabilities';
import type { WireguardConfig } from '../celilo/types';
import {
  type WireguardPeer,
  type WireguardTunnelConfig,
  bodyPath,
  buildApplyTunnelCommand,
  buildEnsureKeyCommand,
  renderTunnelBody,
} from './wireguard-config';

/** Generous: the firewall may be under load and wg-quick can take a moment. */
const SSH_TIMEOUT_MS = 30_000;

export interface WireguardInstallDeps {
  config: WireguardConfig;
  firewall: FirewallCapability | undefined;
  logger: HookLogger;
  run?: Runner;
  /** Records `network.control-plane-vpn.subnet`; injected so the hook is testable. */
  applySystemConfig?: (args: string[]) => void;
}

function realApplySystemConfig(args: string[]): void {
  execFileSync('celilo', ['system', 'apply-config', ...args], { stdio: 'inherit' });
}

export async function wireguardInstall(deps: WireguardInstallDeps): Promise<{ success: boolean }> {
  const {
    config,
    firewall,
    logger,
    run = execRunner,
    applySystemConfig = realApplySystemConfig,
  } = deps;

  if (!firewall) {
    throw new Error(
      'firewall capability not available — the VPN needs a firewall that can grant its ' +
        'clients reach into the managed zones. Deploy a firewall module first (e.g. iptables).',
    );
  }

  // Detect support BEFORE doing anything else. A module that cannot get the
  // reach it needs must say so rather than deploying "successfully" into a
  // tunnel that can see nothing.
  const trustedFirewall = requireTrustedSources(firewall, {
    subnet: config.client_subnet,
    consumer: 'wireguard',
  });

  const target = { ipv4_address: config.host_ip };
  const peers = (config.peers ?? []) as WireguardPeer[];
  const tunnel: WireguardTunnelConfig = {
    interface: config.interface,
    listen_port: config.listen_port,
    client_subnet: config.client_subnet,
    server_address: config.server_address,
    post_up: (config.post_up ?? []) as string[],
    post_down: (config.post_down ?? []) as string[],
    peers,
  };

  // 1. DECLARE THE NETWORK BEFORE THE INTERFACE EXISTS.
  //
  // The ordering is load-bearing, not tidiness. The firewall classifies every
  // interface on its host, and an interface no declaration accounts for is
  // ALIEN — on a firewall celilo has already brought to a known-good state,
  // an alien interface is disabled: DROP rules and link down (design D5/D12).
  //
  // Create `wg0` first and there is a window in which it exists, is
  // undeclared, and is therefore indistinguishable from an intruder's. A
  // converge firing in that window — from a timer, the registry-poll CD, or
  // any unrelated module deploy — shuts down the admin VPN. Declaring first
  // closes the window entirely: by the time the interface exists, the network
  // it serves is already accounted for and it classifies as its zone.
  //
  // The declaration is of the NETWORK, never the device. A module may create
  // an interface; only the firewall decides what it is for. Letting a module
  // name an interface directly would let any module hand celilo an allow-list
  // entry for any interface on the box (design D3).
  applySystemConfig([`network.control-plane-vpn.subnet=${config.client_subnet}`]);
  logger.info(`wireguard: network.control-plane-vpn.subnet = ${config.client_subnet}`);

  // 2. Adopt or generate the server key — on the host, never in celilo.
  // escape-hatch: key material must not transit celilo's config or logs, so it
  // is created and read entirely on the box; no capability models this.
  const keyResult = runAppCommand(target, buildEnsureKeyCommand(config.interface), run, {
    timeoutMs: SSH_TIMEOUT_MS,
  });
  if (!keyResult.ok) {
    throw new Error(
      `wireguard: could not establish the server key for ${config.interface} on ${config.host_ip}: ${keyResult.stderr || keyResult.stdout}`,
    );
  }
  if (keyResult.stdout.includes('CELILO_KEY_ADOPTED')) {
    logger.info(`wireguard: adopted the existing key for ${config.interface} (not regenerated)`);
  }

  // 3. Push the rendered body (addressing + peers; no key).
  const bodyResult = applyRenderedConfig({
    target,
    path: bodyPath(config.interface),
    content: renderTunnelBody(tunnel),
    validate: 'test -s {path}',
    apply: 'true',
    runner: run,
    timeoutMs: SSH_TIMEOUT_MS,
  });
  if (!bodyResult.ok) {
    throw new Error(
      `wireguard: could not write the tunnel config body: ${bodyResult.stderr || bodyResult.stdout}`,
    );
  }

  // 4. Splice key + body and activate. `wg syncconf` on a live interface keeps
  // established sessions — including the one this deploy may be running over.
  // escape-hatch: activating a wireguard interface is neither a service action
  // nor a desired-state converge celilo models; wg-quick/wg own it.
  const applyResult = runAppCommand(
    target,
    buildApplyTunnelCommand(config.interface, peers.length > 0),
    run,
    { timeoutMs: SSH_TIMEOUT_MS },
  );
  if (!applyResult.ok) {
    throw new Error(
      `wireguard: could not apply ${config.interface}: ${applyResult.stderr || applyResult.stdout}`,
    );
  }
  logger.success(
    applyResult.stdout.includes('CELILO_WG_SYNCED')
      ? `wireguard: ${config.interface} synced in place (sessions preserved)`
      : `wireguard: ${config.interface} brought up`,
  );

  // 5. The listen port, exposed like any other service.
  const exposed = await trustedFirewall.exposeService({
    internalIp: config.host_ip,
    ports: [config.listen_port],
    protocol: 'UDP',
    description: `WireGuard admin VPN (${config.interface})`,
  });
  logger.success(`wireguard: ${exposed.externalIp}:${config.listen_port}/UDP exposed`);

  // 6. The reach itself — in the registry, so every converge re-emits it.
  await trustedFirewall.registerTrustedSource({
    subnet: config.client_subnet,
    description: `WireGuard admin VPN clients (${config.interface})`,
  });
  logger.success(
    `wireguard: ${config.client_subnet} registered as a trusted source — reach now survives a converge`,
  );

  return { success: true };
}

export default defineHook<WireguardConfig, ['firewall'], [], 'on_install'>({
  hook: 'on_install',
  requires: ['firewall'],
  handler: async ({ config, capabilities, logger }) =>
    wireguardInstall({ config, firewall: capabilities.firewall, logger }),
});
