/**
 * Pure renderer for Unbound's source-based split-horizon view config
 * (v2/INTERNAL_DNS_ZONE_VIEWS.md, ISS-0156).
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
    '# (v2/INTERNAL_DNS_ZONE_VIEWS.md, ISS-0156). DO NOT EDIT BY HAND:',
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
    lines.push('', 'view:', `  name: "${PASSTHROUGH_VIEW}"`, '  view-first: yes', PLACEHOLDER_LOCAL_ZONE);
  }

  return `${lines.join('\n')}\n`;
}

/**
 * The remote shell script that durably installs a rendered views config and
 * reloads Unbound. Single-line (semicolon-separated, NO embedded newlines) so it
 * survives `ssh root@host <JSON.stringify(script)>` — a literal `\n` inside the
 * double-quoted ssh arg would reach the remote shell as backslash-n, not a
 * newline (CLAUDE.md). The config travels base64-encoded for the same reason.
 *
 * Fail-safe: it backs up the current include, writes the new one, runs
 * `unbound-checkconf`, and only reloads if the WHOLE config still validates;
 * on failure it restores the backup and exits non-zero, so a bad render can
 * never wedge the resolver. Prints `RECONCILE_OK` on success.
 */
export function buildReconcileRemoteScript(
  configBase64: string,
  includePath: string = VIEWS_INCLUDE_PATH,
): string {
  const p = includePath;
  const bak = `${p}.bak`;
  return [
    `mkdir -p ${dirOf(p)} 2>/dev/null || true`,
    `cp -f ${p} ${bak} 2>/dev/null || true`,
    `printf %s '${configBase64}' | base64 -d > ${p}`,
    `if unbound-checkconf >/dev/null 2>&1; then ` +
      `(systemctl reload unbound 2>/dev/null || systemctl restart unbound) && echo RECONCILE_OK; ` +
      `else ` +
      `if [ -f ${bak} ]; then mv -f ${bak} ${p}; else rm -f ${p}; fi; ` +
      `echo RECONCILE_INVALID >&2; unbound-checkconf 2>&1 | tail -3 >&2; exit 1; ` +
      `fi`,
  ].join('; ');
}

/** Parent directory of a path (POSIX). `/a/b/c.conf` -> `/a/b`. */
function dirOf(p: string): string {
  const i = p.lastIndexOf('/');
  return i <= 0 ? '/' : p.slice(0, i);
}
