// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the WireGuard Client Manager module.
 *
 * Self-service enrolment for the control-plane VPN. An administrator signs in, their browser generates a keypair, and the app allocates an address and registers the peer through the control_plane_vpn capability. The private key is generated in the browser and never leaves it.
 *
 * Fields are derived from `variables.owns` and `variables.imports` in the
 * module manifest. Optional fields (marked with `?`) correspond to variables
 * that are neither `required: true` nor have a `default:` value.
 *
 * Emitted as a `type` alias rather than an `interface` so it satisfies the
 * `Record<string, unknown>` constraint on `defineHook<Config>`: TypeScript
 * gives type aliases an implicit index signature but withholds one from
 * interfaces (which can be declaration-merged). See v2/issues.
 */
export type WireguardManagerConfig = {
  // Module-owned variables (from variables.owns)
  /** Proxmox node for LXC deployment (auto-derived from container service) */
  target_node?: string;
  /** LXC template path (auto-derived from container service) */
  lxc_template?: string;
  /** Gateway IP address (auto-derived from zone configuration) */
  gateway?: string;
  /** VLAN tag for network (auto-derived from zone configuration) */
  vlan?: number;
  /** Container hostname */
  hostname: string;
  /** The domain the enrolment UI is served under. Resolved by internal DNS only — no public record is ever published for it. */
  domain: string;
  /** Port the enrolment app listens on behind the private reverse proxy */
  app_port: number;
  /** The managed zone CIDRs a client routes over the tunnel, as a list. Never 0.0.0.0/0 — see the README. */
  allowed_ips: unknown[];
  /** The idp group permitted to enrol. Membership grants fleet-wide reach — see the README before adding anyone. */
  admin_group: string;
  /** Resolver a connected client should use. Leave unset to keep the client's own resolver. */
  vpn_dns?: string;
  /** PersistentKeepalive for clients behind NAT */
  keepalive_seconds: number;
  /** What a client dials (host:port). Written by on_install from control_plane_vpn.getEndpoint(). */
  vpn_endpoint?: string;
  /** The tunnel's public key. Written by on_install from control_plane_vpn.getEndpoint(). */
  vpn_server_public_key?: string;
  /** The CIDR this app may allocate client addresses from (design D4). Written by on_install from control_plane_vpn.getEndpoint() — it is the provider's reservation, not a value to set here. */
  client_pool?: string;
  /** The header the private reverse proxy sets to the authenticated user. Named rather than assumed: getting it wrong means trusting a header a client can set. */
  identity_header: string;
};
