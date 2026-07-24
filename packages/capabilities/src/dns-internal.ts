/**
 * @celilo/capabilities - internal DNS capability interface
 *
 * Shape of the dns_internal capability. Provided by modules that run an
 * internal DNS server (e.g., Technitium). Consumers can register and
 * delete DNS records for split-horizon resolution.
 */

import { getDomain } from 'tldts';

export interface DnsRecordRequest {
  /** Fully qualified hostname (e.g., "www.iamtheinternet.org") */
  host: string;
  /** DNS record type (e.g., "A", "CNAME") */
  type: string;
  /** Record value (e.g., IP address for A records) — the LAN/default answer.
   *  For a caddy-fronted service this is the firewall natIp, the only address
   *  unmanaged LAN devices can route to (ISS-0094). */
  value: string;
  /** Zone to register in (defaults to primary_zone if omitted). Selects the
   *  authoritative *domain* the record lives under (longest-suffix) — NOT a
   *  source-network audience. Orthogonal to `zoneRoutableValue`. */
  zone?: string;
  /**
   * Optional second answer for in-zone clients (source-based split-horizon —
   * openspec/specs/internal-dns-zone-views/spec.md). When set on an A record, the provider keeps
   * `value` (the natIp) as the default/authoritative answer for LAN clients and
   * materializes per-zone *view* overrides answering THIS value to clients
   * inside the segmented zones (dmz/app/secure), which cannot route to the
   * natIp. For a caddy-fronted hostname this is caddy's zone-routable IP (its
   * dmz address). Ignored by providers that don't implement views, and for
   * non-A records. Distinct from `zone`: that picks the domain, this picks the
   * answer for a different audience of the same record.
   */
  zoneRoutableValue?: string;
}

/**
 * One caddy-fronted hostname's in-zone answer for source-based split-horizon
 * (openspec/specs/internal-dns-zone-views/spec.md). `ip` is caddy's zone-routable address (its
 * dmz IP) — the answer given to clients inside the segmented zones, who can't
 * route to the natIp the LAN/default record carries.
 */
export interface ViewOverride {
  /** Fully qualified fronted hostname (e.g., "git.celilo.computer"). */
  host: string;
  /** In-zone answer — caddy's zone-routable IP. */
  ip: string;
}

export interface DnsInternalCapability {
  /** Register a DNS record in the internal zone. Idempotent. */
  registerRecord(request: DnsRecordRequest): Promise<void>;

  /** Delete a DNS record from the internal zone. */
  deleteRecord(request: DnsRecordRequest): Promise<void>;

  /**
   * Reconcile the COMPLETE set of source-based split-horizon view overrides
   * (ISS-0156). The provider materializes the full set durably — e.g. rewriting
   * the Unbound view include (one `view:` clause per segmented zone, all
   * `local-data`) and reloading — so a reboot re-reads persistent config rather
   * than losing ephemeral state. This call is the SINGLE WRITER: the passed set
   * is authoritative, so a host absent from it is removed. Idempotent.
   *
   * Optional: providers without source-zone view support omit it; callers
   * feature-detect (`if (cap.reconcileViews)`). The natIp/default answer is
   * still carried by `registerRecord` — this only manages the in-zone overrides.
   */
  reconcileViews?(overrides: ViewOverride[]): Promise<void>;
}

/**
 * The registrable parent domain (eTLD+1) of a hostname — the zone an internal
 * DNS provider should be authoritative for to serve that host. Used by
 * dns_internal providers (technitium/knot) to create a split-horizon zone
 * on demand when a host falls outside the pre-configured zones (ISS-0029):
 * `apt.celilo.computer` → `celilo.computer`, `a.b.example.net` → `example.net`.
 *
 * Backed by the public-suffix list (tldts) so multi-label TLDs resolve
 * correctly (`foo.example.co.uk` → `example.co.uk`). A trailing dot is
 * tolerated. Returns the host's lowercased registrable domain, or — when tldts
 * can't determine one (e.g. a bare single label, or an IP) — the input lowered
 * and de-dotted, so callers always get a usable zone string.
 */
export function registrableDomain(host: string): string {
  const bare = (host.endsWith('.') ? host.slice(0, -1) : host).toLowerCase();
  const domain = getDomain(bare, { allowPrivateDomains: true });
  return domain ?? bare;
}
