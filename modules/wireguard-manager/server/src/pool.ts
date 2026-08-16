/**
 * Client address allocation, from the pool the VPN provider reserves.
 *
 * WHY THE APP ALLOCATES AND NOT celilo. WireGuard has no DHCP: the server routes
 * by a static key-to-address map it must hold before the client connects, so the
 * address cannot be assigned at connection time. celilo's IPAM deliberately does
 * not cover VPN clients either — it allocates for placement zones and keys its
 * records on a VMID a peer does not have. And the config is handed over the
 * moment the user clicks, so an address that does not exist yet cannot go into a
 * file (design D4/D5).
 *
 * WHY A POOL RATHER THAN ALLOCATE-AND-REJECT. This allocator and the operator's
 * hand cannot see each other. Drawing from the whole subnet and letting the
 * provider reject a collision fails at the WRONG TIME: with immediate download
 * the user already holds a config for that address, so a late rejection produces
 * a file that will never work and no signal until they try it. Splitting the
 * range makes the collision impossible instead of rare.
 */

/** Parsed CIDR as unsigned 32-bit bounds, inclusive. */
interface PoolBounds {
  first: number;
  last: number;
}

function toUint32(ip: string): number {
  const octets = ip.split('/')[0].split('.');
  if (octets.length !== 4) throw new Error(`not an IPv4 address: ${ip}`);
  let value = 0;
  for (const text of octets) {
    if (!/^\d{1,3}$/.test(text)) throw new Error(`not an IPv4 address: ${ip}`);
    const octet = Number(text);
    if (octet > 255) throw new Error(`not an IPv4 address: ${ip}`);
    value = value * 256 + octet;
  }
  return value;
}

function toDotted(value: number): string {
  return [24, 16, 8, 0].map((shift) => (value >>> shift) & 255).join('.');
}

/**
 * The usable range of a pool.
 *
 * The network and broadcast addresses are excluded for prefixes that have them.
 * A `/31` and a `/32` do not — there is no broadcast address in a two-address
 * point-to-point range — so excluding them there would leave nothing allocatable
 * at all, which reads as "pool exhausted" on a pool that was merely small.
 */
export function poolBounds(cidr: string): PoolBounds {
  const [network, prefixText] = cidr.split('/');
  if (prefixText === undefined || !/^\d{1,2}$/.test(prefixText)) {
    throw new Error(`client_pool is not a CIDR: ${cidr}`);
  }
  const prefix = Number(prefixText);
  if (prefix > 32) throw new Error(`client_pool is not a CIDR: ${cidr}`);

  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const base = (toUint32(network) & mask) >>> 0;
  const size = prefix === 0 ? 0x100000000 : 2 ** (32 - prefix);
  if (size <= 2) return { first: base, last: base + size - 1 };
  return { first: base + 1, last: base + size - 2 };
}

/**
 * The lowest address in the pool that nothing holds.
 *
 * LOWEST rather than next-after-the-highest, so a revoked address is reused
 * rather than the pool creeping toward exhaustion while most of it sits free.
 * `taken` is the whole set the caller knows about — live devices AND tombstoned
 * ones whose registration the provider has not yet dropped, because reissuing an
 * address the tunnel still routes to a revoked key would hand the new holder a
 * peer that cannot connect and the old one a route that still works.
 */
export function allocateAddress(cidr: string, taken: Iterable<string>): string {
  const { first, last } = poolBounds(cidr);
  const used = new Set<number>();
  for (const address of taken) {
    // A caller's list may hold addresses outside this pool (an operator-declared
    // peer, or a pool that was narrowed after the fact). They are not ours to
    // allocate and not ours to complain about — they simply cannot collide.
    try {
      used.add(toUint32(address));
    } catch {
      // Not an address at all; the same reasoning applies.
    }
  }

  for (let candidate = first; candidate <= last; candidate++) {
    if (!used.has(candidate)) return toDotted(candidate);
  }

  throw new Error(
    `client_pool ${cidr} is full: every address between ${toDotted(first)} and ${toDotted(last)} is allocated. Widen the pool with \`celilo module config set wireguard client_pool <cidr>\`, remembering it must stay clear of the addresses declared by hand in \`peers\`.`,
  );
}

/** Is this address inside the pool? Used to refuse state the app did not issue. */
export function isInPool(address: string, cidr: string): boolean {
  const { first, last } = poolBounds(cidr);
  let value: number;
  try {
    value = toUint32(address);
  } catch {
    return false;
  }
  return value >= first && value <= last;
}
