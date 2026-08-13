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
