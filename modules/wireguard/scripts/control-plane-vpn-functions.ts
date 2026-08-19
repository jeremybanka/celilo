/**
 * wireguard — the `control_plane_vpn` capability.
 *
 * Lets another module enrol clients onto the admin tunnel without editing YAML.
 * Registrations land in wireguard's OWN module config under `registered_peers`,
 * kept separate from the operator's `peers` (design D2) — which is what makes
 * "a machine cannot rewrite what an operator typed" structural rather than
 * careful: `revokeClient` only ever rewrites `registered_peers`, so a consumer
 * bug has no path to an operator's peer.
 *
 * The private key never appears here, in either direction. The client generates
 * its own keypair and sends only the public half; the server's key is generated
 * and read on the host and never transits celilo.
 *
 * WHY THERE IS NO FRESH READ. The registered set is seeded ONCE from the config
 * the capability-loader passes in, then maintained in memory for the life of the
 * capability object. That object is rebuilt on every hook run, so the seed is
 * always current as of the run — and within a run this accumulator is what makes
 * N registrations in a single reconcile land as N entries rather than each
 * overwriting the last from a stale snapshot. The alternative, re-reading
 * through `celilo module config get`, would mean parsing pretty-printed JSON out
 * of clack-formatted CLI output, where a parse miss reads as "no clients are
 * registered" — the failure this whole area exists to avoid.
 *
 * The accepted limit: an operator hand-editing `registered_peers` DURING a
 * reconcile would have that edit overwritten. The operator-facing path for
 * removing a peer is `peers`, which this never touches.
 */

import { execFileSync } from 'node:child_process';
import {
  applyRenderedConfig,
  defineCapabilityFunction,
  execRunner,
  isInSubnet,
  runAppCommand,
} from '@celilo/capabilities';
import type {
  ControlPlaneVpnEndpoint,
  DeployedSystem,
  HookLogger,
  RegisterClientRequest,
  RegisterClientResult,
  RegisteredClient,
  RevokeClientRequest,
  RevokeClientResult,
  Runner,
} from '@celilo/capabilities';
import type { WireguardConfig } from '../celilo/types';
import {
  type WireguardPeer,
  bodyPath,
  buildApplyTunnelCommand,
  parseDeclaredPeers,
  planPeers,
  renderTunnelBody,
} from './wireguard-config';

const SSH_TIMEOUT_MS = 30_000;

/** `wg pubkey` output: 44 base64 characters ending in `=`. */
const WG_PUBLIC_KEY = /^[A-Za-z0-9+/]{43}=$/;

export interface ControlPlaneVpnDeps {
  config: WireguardConfig;
  logger: HookLogger;
  run?: Runner;
  /**
   * Persists the whole registered set. Injected so the capability is testable
   * without a celilo on the path — the default reaches the real CLI.
   */
  writeRegisteredPeers?: (peers: WireguardPeer[]) => void;
  /** Supplies the current time, so a registration timestamp is testable. */
  now?: () => Date;
}

/**
 * escape-hatch: reaches celilo itself, and no capability models "persist my own
 * module config". Same route `iptables` takes for `interface_baseline` and
 * `wireguard`'s own `on_install` takes for its ownership claim.
 *
 * The key is a literal, not a constant: the gate that checks a module only
 * writes keys its manifest declares
 * (`test-integration/module/module-writes-declared-config-keys.test.ts`) reads
 * this argv shape out of the source and cannot follow an indirection.
 */
function realWriteRegisteredPeers(peers: WireguardPeer[]): void {
  execFileSync('celilo', [
    'module',
    'config',
    'set',
    'wireguard',
    'registered_peers',
    JSON.stringify(peers),
  ]);
}

/** A single host address, with any mask stripped. Throws on anything wider. */
function toHostAddress(address: string, pool: string): string {
  const [ip, mask] = address.split('/');
  if (mask !== undefined && mask !== '32') {
    throw new Error(
      `control_plane_vpn: address ${address} carries a /${mask} mask. A client's address becomes its AllowedIPs, and a mask wider than /32 would route other clients' traffic to this one. Register a single host address.`,
    );
  }
  if (!isInSubnet(ip, pool)) {
    throw new Error(
      `control_plane_vpn: address ${ip} is outside the client pool ${pool}. The pool is the range this capability may allocate from; addresses outside it belong to the operator's declared peers.`,
    );
  }
  return ip;
}

/** The pool, or a refusal that says how to set one. */
function requirePool(config: WireguardConfig): string {
  const pool = config.client_pool;
  if (typeof pool !== 'string' || pool.length === 0) {
    throw new Error(
      "control_plane_vpn: wireguard has no `client_pool`, so there is no range a consumer may allocate client addresses from. Set one with `celilo module config set wireguard client_pool <cidr>` — it must be a strict subset of the tunnel's client subnet, reserved away from the addresses you declare by hand in `peers`.",
    );
  }
  return pool;
}

export function createControlPlaneVpn(deps: ControlPlaneVpnDeps) {
  const {
    config,
    logger,
    run = execRunner,
    writeRegisteredPeers = realWriteRegisteredPeers,
    now = () => new Date(),
  } = deps;

  // Seeded once; see the file header for why there is no re-read.
  const registered: WireguardPeer[] = [...(parseDeclaredPeers(config.registered_peers) ?? [])];

  const persist = (): void => writeRegisteredPeers(registered);

  /**
   * Put the current peer set ONTO THE TUNNEL.
   *
   * Registration used to be a write to celilo's own config and nothing else, on
   * the reasoning that the next deploy would render it out. Nothing runs that
   * deploy: enrolment is driven by a timer, deploys are driven by an operator,
   * and the two never met. So a device enrolled through the self-service UI sat
   * in `registered_peers` reported as `active` while the interface had never
   * heard of its key, and a REVOKED device kept its access indefinitely —
   * against a design (D12) whose whole point is a one-minute revocation window.
   * celilo#928.
   *
   * The render goes through `planPeers` + `renderTunnelBody` + the same
   * `buildApplyTunnelCommand` a deploy uses, deliberately: two apply paths that
   * compose the peer set differently is how the box and the record start
   * disagreeing. In particular the operator's `peers` are rendered here too —
   * emitting only `registered_peers` would strip an operator's own peer off the
   * interface, which on THIS module means cutting the reach used to repair it.
   *
   * `wg syncconf` underneath, so established sessions survive: adding a device
   * must not drop everyone else's tunnel.
   */
  const applyToTunnel = (): void => {
    const plan = planPeers({
      declared: parseDeclaredPeers(config.peers),
      // Never the claiming path: `registered` is always a concrete array here,
      // and adopting whatever the box happens to be running is a deploy-time
      // import, not something an enrolment should decide.
      registered,
      onBox: [],
    });
    if (plan.status !== 'plan') {
      throw new Error(
        `control_plane_vpn: cannot render ${config.interface}'s peers (${plan.status}).`,
      );
    }

    // Same guard `on_install` applies, for the same reason: `client_subnet` is
    // DERIVED from the control-plane-vpn network declaration, so an unset value
    // means the declaration is gone — and rendering a tunnel body without an
    // address would produce a config wg-quick rejects, on a live interface.
    if (!config.client_subnet) {
      throw new Error(
        'control_plane_vpn: client_subnet is unset, so the tunnel body cannot be rendered. It is read from the control-plane-vpn network declaration — check `celilo system config get network.control-plane-vpn.subnet`.',
      );
    }

    const target = { ipv4_address: config.host_ip };
    const body = applyRenderedConfig({
      target,
      path: bodyPath(config.interface),
      content: renderTunnelBody({
        interface: config.interface,
        listen_port: config.listen_port,
        client_subnet: config.client_subnet,
        server_address: config.server_address,
        post_up: (config.post_up ?? []) as string[],
        post_down: (config.post_down ?? []) as string[],
        peers: plan.render,
      }),
      validate: 'test -s {path}',
      apply: 'true',
      runner: run,
      timeoutMs: SSH_TIMEOUT_MS,
    });
    if (!body.ok) {
      throw new Error(
        `control_plane_vpn: could not write ${config.interface}'s peers to ${config.host_ip}: ${body.stderr || body.stdout}`,
      );
    }

    // escape-hatch: activating a wireguard interface is neither a service action
    // nor a desired-state converge celilo models; wg-quick/wg own it.
    const applied = runAppCommand(target, buildApplyTunnelCommand(config.interface), run, {
      timeoutMs: SSH_TIMEOUT_MS,
    });
    if (!applied.ok) {
      throw new Error(
        `control_plane_vpn: could not apply ${config.interface} on ${config.host_ip}: ${applied.stderr || applied.stdout}`,
      );
    }
  };

  /**
   * Apply BEFORE persisting, and undo the in-memory change if the apply fails.
   *
   * Ordering is load-bearing rather than stylistic. `planReconcile` sends only
   * what is missing (`toRegister` skips anything already in `registered_peers`),
   * so a peer persisted before a failed apply is never retried: the next tick
   * sees it as done and the drift is permanent. Persisting only what reached the
   * interface keeps the record a statement about the tunnel rather than about
   * an intention, and leaves a failure retryable on the next tick.
   */
  const applyThenPersist = (rollback: () => void): void => {
    try {
      applyToTunnel();
    } catch (error) {
      rollback();
      throw error;
    }
    persist();
  };

  return {
    async registerClient(request: RegisterClientRequest): Promise<RegisterClientResult> {
      const pool = requirePool(config);

      if (!WG_PUBLIC_KEY.test(request.publicKey)) {
        // Guards the one place key material must never reach: a private key
        // pasted into this field would be persisted into module config.
        throw new Error(
          `control_plane_vpn: publicKey is not a WireGuard public key (44 base64 characters ending in '='). Got ${JSON.stringify(request.publicKey)}.`,
        );
      }
      if (!request.label) {
        throw new Error(
          'control_plane_vpn: a client needs a label, so an operator can tell whose device it is',
        );
      }

      const address = toHostAddress(request.address, pool);
      const allowedIps = `${address}/32`;

      const existing = registered.find((p) => p.public_key === request.publicKey);
      if (existing) {
        // Idempotent on the public key, so a reconcile replaying a registration
        // it already sent is a no-op rather than a duplicate or an error.
        if (existing.allowed_ips !== allowedIps) {
          throw new Error(
            `control_plane_vpn: ${request.publicKey} is already registered at ${existing.allowed_ips} and cannot be moved to ${allowedIps}. Revoke it and register the new address.`,
          );
        }
        return { created: false };
      }

      const addressTaken = registered.find((p) => p.allowed_ips === allowedIps);
      if (addressTaken) {
        throw new Error(
          `control_plane_vpn: ${allowedIps} is already registered to '${addressTaken.name}'. Two peers sharing an address is not a configuration WireGuard can route.`,
        );
      }

      registered.push({
        name: request.label,
        public_key: request.publicKey,
        allowed_ips: allowedIps,
        registered_at: now().toISOString(),
      });
      applyThenPersist(() => {
        registered.pop();
      });
      logger.info(
        `control_plane_vpn: registered '${request.label}' at ${allowedIps} and applied it to ${config.interface}`,
      );
      return { created: true };
    },

    async revokeClient(request: RevokeClientRequest): Promise<RevokeClientResult> {
      const index = registered.findIndex((p) => p.public_key === request.publicKey);
      if (index === -1) {
        // NOT an error. A tombstone-driven reconcile re-sends revocations it has
        // already applied, and an operator-declared peer is deliberately out of
        // reach — it lives in `peers`, so it is never found here and never removed.
        return { revoked: false };
      }
      const [removed] = registered.splice(index, 1);
      applyThenPersist(() => {
        registered.splice(index, 0, removed);
      });
      logger.info(
        `control_plane_vpn: revoked '${removed.name}' (${removed.allowed_ips}) and removed it from ${config.interface}`,
      );
      return { revoked: true };
    },

    async listClients(): Promise<RegisteredClient[]> {
      return registered.map((p) => ({
        publicKey: p.public_key,
        address: p.allowed_ips,
        label: p.name,
        registeredAt: p.registered_at ?? '',
      }));
    },

    async getEndpoint(): Promise<ControlPlaneVpnEndpoint> {
      // Read LIVE off the host rather than stored. A stored copy of the server
      // key is one careless read away from being republished after the key has
      // changed — the celilo#626 shape — and this one is what every client
      // config in the fleet is pinned to.
      // escape-hatch: `wg show` is the only way to read a live tunnel's key.
      const result = runAppCommand(
        { ipv4_address: config.host_ip },
        `wg show ${config.interface} public-key`,
        run,
        { timeoutMs: SSH_TIMEOUT_MS },
      );
      const serverPublicKey = result.stdout.trim();
      if (!result.ok || !WG_PUBLIC_KEY.test(serverPublicKey)) {
        throw new Error(
          `control_plane_vpn: could not read ${config.interface}'s public key from ${config.host_ip}: ${result.stderr || result.stdout}`,
        );
      }

      return {
        // The published name when there is one — a client config pinned to a
        // literal address stops working at the next WAN change, and repairing it
        // needs the tunnel it just broke.
        endpoint: `${config.hostname ?? config.host_ip}:${config.listen_port}`,
        serverPublicKey,
        clientPool: requirePool(config),
      };
    },
  };
}

export default defineCapabilityFunction({
  capability: 'control_plane_vpn' as const,
  handler: ({
    config,
    logger,
  }: { config: WireguardConfig; logger: HookLogger; systems: DeployedSystem[] }) =>
    createControlPlaneVpn({ config, logger }),
});
