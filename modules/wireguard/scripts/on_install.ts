/**
 * wireguard — on_install hook.
 *
 * Brings the admin tunnel under celilo's ownership. Three things happen, in an
 * order chosen so a failure never leaves a tunnel that believes it has reach it
 * does not have:
 *
 *   1. CHECK that the active firewall provider can grant zone-wide reach —
 *      before touching anything. A provider that cannot (a consumer router with
 *      no ruleset to render) fails here, loudly, naming itself and the subnet.
 *   2. APPLY the tunnel, adopting the existing key in place and IMPORTING the
 *      running peers on the first deploy. After that import the render is
 *      closed-world: celilo's record is the peer set, and an unaccounted-for
 *      `[Peer]` on the box is reported and removed rather than carried forward
 *      (celilo#765).
 *   3. EXPOSE the listen port and REGISTER the client subnet as a trusted
 *      source, so the reach is in the registry and every converge re-emits it.
 *
 * Step 3 is why this module exists. The VPN's rules previously belonged to no
 * module, so a converge — correctly rebuilding the ruleset from the registry —
 * removed them, and a shell script re-added them every second.
 *
 * The network this tunnel serves is NOT declared here. celilo owns the network
 * namespace: the manifest REQUIRES `control-plane-vpn` and the deploy will not
 * reach this hook until that network is defined
 * (openspec/changes/networks-are-declared-not-written/specs/network-declaration/spec.md).
 * So the interface created below
 * is already attributable when it appears, with no ordering to get right — the
 * declaration predates the hook rather than racing inside it (celilo#759).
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
  buildReadPeersCommand,
  parseDeclaredPeers,
  parsePeerBlocks,
  planPeers,
  renderTunnelBody,
} from './wireguard-config';

/**
 * Persist celilo's own peer record, in `registered_peers` — kept separate from
 * the operator's `peers` so a machine can never rewrite what an operator typed.
 *
 * escape-hatch: reaches celilo itself, and no capability models "persist my own
 * module config". Same route `iptables` takes for `interface_baseline`
 * (`modules/iptables/scripts/firewall-functions.ts`).
 *
 * It THROWS, and that is deliberate. Persisting the import is not bookkeeping
 * about work already done — it IS what ends adoption. A warn-and-continue here
 * would leave the box as the source of truth indefinitely while every deploy
 * reported success, which is the exact shape of the defect this replaces. The
 * same mistake made `interface_baseline` inert for a whole implementation.
 */
function realPersistRegisteredPeers(peers: WireguardPeer[]): void {
  // The key is a literal, not a constant, on purpose: the gate that checks a
  // module only writes keys its manifest declares
  // (`test-integration/module/module-writes-declared-config-keys.test.ts`) reads
  // this argv shape out of the source, and cannot follow an indirection.
  execFileSync('celilo', [
    'module',
    'config',
    'set',
    'wireguard',
    'registered_peers',
    JSON.stringify(peers),
  ]);
}

/** Generous: the firewall may be under load and wg-quick can take a moment. */
const SSH_TIMEOUT_MS = 30_000;

/** An apt install needs longer than a command: an index refresh plus a download. */
const INSTALL_TIMEOUT_MS = 180_000;

export interface WireguardInstallDeps {
  config: WireguardConfig;
  firewall: FirewallCapability | undefined;
  logger: HookLogger;
  run?: Runner;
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
  /** Writes celilo's peer record. Injected so the import is testable. */
  persistRegisteredPeers?: (peers: WireguardPeer[]) => void;
}

export async function wireguardInstall(deps: WireguardInstallDeps): Promise<{ success: boolean }> {
  const {
    config,
    firewall,
    dnsRegistrar,
    dnsInternal,
    logger,
    run = execRunner,
    persistRegisteredPeers = realPersistRegisteredPeers,
  } = deps;

  // `client_subnet` is DERIVED from `network.control-plane-vpn.subnet`, and the
  // deploy ensures that network is defined before any hook runs. Absent here
  // means the derivation did not happen, not that the operator forgot — say so,
  // rather than proceeding to build a tunnel around `undefined`.
  if (!config.client_subnet) {
    throw new Error(
      'wireguard: client_subnet is unset. It is read from the control-plane-vpn network ' +
        '(network.control-plane-vpn.subnet), which the deploy should have ensured before this ' +
        'hook ran. Check `celilo system config get network.control-plane-vpn.subnet`.',
    );
  }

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
    subnets: [config.client_subnet],
    consumer: 'wireguard',
  });

  const target = { ipv4_address: config.host_ip };

  // 1. Ensure the software is present BEFORE anything needs it.
  //
  // `wg genkey` in the next step is the first thing that would fail, and the
  // module used to refuse in `validate_config` rather than install — telling the
  // operator to go and install wireguard by hand on a remote box, using the
  // access this deploy exists to give them.
  // escape-hatch: this module ships NO Ansible role (modules/wireguard has only
  // celilo/, e2e/, scripts/ — no ansible/), so there is no converge path to put a
  // package install on. wireguard targets a host the operator already owns, and
  // installing wireguard-tools is a precondition for `wg genkey` below.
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

  // 3. Decide the peer set, and END adoption if this is the first deploy.
  //
  // The box is read ONCE, and only two things are done with it: imported on the
  // adoption deploy, and compared for drift on every deploy after. It is never
  // spliced into the rendered config — that is what made the last peer
  // unrevokable and a hand-added peer permanent (celilo#765).
  //
  // A FAILED READ IS NOT AN EMPTY BOX. `buildReadPeersCommand` already turns a
  // missing conf into empty output, so a non-ok result means the host did not
  // answer. Treating that as "no peers on the box" would, on the adoption
  // deploy, render an empty peer set over a live tunnel and disconnect every
  // client — so it throws instead.
  // escape-hatch: the command's STDOUT is the payload — `parsePeerBlocks` reads
  // the live interface config out of it. `probe`'s command kind reports health,
  // not data (its `detail` is human-readable text and is trimmed), and wireguard
  // has no API to ask. `fetchFile` would land it in a local temp file only to be
  // read straight back.
  const onBoxResult = runAppCommand(target, buildReadPeersCommand(config.interface), run, {
    timeoutMs: SSH_TIMEOUT_MS,
  });
  if (!onBoxResult.ok) {
    throw new Error(
      `wireguard: could not read the running config for ${config.interface} on ${config.host_ip}, so celilo cannot tell an un-adopted tunnel from an empty one and will not render either: ${onBoxResult.stderr || onBoxResult.stdout}`,
    );
  }

  const plan = planPeers({
    declared: parseDeclaredPeers(config.peers),
    registered: parseDeclaredPeers(config.registered_peers),
    onBox: parsePeerBlocks(onBoxResult.stdout),
  });

  if (plan.status === 'ambiguous-empty-declaration') {
    throw new Error(
      `wireguard: \`peers\` is empty and celilo has never held a peer record for ${config.interface}, but the tunnel is running ${plan.onBox.length} peer(s). celilo will not guess which you meant. Under the previous version of this module an empty list meant "adopt what is running", and celilo's own default-seeding wrote that empty list for you — so this may be a stored default rather than a decision, and acting on it would disconnect every client on the tunnel you reach this box through. Adopt the running peers with \`celilo module config unset wireguard peers\`, or confirm you want none with \`celilo module config set wireguard registered_peers '[]'\`. Either way this is asked once: the next deploy records celilo's ownership and the question cannot arise again.`,
    );
  }

  if (plan.claim !== null) {
    // Written even when empty — the key EXISTING is what claims the tunnel, and
    // is the only thing that distinguishes "celilo has never owned this" from
    // "celilo owns it and it has no peers".
    //
    // BEFORE the render, not after: this throws, so a failed write stops the
    // deploy while the tunnel is still untouched. Writing afterwards would mean
    // an interface rendered closed-world that celilo has no record of owning.
    persistRegisteredPeers(plan.claim);
    logger.success(
      plan.claim.length > 0
        ? `wireguard: adopted ${plan.claim.length} running peer(s) into celilo (${plan.claim
            .map((p) => p.name)
            .join(', ')}) — celilo is now authoritative for ${config.interface}'s peers`
        : `wireguard: celilo is now authoritative for ${config.interface}'s peers`,
    );
  }

  // Says what celilo KNOWS — that the peer is on the interface and in neither
  // source — and not how it got there. The common case is an operator who just
  // revoked it, and telling them it "was added outside celilo" sends them
  // hunting for an intruder they are actually looking at in the mirror. A peer
  // someone really did add by hand reads the same way here, and is caught by
  // `health_check`'s `unknown_peers` between deploys.
  for (const peer of plan.drift) {
    logger.warn(
      `wireguard: ${config.interface} is running a peer celilo does not account for (${peer.public_key}, AllowedIPs ${peer.allowed_ips}) — this deploy REMOVES it. That is expected if you just revoked it; if it belongs, add it with \`celilo module config set wireguard peers\` before deploying again.`,
    );
  }

  const tunnel: WireguardTunnelConfig = {
    interface: config.interface,
    listen_port: config.listen_port,
    client_subnet: config.client_subnet,
    server_address: config.server_address,
    post_up: (config.post_up ?? []) as string[],
    post_down: (config.post_down ?? []) as string[],
    peers: plan.render,
  };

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
  const applyResult = runAppCommand(target, buildApplyTunnelCommand(config.interface), run, {
    timeoutMs: SSH_TIMEOUT_MS,
  });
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
  // The COMPLETE set this module claims, not an addition (D5b): changing
  // `client_subnet` used to leave the previous one reaching every zone forever,
  // because nothing ever declared it withdrawn.
  await trustedFirewall.registerTrustedSource({
    subnets: [config.client_subnet],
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
