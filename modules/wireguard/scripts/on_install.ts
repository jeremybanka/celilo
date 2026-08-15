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
import type {
  DnsInternalCapability,
  DnsRegistrarCapability,
  FirewallCapability,
} from '@celilo/capabilities';
import type { WireguardConfig } from '../celilo/types';
import {
  type WireguardPeer,
  type WireguardTunnelConfig,
  bodyPath,
  buildApplyTunnelCommand,
  buildEnsureKeyCommand,
  buildEnsureToolsCommand,
  renderTunnelBody,
} from './wireguard-config';

/** Generous: the firewall may be under load and wg-quick can take a moment. */
const SSH_TIMEOUT_MS = 30_000;

/** An apt install needs longer than a command: an index refresh plus a download. */
const INSTALL_TIMEOUT_MS = 180_000;

export interface WireguardInstallDeps {
  config: WireguardConfig;
  firewall: FirewallCapability | undefined;
  logger: HookLogger;
  run?: Runner;
  /** Records `network.control-plane-vpn.subnet`; injected so the hook is testable. */
  applySystemConfig?: (args: string[]) => void;
  /**
   * OPTIONAL. Publishes a stable public name for the tunnel endpoint.
   *
   * Absent is a supported state: a fleet on a static address with no registrar
   * configured must still be able to run the admin VPN. The literal address is
   * logged in that case, along with what will happen to it.
   */
  dnsRegistrar?: DnsRegistrarCapability;
  /**
   * OPTIONAL. Publishes the endpoint name in the fleet's INTERNAL view.
   *
   * Absent means the name resolves publicly and NXDOMAINs from inside, because
   * celilo's resolver is authoritative for the fleet's domains and will not
   * forward a name in one of them. Supported, and logged, because a fleet with
   * no internal DNS still wants the public name.
   */
  dnsInternal?: DnsInternalCapability;
}

function realApplySystemConfig(args: string[]): void {
  execFileSync('celilo', ['system', 'apply-config', ...args], { stdio: 'inherit' });
}

export async function wireguardInstall(deps: WireguardInstallDeps): Promise<{ success: boolean }> {
  const {
    config,
    firewall,
    dnsRegistrar,
    dnsInternal,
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

  // 2. Ensure the software is present BEFORE anything needs it.
  //
  // `wg genkey` in the next step is the first thing that would fail, and the
  // module used to refuse in `validate_config` rather than install — telling the
  // operator to go and install wireguard by hand on a remote box, using the
  // access this deploy exists to give them.
  const toolsResult = runAppCommand(target, buildEnsureToolsCommand(), run, {
    timeoutMs: INSTALL_TIMEOUT_MS,
  });
  if (!toolsResult.ok) {
    throw new Error(
      `wireguard: could not install wireguard-tools on ${config.host_ip}: ${toolsResult.stderr || toolsResult.stdout}`,
    );
  }
  if (toolsResult.stdout.includes('CELILO_WG_INSTALLED')) {
    logger.success(`wireguard: installed wireguard-tools on ${config.host_ip}`);
  }

  // 3. Adopt or generate the server key — on the host, never in celilo.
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

  // 4. Push the rendered body (addressing + peers; no key).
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

  // 5. Splice key + body and activate. `wg syncconf` on a live interface keeps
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

  // 6. The listen port, exposed like any other service.
  const exposed = await trustedFirewall.exposeService({
    internalIp: config.host_ip,
    ports: [config.listen_port],
    protocol: 'UDP',
    description: `WireGuard admin VPN (${config.interface})`,
  });
  logger.success(`wireguard: ${exposed.externalIp}:${config.listen_port}/UDP exposed`);

  // A STABLE NAME for the endpoint, when the operator has asked for one.
  //
  // Clients are configured by hand, outside celilo, and whatever endpoint goes
  // into them is what they will keep dialling. A literal address is correct on
  // the day it is written and wrong from the next WAN change onward — and this
  // is the one service where that is unrecoverable, because reaching the box to
  // repair it is exactly what has broken. caddy has always solved this with a
  // registered name; the VPN had no reason to be the exception.
  //
  // No address is passed. `registerHost` takes an FQDN only, and the registrar
  // derives the address itself — the #626 contract, after a pinned address was
  // faithfully republished by the refresher and took five public names dark.
  //
  // THE NAME NEEDS BOTH VIEWS, and publishing only the public one is a trap
  // this module fell into on 2026-08-15. celilo's internal resolver is
  // AUTHORITATIVE for the fleet's own domains, so it does not forward a name in
  // one of them to public DNS — it answers NXDOMAIN. A name published only
  // publicly therefore resolves everywhere on earth EXCEPT from inside the
  // fleet, which is where the operator usually is. An established tunnel
  // survives that (WireGuard caches the resolved endpoint) but a fresh
  // connection from home cannot start.
  //
  // So the public answer is the WAN address, and the internal answer is the
  // firewall's own address — a client at home reaches the tunnel terminator
  // directly rather than trying to hairpin off the WAN, which on most fleets
  // does not work at all. Same shape caddy-fronted hostnames already use.
  if (config.hostname) {
    if (!dnsRegistrar) {
      logger.info(
        `wireguard: hostname ${config.hostname} is set but no dns_registrar is available — clients must use ${exposed.externalIp}:${config.listen_port}, which breaks when the fleet's public address changes`,
      );
    } else {
      await dnsRegistrar.registerHost({ fqdn: config.hostname });
      logger.success(
        `wireguard: clients should use ${config.hostname}:${config.listen_port} — the name is kept current as the fleet's public address changes`,
      );
    }

    if (!dnsInternal) {
      logger.info(
        `wireguard: no dns_internal provider — ${config.hostname} will not resolve from inside the fleet, so a client at home cannot start a new tunnel by name`,
      );
    } else {
      await dnsInternal.registerRecord({
        host: config.hostname,
        type: 'A',
        value: config.host_ip,
      });
      logger.success(
        `wireguard: ${config.hostname} resolves to ${config.host_ip} from inside the fleet — a client at home dials the tunnel directly instead of hairpinning off the WAN`,
      );
    }
  } else {
    logger.info(
      `wireguard: clients must use the literal ${exposed.externalIp}:${config.listen_port}. Set a hostname to publish a name that survives a change of public address.`,
    );
  }

  // 7. The reach itself — in the registry, so every converge re-emits it.
  await trustedFirewall.registerTrustedSource({
    subnet: config.client_subnet,
    description: `WireGuard admin VPN clients (${config.interface})`,
  });
  logger.success(
    `wireguard: ${config.client_subnet} registered as a trusted source — reach now survives a converge`,
  );

  return { success: true };
}

export default defineHook<
  WireguardConfig,
  ['firewall'],
  ['dns_registrar', 'dns_internal'],
  'on_install'
>({
  hook: 'on_install',
  requires: ['firewall'],
  // Optional, not required: the VPN must still deploy on a fleet with a static
  // address and no registrar, and on one with no internal resolver.
  optional: ['dns_registrar', 'dns_internal'],
  handler: async ({ config, capabilities, logger }) =>
    wireguardInstall({
      config,
      firewall: capabilities.firewall,
      dnsRegistrar: capabilities.dns_registrar,
      dnsInternal: capabilities.dns_internal,
      logger,
    }),
});
