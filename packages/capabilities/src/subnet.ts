/**
 * @celilo/capabilities - IPv4 subnet containment
 *
 * Lives here rather than in celilo's IPAM because module scripts cannot import
 * from the backend — they resolve `@celilo/capabilities` and nothing else — and
 * a second copy in a module is how the two answers drift apart.
 *
 * Deliberately independent of celilo's `parseSubnet`, which rejects anything
 * smaller than a `/24` ("Celilo requires /24 or larger subnets"). That rule is
 * about where celilo may ALLOCATE addresses; it has no business constraining a
 * question as basic as whether one address falls inside a range. A VPN client
 * pool carved out of a client subnet is a `/25`, and asking about it is not an
 * allocation request.
 */

/** A dotted-quad as a 32-bit unsigned number. Throws rather than guessing. */
function toUint32(ip: string): number {
  const octets = ip.split('/')[0].split('.');
  if (octets.length !== 4) throw new Error(`not an IPv4 address: ${ip}`);
  let value = 0;
  for (const text of octets) {
    // Rejects '', '1e2', '0x10' and ' 1', all of which Number.parseInt would
    // take or coerce. An address that parses loosely is an address that
    // compares wrongly.
    if (!/^\d{1,3}$/.test(text)) throw new Error(`not an IPv4 address: ${ip}`);
    const octet = Number(text);
    if (octet > 255) throw new Error(`not an IPv4 address: ${ip}`);
    value = value * 256 + octet;
  }
  return value;
}

/**
 * Is `ipWithMask` inside `subnet`?
 *
 * Both may carry a prefix; the ADDRESS's own prefix is ignored, since the
 * question is where its host address falls. The subnet's prefix is honoured in
 * full, for any length from /0 to /32.
 *
 * ```
 * isInSubnet('10.0.10.50/24', '10.0.10.0/24')      // true
 * isInSubnet('10.255.255.10', '10.255.255.128/25') // false — the /25 half above
 * isInSubnet('172.16.9.5', '172.16.8.0/22')        // true
 * ```
 *
 * This used to compare the first three octets and discard the prefix it had
 * just parsed, which made it right for `/24` and wrong in BOTH directions for
 * anything else (celilo#809): `10.255.255.10` read as inside
 * `10.255.255.128/25`, and `172.16.9.5` read as outside `172.16.8.0/22`. The
 * name never carried that caveat, so every call site inherited it silently.
 */
export function isInSubnet(ipWithMask: string, subnet: string): boolean {
  const [network, prefixText] = subnet.split('/');
  if (prefixText === undefined) throw new Error(`not a CIDR: ${subnet}`);
  if (!/^\d{1,2}$/.test(prefixText)) throw new Error(`not a CIDR: ${subnet}`);
  const prefix = Number(prefixText);
  if (prefix > 32) throw new Error(`not a CIDR: ${subnet}`);

  // `<< 32` is a no-op in JS (the shift count is taken mod 32), so a /0 mask
  // has to be special-cased or it would come out as 0xffffffff and match
  // nothing. `>>> 0` keeps the result unsigned — without it a prefix of 1..32
  // produces a negative number and the comparison inverts above 127.0.0.0.
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (toUint32(ipWithMask) & mask) >>> 0 === (toUint32(network) & mask) >>> 0;
}
