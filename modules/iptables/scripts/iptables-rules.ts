/**
 * Pure helpers for composing iptables commands and parsing iptables /
 * `ip addr` output. Extracted from firewall-functions.ts so the logic
 * can be tested without invoking the real SSH/iptables pipeline.
 */

export type Protocol = 'TCP' | 'UDP';
export type PortOrRange = number | { start: number; end: number };

/**
 * Is this a private (non-routable) address?
 *
 * Classified by RFC1918 + loopback + link-local rather than a list of literal
 * zone prefixes. The previous list enumerated the *expected* zone subnets
 * ('10.0.10.', '10.0.20.', '10.0.30.', …), which meant any private network it
 * hadn't been told about was treated as PUBLIC. When celilo's control plane got
 * its own network, the firewall picked that interface as its WAN edge and
 * published an RFC1918 address as the service's public address — a private
 * address escaping into public DNS.
 *
 * Subnets are operator config, so a literal pinned to a zone role is always a
 * latent bug (CLAUDE.md: "Never pin a literal address to a zone role"). What
 * makes an address non-public is the RFC, not celilo's zone layout.
 *
 * Note 100.64.0.0/10 (CGNAT) is deliberately NOT private here: it is routable
 * from the firewall's perspective and the e2e simulator uses it for the public
 * internet edge.
 */
export function isInternalIp(ip: string): boolean {
  const octets = ip.split('.').map(Number);
  if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
    return false;
  }
  const [a, b] = octets;
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local
  return false;
}

/**
 * Validate that `n` is an integer in the valid TCP/UDP port range. Throws
 * with the offending value so the caller can debug; never returns false
 * silently. The validation here exists because the TypeScript signature
 * (`PortOrRange[]`) is erased at runtime, and the iptables capability is
 * a hook-API entrypoint called by other modules that may have passed
 * stringly-typed config through (see commit-C — config type fidelity).
 */
function assertPort(n: unknown, context: string): number {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(`Invalid port ${context}: ${JSON.stringify(n)} — must be an integer 1-65535`);
  }
  return n;
}

export function flattenPorts(ports: PortOrRange[]): number[] {
  const result: number[] = [];
  for (const p of ports) {
    if (typeof p === 'number') {
      result.push(assertPort(p, 'value'));
    } else if (p !== null && typeof p === 'object' && 'start' in p && 'end' in p) {
      const start = assertPort((p as { start: unknown }).start, 'range.start');
      const end = assertPort((p as { end: unknown }).end, 'range.end');
      if (start > end) {
        throw new Error(`Invalid port range: start ${start} > end ${end}`);
      }
      for (let i = start; i <= end; i++) result.push(i);
    } else {
      // Anything else — a string, null, undefined, a wrong-shape object —
      // is a caller bug. Previous behavior silently returned [] which
      // made `firewall.exposeService` "succeed" without installing any
      // DNAT rules. See v2 commit history for the forgejo SSH:2222 case
      // that surfaced this.
      throw new Error(`Invalid port spec: ${JSON.stringify(p)} — expected number or {start, end}`);
    }
  }
  return result;
}

/** Parse the first non-internal interface from `ip -o addr show scope global` output. */
export function parseExternalInterface(output: string): { name: string; ip: string } | null {
  for (const line of output.split('\n')) {
    const match = line.match(/^\d+:\s+(\S+)\s+inet\s+(\d+\.\d+\.\d+\.\d+)/);
    if (!match) continue;
    const [, iface, ip] = match;
    if (isInternalIp(ip)) continue;
    return { name: iface, ip };
  }
  return null;
}

export interface DnatRuleOpts {
  natIp: string;
  externalIface?: string;
  externalIp?: string;
  protocol: Protocol;
  port: number;
  destIp: string;
  destPort?: number;
}

/**
 * Build the -t nat -A PREROUTING ... DNAT argument string passed to iptables.
 * If `externalIface` is provided, also restricts to that interface (for the
 * direct-external-access path).
 */
export function buildDnatArgs(opts: DnatRuleOpts): string {
  const destPort = opts.destPort ?? opts.port;
  const proto = opts.protocol.toLowerCase();

  const parts = ['-t nat', '-A PREROUTING'];
  if (opts.externalIface) parts.push(`-i ${opts.externalIface}`);
  parts.push(`-d ${opts.externalIp ?? opts.natIp}`);
  parts.push(`-p ${proto}`);
  parts.push(`--dport ${opts.port}`);
  parts.push('-j DNAT');
  parts.push(`--to-destination ${opts.destIp}:${destPort}`);

  return parts.join(' ');
}

export interface ForwardRuleOpts {
  protocol: Protocol;
  port: number;
  destIp: string;
}

export function buildForwardArgs(opts: ForwardRuleOpts): string {
  const proto = opts.protocol.toLowerCase();
  return `-A FORWARD -d ${opts.destIp} -p ${proto} --dport ${opts.port} -j ACCEPT`;
}

/** Convert an `-A` rule to the matching `-C` (check) form. */
export function toCheckArgs(addArgs: string): string {
  return addArgs.replace('-A ', '-C ');
}

/** Convert an `-A` rule to the matching `-D` (delete) form. */
export function toDeleteArgs(addArgs: string): string {
  return addArgs.replace('-A ', '-D ');
}

/**
 * Parse `iptables -t nat -L PREROUTING -n --line-numbers` output into
 * exposed-service records. Handles the standard single-line format:
 *
 *   1   DNAT   tcp  --  0.0.0.0/0   192.168.0.253   tcp dpt:80 to:10.0.10.10:80
 */
export interface ParsedDnatRule {
  externalPort: number;
  internalIp: string;
  internalPort: number;
  protocol: string;
  description: string;
}

export function parseDnatRules(output: string): ParsedDnatRule[] {
  const rules: ParsedDnatRule[] = [];
  for (const line of output.split('\n')) {
    const match = line.match(/DNAT\s+(\w+)\s+--\s+\S+\s+(\S+)\s+\w+\s+dpt:(\d+)\s+to:(\S+):(\d+)/);
    if (!match) continue;
    rules.push({
      externalPort: Number.parseInt(match[3], 10),
      internalIp: match[4],
      internalPort: Number.parseInt(match[5], 10),
      protocol: match[1].toUpperCase(),
      description: `DNAT ${match[2]}:${match[3]} → ${match[4]}:${match[5]}`,
    });
  }
  return rules;
}

/**
 * The IPv4 address carried by a named interface, from `ip -o addr show scope
 * global` output. Returns null when the interface has no global address.
 *
 * Read off the box rather than declared in config: the network a firewall
 * egresses through is a fact about its routing table, and a configured copy of
 * a fact is a copy that can be wrong.
 */
export function parseInterfaceAddress(output: string, iface: string): string | null {
  for (const line of output.split('\n')) {
    const match = line.match(/^\d+:\s+(\S+)\s+inet\s+(\d+\.\d+\.\d+\.\d+)/);
    if (match && match[1] === iface) return match[2];
  }
  return null;
}

/**
 * Is `ip` inside `cidr`? Enough IPv4 containment for deciding which known subnet
 * an interface sits in — no library, and deliberately strict about malformed
 * input rather than guessing.
 */
export function subnetContains(cidr: string, ip: string): boolean {
  const [network, bitsRaw] = cidr.split('/');
  const bits = Number(bitsRaw);
  if (!network || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const toInt = (addr: string): number | null => {
    const octets = addr.split('.').map(Number);
    if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
      return null;
    }
    return ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;
  };
  const net = toInt(network);
  const addr = toInt(ip);
  if (net === null || addr === null) return false;
  // `/0` would shift by 32, which is a no-op in JS — mask it explicitly.
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (net & mask) === (addr & mask);
}

/** Parse the interface name from `ip -o addr show to <ip>/32` output. */
export function parseInterfaceFromAddrShow(output: string): string | null {
  const match = output.match(/^\d+:\s+(\S+)/);
  return match?.[1] ?? null;
}

/**
 * Parse the egress (internet-bound) interface from `ip route show default`:
 *   default via 10.0.20.1 dev eth0 ...
 * On a leaf firewall this is the external interface; on a downstream firewall
 * (no public interface of its own) it's the uplink toward the upstream firewall.
 * Either way it's where internet-bound traffic exits — the interface the
 * default-DROP FORWARD egress allow keys on.
 */
export function parseDefaultRouteIface(output: string): string | null {
  const match = output.match(/\bdev\s+(\S+)/);
  return match?.[1] ?? null;
}
