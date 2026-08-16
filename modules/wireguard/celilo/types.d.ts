// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the WireGuard Admin VPN module.
 *
 * Owns the admin WireGuard tunnel — interface, listen port and peers become module config instead of hand-maintained state on the firewall. The client subnet is celilo's control-plane-vpn network, required and read rather than named here. Registers that subnet as a trusted source so the reach into managed zones is in the firewall registry and survives every converge.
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
export type WireguardConfig = {
  // Module-owned variables (from variables.owns)
  /** Public FQDN for the tunnel endpoint (e.g. vpn.example.org). When set and a dns_registrar is available, celilo publishes and keeps this name current, so client configs survive a change of public address. Leave unset to use the literal address. */
  hostname?: string;
  /** SSH management IP of the host running the tunnel (usually the firewall) */
  host_ip: string;
  /** The WireGuard interface this module manages. Declared EXPLICITLY and never inferred: a host may run several interfaces serving unrelated purposes (an inbound admin tunnel and an outbound upstream tunnel), and the ones this module does not name are left untouched. */
  interface: string;
  /** UDP port the tunnel listens on (exposed through the firewall capability) */
  listen_port: number;
  /** VPN client subnet CIDR — READ from the control-plane-vpn network celilo holds, never chosen here. Firewall trust and the internal resolver's split-horizon view consume the same one declaration. Change it with `celilo system config set network.control-plane-vpn.subnet <cidr>`. */
  client_subnet?: string;
  /** Server's own tunnel address; defaults to the client subnet's first host */
  server_address?: string;
  /** `PostUp` lines carried into the rendered config verbatim. A hand-built tunnel usually has some (ip_forward, interface-scoped FORWARD accepts); adoption must reproduce the running config rather than quietly shedding them. Narrowing them once the rendered ruleset grants the same reach by subnet is a deliberate later change. */
  post_up: unknown[];
  /** `PostDown` lines carried into the rendered config verbatim */
  post_down: unknown[];
  /** VPN peers as RECORDS — {name, public_key, allowed_ips, enabled} — not a rendered config blob, so peers can later be added by something other than an operator editing module config. Private keys are never listed here: the server's key lives only on the host, and each client holds its own. Leave UNSET on the first deploy of an existing tunnel and the running peers are imported into celilo. Set it to `[]` to declare that the tunnel should have no peers at all — on a tunnel celilo has not yet claimed and that is running peers, that is refused rather than obeyed, because celilo's own seeding wrote an empty list for installs of the previous version and it cannot be told from a decision. */
  peers?: unknown[];
  /** CIDR the `control_plane_vpn` capability may allocate client addresses from — a STRICT SUBSET of the control-plane-vpn subnet, reserved away from the addresses declared by hand in `peers`. Splitting the range is what stops a self-service consumer and an operator from choosing the same address; the two allocators cannot see each other, so the range is divided rather than negotiated. `validate_config` refuses any declared peer that falls inside it, which is where a bad split is caught. Leave unset if nothing registers clients through the capability. */
  client_pool?: string;
  /** Peers celilo itself holds — imported from a running tunnel when celilo first claims it, and later written by the self-service manager. Written by celilo, not the operator. Kept separate from `peers` so a machine can never rewrite a peer an operator declared. The rendered peer set is `peers` ∪ `registered_peers`; anything on the box in neither is drift. */
  registered_peers?: unknown[];
};
