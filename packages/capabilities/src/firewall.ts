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
  /**
   * The CONSUMER that registered it. Stamped by the store from the calling
   * module — never supplied by a caller, so a forward cannot be attributed to
   * the wrong module (openspec/changes/consumer-removal-cleanup, D2).
   *
   * Read-side only: it is what lets a provider's `on_consumer_removed` render
   * the ruleset a departing consumer no longer owns, and what makes two
   * consumers of the same forward two rows rather than one that the second
   * silently takes over (D5a).
   *
   * Empty string for rows written before the column existed — unattributed, so
   * no consumer removal withdraws them.
   */
  registeredBy: string;
}

/** The (consumer, backend, protocol, ingress) tuple a declared port set belongs to. */
export interface PortForwardTarget {
  /** Backend (destination) IP the forwards target. */
  internalIp: string;
  protocol: Protocol;
  /** Dedicated INTERNAL ingress IP (ISS-0156); omitted for the normal public path. */
  ingressIp?: string;
  /** Human-readable description, stamped onto every row in the set. */
  description: string;
}

/**
 * The desired-state port-forward store, injected framework-side into a firewall
 * provider (the DB-backed shared-core registry — openspec/changes/unified-management-no-ssh/proposal.md).
 * Converge `list`s to render the complete ruleset. Keyed by `firewallIp` (the
 * converge target) and bound to the CONSUMING module.
 */
export interface PortForwardStore {
  /** All forwards for one firewall, each carrying its owner — drives converge's render. */
  list(firewallIp: string): PortForward[];
  /**
   * Declare the calling consumer's COMPLETE set of ports for one target
   * (openspec/changes/consumer-removal-cleanup, D5b / celilo#855).
   *
   * REPLACES rather than adds: a port the consumer previously registered for
   * this target and leaves out of `ports` is withdrawn. That is what makes a
   * redeploy exposing `:9090` instead of `:8080` stop rendering `:8080`, which
   * an upsert-only store never could. Scoped to this consumer, so it can never
   * withdraw another module's forward for the same target.
   *
   * An empty `ports` withdraws the consumer's whole set for that target.
   */
  replace(firewallIp: string, target: PortForwardTarget, ports: number[]): void;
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
  /**
   * The consumer's COMPLETE set of trusted subnets on this firewall — a
   * declaration, not an addition (D5b). A subnet the consumer registered before
   * and leaves out here loses its reach. Without that, changing an admin VPN's
   * client subnet left the old one reaching every zone forever.
   */
  subnets: string[];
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
   * Declare the calling consumer's COMPLETE trusted-source set for this
   * firewall (D5b). `registeredBy` is stamped by the store (the framework knows
   * the calling module); the provider never supplies it, so a registration
   * cannot be attributed to the wrong module.
   *
   * REPLACES the consumer's own rows and touches nobody else's — two modules
   * trusting the same subnet are two rows, so one leaving does not revoke the
   * other's reach.
   */
  replace(firewallIp: string, source: RegisterTrustedSourceRequest): void;
}

/**
 * Public interface exposed by the `firewall` capability to consuming
 * modules.
 *
 * WITHDRAWAL IS NOT HERE, and that is the contract rather than an omission
 * (openspec/changes/consumer-removal-cleanup, D11). A consumer acquires state
 * and never withdraws it: `exposeService` and `registerTrustedSource` DECLARE
 * the consumer's complete set, so narrowing a declaration withdraws what it
 * leaves out, and departing entirely is handled by the provider's
 * `on_consumer_removed` hook. Two withdrawal paths that can disagree is what
 * left orphaned DNAT rules on the box with nothing in the registry to explain
 * them.
 */
export interface FirewallCapability {
  /**
   * The provider module implementing this capability (e.g. `iptables`,
   * `greenwave`), stamped by the capability-loader. Present so a consumer that
   * cannot get what it needs can name WHICH firewall could not provide it.
   */
  readonly providerModuleId?: string;

  /**
   * DECLARE this module's complete set of forwarded ports for one backend.
   * Handles DNAT, FORWARD, and upstream delegation transparently. Idempotent —
   * and, since D5b, subtractive: a port this module forwarded to the same
   * backend before and omits now is withdrawn.
   */
  exposeService(request: ExposeServiceRequest): Promise<ExposeServiceResult>;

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

  /** List the registered trusted sources and what registered each. */
  listTrustedSources?(): Promise<TrustedSource[]>;
}

/** A firewall provider that implements the optional trusted-source pair. */
export interface TrustedSourceCapableFirewall extends FirewallCapability {
  registerTrustedSource(request: RegisterTrustedSourceRequest): Promise<void>;
  listTrustedSources(): Promise<TrustedSource[]>;
}

/**
 * The firewall registry as its PROVIDER sees it — injected into a firewall
 * provider's OWN hooks and into nobody else's, the sibling of `RouteReadView`
 * for `public_web`.
 *
 * This view owns full provider reconciliation. `converge` makes declared policy
 * real on provider lifecycle events; `withdrawConsumer` is where the withdrawal
 * D11 took off the consumer surface actually lives. The latter re-renders and
 * applies this firewall's complete ruleset with the departing consumer's rows
 * excluded — a converge, not a targeted delete, so a forward another consumer
 * still owns survives because someone still claims it rather than because a
 * provider remembered to check (D3/D4).
 *
 * It does NOT delete the rows: core deletes those after the hook returns,
 * mostly via the FK cascade on `modules.id`. Deleting first and reconciling
 * after would leave the registry saying a forward is gone while the box still
 * has it, with no operator-visible cause.
 */
export interface FirewallProviderView {
  /**
   * Re-render and atomically apply this provider's complete ruleset from the
   * live registries and declared network policy.
   *
   * Provider lifecycle hooks use this after configuration changes. Keeping it
   * on the provider-only view prevents consumers from forcing an unrelated
   * reconcile while still letting a provider deployment make its declared
   * base policy real even when no consumer has registered a forward yet.
   */
  converge(): Promise<void>;

  withdrawConsumer(consumer: string): Promise<void>;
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
  context: { subnets: string[]; consumer: string },
): TrustedSourceCapableFirewall {
  if (supportsTrustedSources(firewall)) return firewall;
  const provider = firewall.providerModuleId ?? 'unknown';
  throw new Error(
    `Firewall provider '${provider}' does not support trusted-source registration, so ${context.subnets.join(', ')} cannot be granted reach into the managed zones (required by '${context.consumer}'). Deploy a firewall module that renders its own ruleset (e.g. iptables) for the zones this network must reach.`,
  );
}
