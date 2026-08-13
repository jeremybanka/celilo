/**
 * Pure helpers for composing iptables commands and parsing iptables /
 * `ip addr` output. Extracted from firewall-functions.ts so the logic
 * can be tested without invoking the real SSH/iptables pipeline.
 */

import { isPubliclyRoutable, subnetContains } from '@celilo/capabilities';

// `subnetContains` is re-exported, not reimplemented. Three copies of "is this
// IP inside this CIDR" existed and disagreed — the backend's mis-handled `/0`.
// There is now one, in @celilo/capabilities; this keeps the name the renderer
// already imports pointing at it (design D10).
export { subnetContains };

export type Protocol = 'TCP' | 'UDP';
export type PortOrRange = number | { start: number; end: number };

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

/**
 * The first PUBLICLY ROUTABLE interface in `ip -o addr show scope global` output.
 *
 * A selector over `@celilo/capabilities`, with no range logic of its own. It
 * used to carry a private copy — `isInternalIp` — which answered a different
 * question from the backend's classifier and disagreed with it. One word,
 * `external`, meant "the WAN edge" here and "no zone matched" there, so the same
 * firewall got two answers and neither errored (design D1).
 *
 * The behaviour change worth naming: `isInternalIp` deliberately treated RFC
 * 6598 carrier-grade NAT as PUBLIC, because the e2e simulator's internet edge
 * lived in that range. `isPubliclyRoutable` does not, so a carrier address is
 * never selected as the edge. That address belongs to the carrier and is shared
 * with other subscribers — returning it from `exposeService` publishes an
 * address that is not the operator's, and split-horizon DNS keeps every in-fleet
 * check green while it is wrong (#626's shape).
 */
export function parseExternalInterface(output: string): { name: string; ip: string } | null {
  for (const line of output.split('\n')) {
    const match = line.match(/^\d+:\s+(\S+)\s+inet\s+(\d+\.\d+\.\d+\.\d+)/);
    if (!match) continue;
    const [, iface, ip] = match;
    if (!isPubliclyRoutable(ip)) continue;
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
