/**
 * One answer to "what is this interface for", shared by the backend and every
 * firewall provider module.
 *
 * celilo had two functions that classified a firewall's interfaces and they
 * disagreed, because one word — `external` — answered two different questions.
 * `machine add` asked "which zone is this in?" and answered `external` when the
 * answer was *none*; the `iptables` module asked "which one faces the internet?"
 * and answered by skipping RFC1918. Neither was wrong for its own question and
 * both were wrong for the other's, so on the e2e firewall four of five
 * interfaces printed as `external` and three of those were RFC1918.
 *
 * This module separates the two questions:
 *
 *   isPubliclyRoutable(ip)   a property of the ADDRESS, with no celilo state
 *   classifyInterfaces(...)  a ROLE per interface, given celilo's declarations
 *
 * It lives in `@celilo/capabilities` because that is the one package the backend
 * and the module scripts already share. Anywhere else recreates the drift this
 * exists to remove.
 *
 * Pure: no I/O, no DB, no SSH. Every rule below is unit-testable without a
 * firewall.
 *
 * IPv4 only, stated rather than assumed — every classifier in play parses
 * dotted-quad, and IPv6 is unhandled today.
 *
 * openspec: firewall-interface-classification §4 (design D1, D2, D10)
 */

/** Parse a dotted-quad IPv4 to an unsigned 32-bit int, or null if malformed. */
export function parseIpv4(ip: string): number | null {
  const match = ip.trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return null;
  const octets = match.slice(1, 5).map(Number);
  if (octets.some((o) => o > 255)) return null;
  return ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;
}

/**
 * Is `ip` inside `cidr`?
 *
 * THE one implementation. There were three, and they disagreed: the backend's
 * `ipInSubnet` built its mask as `~((1 << (32 - prefixLength)) - 1)`, which for
 * `/0` shifts by 32 — a no-op in JavaScript — and yielded a mask matching
 * nothing instead of everything. The other two handled `/0` and were correct.
 * An old name left in place beside this one is where the next divergence hides,
 * so the other two are deleted rather than aliased (Rule 3.9).
 */
export function subnetContains(cidr: string, ip: string): boolean {
  const [network, bitsRaw] = cidr.split('/');
  const bits = Number(bitsRaw);
  if (!network || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const net = parseIpv4(network);
  const addr = parseIpv4(ip);
  if (net === null || addr === null) return false;
  // `/0` matches everything. Masking it explicitly rather than shifting by 32,
  // which JavaScript treats as a shift by 0.
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (net & mask) >>> 0 === (addr & mask) >>> 0;
}

/**
 * Ranges that are not globally routable unicast. Order is irrelevant; this is a
 * membership test.
 *
 * RFC 6598 carrier-grade NAT (`100.64.0.0/10`) is in this list and that is the
 * substantive change. It used to be treated as public, documented as deliberate
 * because the e2e simulator's "public internet" lived at `100.100.0.100` — so
 * the suite depended on the wrong answer and no green run could ever catch it.
 *
 * What CGNAT actually means here is not "unreachable": inbound works, the
 * carrier NATs it like any other NAT. It means **this interface cannot tell you
 * your real external address**. The address belongs to the carrier and is
 * shared with other subscribers, so returning it from `exposeService` publishes
 * an address that is not the operator's — and split-horizon DNS keeps every
 * in-fleet check green while it is wrong. That is celilo#626's shape.
 *
 * A carrier address on a celilo-managed firewall is an ERROR, not a fallback
 * (design D2, amended 2026-08-13). celilo does not know what such an interface
 * is for, whether to NAT on it, or what reach it should have, so it refuses
 * rather than guessing. Only ISP equipment holds one and celilo is not running a
 * carrier; this list entry is the guard, and no further machinery is justified
 * for a case that should not occur.
 */
const NON_ROUTABLE: readonly string[] = [
  '0.0.0.0/8', // unspecified / this-host
  '10.0.0.0/8', // RFC 1918
  '100.64.0.0/10', // RFC 6598 carrier-grade NAT
  '127.0.0.0/8', // loopback
  '169.254.0.0/16', // RFC 3927 link-local
  '172.16.0.0/12', // RFC 1918
  '192.0.0.0/24', // RFC 6890 IETF protocol assignments
  '192.168.0.0/16', // RFC 1918
  '198.18.0.0/15', // RFC 2544 benchmarking
  '224.0.0.0/4', // multicast
  '240.0.0.0/4', // RFC 1112 reserved
];

/**
 * Is this address one the internet can route to us at?
 *
 * A property of the address alone — no zone, no subnet, no module state.
 *
 * The RFC 5737 documentation ranges (`192.0.2/24`, `198.51.100/24`,
 * `203.0.113/24`) are deliberately TRUE: they are globally-routable-shaped
 * unicast that merely happens to be unallocated, which is exactly what makes
 * them the right choice for a simulator.
 *
 * A string that does not parse is false. Nothing is classified by guessing.
 */
export function isPubliclyRoutable(ip: string): boolean {
  if (parseIpv4(ip) === null) return false;
  return !NON_ROUTABLE.some((cidr) => subnetContains(cidr, ip));
}

/**
 * What an interface turned out to be.
 *
 * There is no `acknowledged` role. An earlier design had one, meaning "leave
 * this interface alone" — and it could not work, because the converge renders
 * the COMPLETE ruleset. An interface with no rules is not left alone; it is left
 * with no FORWARD reach and `:INPUT ACCEPT`, which is exposure rather than
 * protection. See design D1 (amended).
 */
export type InterfaceRole = 'zone' | 'external' | 'alien';

/** One address on the box, as read from `ip -o addr show scope global`. */
export interface InterfaceAddress {
  name: string;
  ip: string;
}

/**
 * A zone the firewall declares, and the subnet that defines it.
 *
 * `external` never appears here. It has no subnet and must not be given one —
 * it is not a segment celilo manages, it is whatever the ISP handed you.
 */
export interface ZoneDeclaration {
  zone: string;
  subnet: string;
}

export interface InterfaceClassification {
  name: string;
  ip: string;
  role: InterfaceRole;
  /** The matched zone. Present only when `role === 'zone'`. */
  zone?: string;
}

/**
 * Loopback is not a classifiable interface. `ip -o addr show scope global`
 * already excludes it, but a caller passing the full table must not have every
 * firewall in the fleet fail onboarding on `lo`.
 */
function isLoopback(ip: string): boolean {
  return subnetContains('127.0.0.0/8', ip);
}

/**
 * Assign each interface exactly one role: `zone → external → alien`, first match
 * winning.
 *
 * `zone` is a subnet match against what the operator declared. `external` is the
 * RESIDUAL — publicly routable and claimed by no declared zone — and is never
 * subnet-matched, because there is no `network.external.subnet` to match against.
 * `alien` is everything left: unaccounted for.
 *
 * What celilo DOES about an alien interface is not decided here. It depends on
 * whether this firewall has a recorded baseline (design D5/D12): at onboarding
 * an alien interface refuses the converge and nothing is applied to the box;
 * after a baseline a NEW one is disabled.
 */
export function classifyInterfaces(
  interfaces: readonly InterfaceAddress[],
  zones: readonly ZoneDeclaration[],
): InterfaceClassification[] {
  const classified: InterfaceClassification[] = [];
  for (const iface of interfaces) {
    if (isLoopback(iface.ip)) continue;

    const zone = zones.find((z) => subnetContains(z.subnet, iface.ip));
    if (zone) {
      classified.push({ name: iface.name, ip: iface.ip, role: 'zone', zone: zone.zone });
      continue;
    }
    if (isPubliclyRoutable(iface.ip)) {
      classified.push({ name: iface.name, ip: iface.ip, role: 'external' });
      continue;
    }
    classified.push({ name: iface.name, ip: iface.ip, role: 'alien' });
  }
  return classified;
}

/**
 * Which interface is the firewall's edge.
 *
 * `ambiguous` is a distinct result rather than a silent pick. Before this, the
 * first non-private address in interface order won — so a box with two public
 * addresses had its edge chosen by enumeration order, with no warning and no way
 * to override.
 */
export type ExternalEdge =
  | { kind: 'none' }
  | { kind: 'single'; name: string; ip: string }
  | { kind: 'ambiguous'; candidates: InterfaceClassification[] };

/**
 * The single `external` interface, if there is exactly one — or if the operator
 * designated one among several via the firewall's existing `zone.external.ip`
 * config (no new setting).
 */
export function externalEdge(
  classifications: readonly InterfaceClassification[],
  designatedIp?: string | null,
): ExternalEdge {
  const candidates = classifications.filter((c) => c.role === 'external');
  if (candidates.length === 0) return { kind: 'none' };
  if (candidates.length === 1) {
    return { kind: 'single', name: candidates[0].name, ip: candidates[0].ip };
  }
  const designated = designatedIp ? candidates.find((c) => c.ip === designatedIp) : undefined;
  if (designated) return { kind: 'single', name: designated.name, ip: designated.ip };
  return { kind: 'ambiguous', candidates };
}

/** A reason the converge must refuse. Every one names what it found. */
export interface ClassificationFinding {
  code: 'default-route-off-edge';
  message: string;
}

/**
 * The default route must leave through the configured upstream zone or
 * `external` (design D11).
 *
 * Those are the only two shapes: a firewall that owns its WAN egresses through
 * its own public leg; a downstream firewall egresses via an upstream router on
 * the internal segment. A default route anywhere else means the fleet's egress
 * leaves through a segment celilo cannot describe.
 *
 * This is what replaced self-acknowledging whatever interface happened to carry
 * the default route. Stating the invariant is stronger than working around its
 * absence: under it the default-route interface is in a declared zone by
 * definition, so it can never be `alien`, so enforcement has nothing to sever.
 */
export function defaultRouteFinding(
  classifications: readonly InterfaceClassification[],
  defaultRouteInterface: string | null,
  upstreamZone = 'internal',
): ClassificationFinding | null {
  if (!defaultRouteInterface) {
    return {
      code: 'default-route-off-edge',
      message: `No default route found on this firewall. celilo expects egress through the ${upstreamZone} or external leg.`,
    };
  }
  const iface = classifications.find((c) => c.name === defaultRouteInterface);
  if (!iface) {
    return {
      code: 'default-route-off-edge',
      message: `The default route is on ${defaultRouteInterface}, which holds no address celilo could classify.`,
    };
  }
  if (iface.role === 'external' || (iface.role === 'zone' && iface.zone === upstreamZone)) {
    return null;
  }
  const described = iface.role === 'zone' ? `zone:${iface.zone}` : iface.role;
  const supported = `celilo supports egress only through the external leg (a firewall that owns its WAN) or the configured upstream leg (${upstreamZone}, for a downstream firewall routing out via an upstream router). Egress anywhere else leaves through a segment celilo cannot describe.`;
  return {
    code: 'default-route-off-edge',
    message: `The default route is on ${iface.name} (${iface.ip}), which classified as ${described}. ${supported}`,
  };
}
