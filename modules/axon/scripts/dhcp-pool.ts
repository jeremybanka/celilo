/**
 * DHCP address-pool bounds — parsing and validation.
 *
 * Pure functions, no I/O, so `validate_config` can reject a bad pool before a
 * deploy touches the router and `on_install` can apply the same rules it was
 * validated under.
 *
 * ## Why the operator sets these at all
 *
 * The Q1000K ships handing out the whole subnet (`.2`–`.254` as found on live
 * hardware). celilo's IPAM allocates addresses on that same subnet — the
 * DNS-ingress IP that `internal` clients use to reach the resolver is one — and
 * IPAM has no idea the router's DHCP server exists. Nothing stops the router
 * leasing an address IPAM has already handed to infrastructure, and the failure
 * that produces is not subtle: a laptop is issued the resolver's ingress
 * address and internal DNS stops working for the whole network.
 *
 * Bounding the pool below the range IPAM draws from removes the overlap by
 * construction. It is the operator's call where that line sits, because it is
 * their subnet and their device count, which is why this is config rather than
 * something derived.
 *
 * ## What is NOT checked here
 *
 * Overlap with actual IPAM allocations. A module hook cannot read celilo's
 * database (modules never import from the backend), so it cannot enumerate
 * them. Keeping IPAM out of the pool is currently the operator's job, with
 * `celilo ipam ip-exclude` as the enforcement tool. Teaching IPAM to read the
 * pool bounds off the dhcp_server capability is the real fix and is tracked
 * separately.
 */

/** A validated pool, as the router wants it. */
export interface DhcpPool {
  start: string;
  end: string;
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** Dotted-quad to a comparable integer, or null if it is not a valid address. */
export function ipToNumber(ip: string): number | null {
  const match = IPV4.exec(ip.trim());
  if (!match) return null;

  const octets = match.slice(1, 5).map(Number);
  if (octets.some((o) => o > 255)) return null;

  // Shift arithmetic goes negative on the top octet (1 << 31), so multiply.
  return octets[0] * 2 ** 24 + octets[1] * 2 ** 16 + octets[2] * 2 ** 8 + octets[3];
}

/** True when `ip` is in the same /24 as `other`. */
function sameSlash24(ip: number, other: number): boolean {
  return Math.floor(ip / 256) === Math.floor(other / 256);
}

/**
 * Validate a configured pool against the router's own address.
 *
 * Returns the pool when both bounds are set and coherent, `null` when neither
 * is set (the supported way to leave the router's pool alone), and throws with
 * an actionable message otherwise.
 */
export function resolveDhcpPool(
  start: string | undefined,
  end: string | undefined,
  routerIp: string,
): DhcpPool | null {
  const hasStart = Boolean(start?.trim());
  const hasEnd = Boolean(end?.trim());

  if (!hasStart && !hasEnd) return null;
  if (hasStart !== hasEnd) {
    throw new Error(
      'dhcp_pool_start and dhcp_pool_end must be set together — set both to bound the ' +
        "router's DHCP pool, or neither to leave it as the router has it.",
    );
  }

  const startIp = start as string;
  const endIp = end as string;

  const startNum = ipToNumber(startIp);
  if (startNum === null) throw new Error(`dhcp_pool_start is not a valid IPv4 address: ${startIp}`);

  const endNum = ipToNumber(endIp);
  if (endNum === null) throw new Error(`dhcp_pool_end is not a valid IPv4 address: ${endIp}`);

  const routerNum = ipToNumber(routerIp);
  if (routerNum === null) throw new Error(`router_ip is not a valid IPv4 address: ${routerIp}`);

  if (startNum > endNum) {
    throw new Error(`dhcp_pool_start (${startIp}) is above dhcp_pool_end (${endIp})`);
  }

  if (!sameSlash24(startNum, routerNum) || !sameSlash24(endNum, routerNum)) {
    throw new Error(
      `The DHCP pool ${startIp}-${endIp} is not on the router's subnet (router_ip is ${routerIp}). The router can only lease addresses from the network it serves.`,
    );
  }

  // A pool spanning the router's own address lets it lease the gateway to a
  // client, which takes the network down rather than degrading it.
  if (routerNum >= startNum && routerNum <= endNum) {
    throw new Error(
      `The DHCP pool ${startIp}-${endIp} contains the router's own address (${routerIp}). ` +
        `Start the pool above it, e.g. ${startIp === routerIp ? 'the next address up' : startIp}.`,
    );
  }

  return { start: startIp, end: endIp };
}
