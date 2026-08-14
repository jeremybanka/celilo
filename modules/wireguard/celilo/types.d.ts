// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the WireGuard Admin VPN module.
 *
 * Owns the admin WireGuard tunnel — interface, listen port, peers, and client subnet become module config instead of hand-maintained state on the firewall. Registers the client subnet as a trusted source so the reach into managed zones is in the firewall registry and survives every converge.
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
  /** VPN client subnet CIDR (e.g. 10.255.255.0/24). Recorded as network.control-plane-vpn.subnet so firewall trust and the internal resolver's split-horizon view consume ONE declaration. */
  client_subnet: string;
  /** Server's own tunnel address; defaults to the client subnet's first host */
  server_address?: string;
  /** `PostUp` lines carried into the rendered config verbatim. A hand-built tunnel usually has some (ip_forward, interface-scoped FORWARD accepts); adoption must reproduce the running config rather than quietly shedding them. Narrowing them once the rendered ruleset grants the same reach by subnet is a deliberate later change. */
  post_up: unknown[];
  /** `PostDown` lines carried into the rendered config verbatim */
  post_down: unknown[];
  /** VPN peers as RECORDS — {name, public_key, allowed_ips, enabled} — not a rendered config blob, so peers can later be added by something other than an operator editing module config. Private keys are never listed here: the server's key lives only on the host, and each client holds its own. Leave empty on the first deploy of an existing tunnel and the running peers are adopted in place. */
  peers: unknown[];
};
