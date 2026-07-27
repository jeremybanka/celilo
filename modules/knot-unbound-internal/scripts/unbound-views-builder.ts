/**
 * Pure renderer for Unbound's source-based split-horizon view config
 * (openspec/specs/internal-dns-zone-views/spec.md, ISS-0156).
 *
 * The internal resolver answers ONE IP to everyone today; caddy-fronted
 * hostnames are registered at the firewall natIp (right for LAN devices, which
 * reach caddy only through the DNAT ingress). Systems INSIDE the segmented zones
 * (dmz/app/secure) can't route to the natIp — they must reach caddy at its
 * zone-routable IP. Unbound `view:` clauses keyed on each zone's subnet override
 * the answer for in-zone clients; everything not overridden falls through
 * (`view-first: yes`) to the global stub → Knot → natIp.
 *
 * This module renders the COMPLETE view include from the desired-state set —
 * Unbound rejects two `view:` clauses with the same name, so the whole set must
 * be one clause per zone holding all `local-data`. The reconciler writes this
 * file wholesale and reloads (it is the single writer); a reboot re-reads it, so
 * unlike runtime `unbound-control` data it survives power-cycles.
 *
 * Extracted from the capability function so it can be unit-tested without a live
 * resolver, and its output diffed against a golden `unbound-checkconf`.
 */

/** A segmented zone that has a configured subnet — gets its own view. */
export interface ZoneSubnet {
  /** Zone name (dmz/app/secure). The view is named `<zone>-view`. */
  zone: string;
  /** The zone's client subnet in CIDR form (operator config, never hardcoded). */
  subnet: string;
}

/** One fronted hostname's in-zone answer (caddy's zone-routable IP). */
export interface ViewOverrideEntry {
  host: string;
  ip: string;
}

export const VIEWS_INCLUDE_PATH = '/etc/unbound/unbound.conf.d/celilo-views.conf';
const DEFAULT_TTL = 300;

function fqdn(name: string): string {
  return name.endsWith('.') ? name : `${name}.`;
}

/** The view name for a zone (stable, kebab — used in the include and the role). */
export function viewName(zone: string): string {
  return `${zone}-view`;
}

/**
 * Render the complete `celilo-views.conf`. Deterministic (zones and overrides
 * sorted) so an unchanged desired state yields byte-identical output and the
 * reconciler can skip the reload. caddy's zone IP is the same answer from every
 * segmented zone (they all route to its dmz address), so each override is
 * replicated into every zone's view.
 *
 * With no zones configured, returns just the managed header (a valid, inert
 * include). With zones but no overrides, emits the access-control-view mapping
 * and an empty-but-valid view per zone (a `local-zone` keeps the clause
 * non-empty so unbound-checkconf accepts it before any hostname is registered).
 */
const PASSTHROUGH_VIEW = 'lan-passthrough';
const PLACEHOLDER_LOCAL_ZONE = '  local-zone: "celilo-views-placeholder.invalid." static';

export function buildUnboundViewsConfig(
  zones: ZoneSubnet[],
  overrides: ViewOverrideEntry[],
  gatewayIps: string[] = [],
  ttl: number = DEFAULT_TTL,
): string {
  const sortedZones = [...zones]
    .filter((z) => z.zone.length > 0 && z.subnet.length > 0)
    .sort((a, b) => a.zone.localeCompare(b.zone));
  const sortedOverrides = [...overrides]
    .filter((o) => o.host.length > 0 && o.ip.length > 0)
    .sort((a, b) => a.host.localeCompare(b.host));
  // Firewall zone-gateway IPs to route AWAY from the protected views. An
  // `internal`-zone query that reaches this dmz resolver is NAT'd by the firewall
  // to its zone-gateway address (e.g. the dmz gateway 10.0.10.1), which falls
  // INSIDE the dmz subnet and would otherwise match the dmz view and wrongly
  // return caddy's dmz IP. A more-specific /32 entry sends those to a passthrough
  // view with no overrides → falls through to Knot → the natIp default (ISS-0156).
  const sortedGateways = [...new Set(gatewayIps.filter((g) => g.length > 0))].sort();

  const lines: string[] = [
    '# Managed by celilo — source-based split-horizon views',
    '# (openspec/specs/internal-dns-zone-views/spec.md, ISS-0156). DO NOT EDIT BY HAND:',
    '# the next reconcile (deploy or registration) overwrites this file.',
  ];

  if (sortedZones.length === 0) {
    return `${lines.join('\n')}\n`;
  }

  // Client subnet -> view mapping lives in the server clause. Longest-prefix
  // match means the gateway /32 entries win over the zone /24 entries.
  lines.push('', 'server:');
  for (const z of sortedZones) {
    lines.push(`  access-control-view: ${z.subnet} ${viewName(z.zone)}`);
  }
  for (const gw of sortedGateways) {
    lines.push(`  access-control-view: ${gw}/32 ${PASSTHROUGH_VIEW}`);
  }

  // One view clause per zone, each holding every override (same caddy zone IP
  // answers from any segmented zone). `view-first: yes` consults these overrides
  // before the global stub, so non-fronted names still resolve normally.
  for (const z of sortedZones) {
    lines.push('', 'view:', `  name: "${viewName(z.zone)}"`, '  view-first: yes');
    // Keep the clause valid even with zero overrides: a harmless local-zone is a
    // non-empty anchor so unbound-checkconf accepts the view before any host.
    if (sortedOverrides.length === 0) {
      lines.push(PLACEHOLDER_LOCAL_ZONE);
    }
    for (const o of sortedOverrides) {
      lines.push(`  local-data: "${fqdn(o.host)} ${ttl} IN A ${o.ip}"`);
    }
  }

  // The passthrough view (for firewall-NAT'd `internal` traffic): NO overrides,
  // so queries fall through to Knot → natIp. The placeholder keeps it valid.
  if (sortedGateways.length > 0) {
    lines.push(
      '',
      'view:',
      `  name: "${PASSTHROUGH_VIEW}"`,
      '  view-first: yes',
      PLACEHOLDER_LOCAL_ZONE,
    );
  }

  return `${lines.join('\n')}\n`;
}
