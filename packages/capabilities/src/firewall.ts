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
 * Public interface exposed by the `firewall` capability to consuming
 * modules.
 */
export interface FirewallCapability {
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
}
