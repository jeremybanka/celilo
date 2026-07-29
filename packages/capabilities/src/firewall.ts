/**
 * @celilo/capabilities - firewall capability interface
 *
 * Shape of the firewall capability. Multiple modules can provide it
 * depending on the zone: `iptables` for Linux-based firewalls with
 * recursive upstream delegation, `greenwave` for the C4000XG ISP router.
 * The capability-loader picks the right factory based on the provider
 * module's config shape.
 *
 * Consumers import this interface via `@celilo/capabilities` rather
 * than redeclaring it locally.
 */

export type Protocol = 'TCP' | 'UDP';

/**
 * A port or port range. Rarely used as a range today but the type stays
 * flexible so modules can expose (say) 51820/UDP for WireGuard alongside
 * a range of RTP ports.
 */
export type PortOrRange = number | { start: number; end: number };

export interface ExposeServiceRequest {
  /** IP address of the internal service to expose */
  internalIp: string;
  /** Ports or port ranges to forward from the external interface */
  ports: PortOrRange[];
  /** Protocol (default: TCP) */
  protocol?: Protocol;
  /** Human-readable description, shown in firewall rule comments/names */
  description: string;
  /**
   * Optional DEDICATED ingress IP to DNAT these ports onto, instead of the
   * firewall's shared natIp (ISS-0156). The firewall assigns this address to its
   * interface and DNATs the ports on it — giving a service its own reachable
   * address on the firewall's internal side, independent of any other service's.
   * The dns_internal resolver uses this for `:53` (a dedicated DNS-ingress IP,
   * IPAM-allocated from the `internal` subnet, kept distinct from caddy's natIp).
   * Omitted → the shared natIp (default; caddy and other consumers unchanged).
   */
  ingressIp?: string;
}

export interface ExposeServiceResult {
  /** External IP that requests to these ports will arrive on */
  externalIp: string;
  /**
   * NAT IP used in the chain between the internal service and the
   * external interface. For multi-hop firewall topologies this is the
   * intermediate address.
   */
  natIp: string;
}

export interface UnexposeServiceRequest {
  internalIp: string;
  ports: number[];
}

export interface ExposedService {
  externalPort: number;
  internalIp: string;
  internalPort: number;
  protocol: string;
  description: string;
}

/**
 * One desired port-forward — the registry's record shape (the `port_forwards`
 * DB table). External port == internal port (no translation today). Also the
 * render input for the firewall ruleset renderer.
 */
export interface PortForward {
  /** Backend (destination) IP the forward targets. */
  internalIp: string;
  /** Port — external and internal. */
  port: number;
  protocol: Protocol;
  /** Dedicated INTERNAL ingress IP (ISS-0156); omitted for the normal public path. */
  ingressIp?: string;
  description: string;
}

/**
 * The desired-state port-forward store, injected framework-side into a firewall
 * provider (the DB-backed shared-core registry — openspec/changes/unified-management-no-ssh/proposal.md).
 * `exposeService` upserts, `unexposeService` removes, and converge `list`s to
 * render the complete ruleset. Keyed by `firewallIp` (the converge target).
 */
export interface PortForwardStore {
  /** All forwards for one firewall — drives converge's render. */
  list(firewallIp: string): PortForward[];
  /** Idempotent upsert of one forward. */
  add(firewallIp: string, forward: PortForward): void;
  /** Remove one forward by its tuple. `ingressIp` omitted matches the NULL (public) rows. */
  remove(
    firewallIp: string,
    internalIp: string,
    port: number,
    protocol: Protocol,
    ingressIp?: string,
  ): void;
}

/**
 * A network permitted to INITIATE into every managed zone — an origin, not a
 * destination. Not expressible as a port forward: `exposeService` publishes one
 * backend on specific ports, whereas a trusted source is a whole subnet allowed
 * to reach the segmented tiers. The motivating case is an admin VPN, whose need
 * is reach rather than exposure.
 *
 * Trust is by SUBNET, never by interface — the same way every other zone
 * relationship in celilo is expressed, and the shape the renderer already emits
 * (`-s <subnet> -d <tier> -j ACCEPT`).
 */
export interface TrustedSource {
  /** Subnet CIDR permitted to reach every managed zone. */
  subnet: string;
  description: string;
  /**
   * Module id that registered it. Reach into every tier is a significant
   * privilege, so who holds it must be enumerable, not anonymous.
   */
  registeredBy: string;
}

export interface RegisterTrustedSourceRequest {
  subnet: string;
  description: string;
}

/**
 * The desired-state trusted-source store, injected framework-side into a
 * firewall provider — the sibling of `PortForwardStore`, and for the same
 * reason: a registration that lives only in the applied ruleset is erased by
 * the next converge. Keyed by `firewallIp` (the converge target).
 */
export interface TrustedSourceStore {
  /** All trusted sources for one firewall — a converge render input. */
  list(firewallIp: string): TrustedSource[];
  /**
   * Idempotent upsert of one source, keyed by subnet. `registeredBy` is stamped
   * by the store (the framework knows the calling module); the provider never
   * supplies it, so a registration cannot be attributed to the wrong module.
   */
  add(firewallIp: string, source: RegisterTrustedSourceRequest): void;
  /** Remove one source by subnet. */
  remove(firewallIp: string, subnet: string): void;
}

/**
 * Public interface exposed by the `firewall` capability to consuming
 * modules.
 */
export interface FirewallCapability {
  /**
   * The provider module implementing this capability (e.g. `iptables`,
   * `greenwave`), stamped by the capability-loader. Present so a consumer that
   * cannot get what it needs can name WHICH firewall could not provide it.
   */
  readonly providerModuleId?: string;

  /**
   * Open an external-to-internal port forward for a service. Handles
   * DNAT, FORWARD, and upstream delegation transparently. Idempotent.
   */
  exposeService(request: ExposeServiceRequest): Promise<ExposeServiceResult>;

  /**
   * Remove a port forward previously created by `exposeService`. May be a
   * no-op on providers that don't support programmatic removal yet (e.g.
   * greenwave currently leaves rules in place; see its TODO).
   */
  unexposeService(request: UnexposeServiceRequest): Promise<void>;

  /** List currently active port forwards, across all modules. */
  listExposedServices(): Promise<ExposedService[]>;

  /**
   * Register a subnet as a trusted source — permitted to reach every managed
   * zone. Idempotent.
   *
   * OPTIONAL, because providers differ in what they can control: a provider
   * that renders its own ruleset (`iptables`) can grant zone-wide reach, while
   * one driving a consumer router through a vendor web UI (`greenwave`) cannot.
   *
   * A provider that cannot grant it MUST leave this method undefined. Accepting
   * a registration and doing nothing is PROHIBITED — unlike `unexposeService`,
   * where a no-op leaves one rule too many, a discarded trusted-source
   * registration yields infrastructure that believes it has reach it does not
   * have, with no error at the point of failure. Consumers detect support with
   * `supportsTrustedSources()` and fail loudly via `requireTrustedSources()`.
   */
  registerTrustedSource?(request: RegisterTrustedSourceRequest): Promise<void>;

  /** Withdraw a registration made by `registerTrustedSource`. Idempotent. */
  withdrawTrustedSource?(subnet: string): Promise<void>;

  /** List the registered trusted sources and what registered each. */
  listTrustedSources?(): Promise<TrustedSource[]>;
}

/** A firewall provider that implements the optional trusted-source trio. */
export interface TrustedSourceCapableFirewall extends FirewallCapability {
  registerTrustedSource(request: RegisterTrustedSourceRequest): Promise<void>;
  withdrawTrustedSource(subnet: string): Promise<void>;
  listTrustedSources(): Promise<TrustedSource[]>;
}

/**
 * Whether the active provider can grant zone-wide reach — checkable BEFORE
 * relying on it, so a consumer never discovers the gap by silence.
 */
export function supportsTrustedSources(
  firewall: FirewallCapability,
): firewall is TrustedSourceCapableFirewall {
  return (
    typeof firewall.registerTrustedSource === 'function' &&
    typeof firewall.withdrawTrustedSource === 'function' &&
    typeof firewall.listTrustedSources === 'function'
  );
}

/**
 * Narrow to a trusted-source-capable firewall or THROW, naming the provider and
 * the subnet whose reach could not be granted.
 *
 * The alternative — proceeding as though the registration succeeded — is the
 * failure mode this contract exists to forbid: a VPN with no route and no
 * error.
 */
export function requireTrustedSources(
  firewall: FirewallCapability,
  context: { subnet: string; consumer: string },
): TrustedSourceCapableFirewall {
  if (supportsTrustedSources(firewall)) return firewall;
  const provider = firewall.providerModuleId ?? 'unknown';
  throw new Error(
    `Firewall provider '${provider}' does not support trusted-source registration, ` +
      `so ${context.subnet} cannot be granted reach into the managed zones ` +
      `(required by '${context.consumer}'). Deploy a firewall module that renders ` +
      'its own ruleset (e.g. iptables) for the zones this network must reach.',
  );
}
