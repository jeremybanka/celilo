/**
 * celilo-mgmt discovery helpers.
 *
 * Pure parsers (parseInternalNetwork, parseNameservers, chooseDns) are
 * separated from the IO wrappers so they can be unit-tested without a
 * host — see discovery.test.ts. Per openspec/specs/progressive-zone-disclosure/spec.md,
 * celilo-mgmt discovers the `internal` network + DNS at install rather
 * than relying on hard-coded defaults.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// ── pure parsers ────────────────────────────────────────────────────

export interface InternalNetwork {
  subnet: string;
  gateway: string;
}

/**
 * Parse `ip route` output for the connected subnet + gateway of the
 * interface that carries the default route. Returns null when the
 * default route or its connected (kernel/link) subnet route can't be
 * found.
 */
export function parseInternalNetwork(ipRouteOutput: string): InternalNetwork | null {
  const lines = ipRouteOutput.split('\n').map((l) => l.trim());
  const defaultLine = lines.find((l) => l.startsWith('default '));
  const match = defaultLine?.match(/^default via (\S+) dev (\S+)/);
  if (!match) return null;
  const gateway = match[1];
  const dev = match[2];

  // The kernel/link route for that dev gives the connected subnet CIDR,
  // e.g. "192.168.1.0/24 dev eth0 proto kernel scope link src 192.168.1.50".
  const cidr = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\/\d{1,2}$/;
  const subnetLine = lines.find(
    (l) => l.includes(`dev ${dev}`) && l.includes('proto kernel') && cidr.test(l.split(/\s+/)[0]),
  );
  if (!subnetLine) return null;
  return { subnet: subnetLine.split(/\s+/)[0], gateway };
}

/**
 * Where the management box's OWN discovered network should be recorded.
 *
 * Discovery finds the host's network. Which zone that IS depends on the topology:
 *
 *  - Single-network deployment (the common case): the box sits on the internal
 *    LAN, so the discovered network IS `internal`. First install writes it there.
 *  - Segmented deployment: the box sits on a dedicated control-plane network.
 *    `internal` is then someone else's subnet (the semi-trusted LAN), and the
 *    discovered value belongs under `secure-mgmt`.
 *
 * Issue #300 spotted that discovery "returns the WRONG subnet" for the second
 * case and mitigated it by DISCARDING the value when `internal` was already set.
 * That kept `internal` correct but left celilo blind to its own network — which
 * is exactly what breaks control-plane firewall trust and split-horizon DNS
 * (the resolver has no view for an unrecognized source, so it answers NOERROR
 * with zero records and the name falls through to public DNS). Record it as
 * `secure-mgmt` instead of throwing it away.
 *
 * Never clobbers an already-set value in either zone — discovery remains a
 * first-install fallback, not an override.
 */
export function networkOverrides(
  host: InternalNetwork | null,
  internalAlreadySet: boolean,
  opts: { internalSubnet?: string; secureMgmtAlreadySet?: boolean } = {},
): string[] {
  if (!host) return [];

  if (!internalAlreadySet) {
    // Nothing configured yet: the box's own network is the internal LAN.
    return [
      `network.internal.subnet=${host.subnet}`,
      `network.internal.gateway=${host.gateway}`,
    ];
  }

  // `internal` is already configured. If this box is NOT on it, it lives on a
  // dedicated control-plane network worth recording.
  const onInternal = opts.internalSubnet === undefined || opts.internalSubnet === host.subnet;
  if (onInternal || opts.secureMgmtAlreadySet) return [];

  return [
    `network.secure-mgmt.subnet=${host.subnet}`,
    `network.secure-mgmt.gateway=${host.gateway}`,
  ];
}

export interface DnsServers {
  primary: string;
  fallback: string;
}

/** Extract `nameserver` IPs from resolv.conf-format text. */
export function parseNameservers(resolvConf: string): string[] {
  return resolvConf
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('nameserver '))
    .map((l) => l.split(/\s+/)[1])
    .filter(Boolean);
}

/**
 * Choose primary/fallback from discovered nameservers, dropping loopback
 * stubs (systemd-resolved's 127.0.0.53). Falls back to 1.1.1.1 when the
 * host offers fewer than two real upstreams.
 */
export function chooseDns(nameservers: string[]): DnsServers {
  const upstream = nameservers.filter((ns) => !ns.startsWith('127.') && ns !== '::1');
  return {
    primary: upstream[0] ?? '1.1.1.1',
    fallback: upstream[1] ?? '1.1.1.1',
  };
}

// ── IO wrappers ─────────────────────────────────────────────────────

/**
 * Read the host's real upstream resolvers. Prefers systemd-resolved's
 * upstream file (so we see the real servers, not the 127.0.0.53 stub
 * that /etc/resolv.conf points at on systemd-resolved hosts), falling
 * back to /etc/resolv.conf.
 */
export function discoverDns(): DnsServers {
  const candidates = ['/run/systemd/resolve/resolv.conf', '/etc/resolv.conf'];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    const servers = chooseDns(parseNameservers(readFileSync(path, 'utf-8')));
    // Take the systemd upstream file only if it yielded a real server;
    // /etc/resolv.conf is the last resort and we accept whatever it gives.
    if (servers.primary !== '1.1.1.1' || path === '/etc/resolv.conf') {
      return servers;
    }
  }
  return { primary: '1.1.1.1', fallback: '1.1.1.1' };
}

/** Discover the internal network by parsing `ip route`. */
export function discoverInternalNetwork(): InternalNetwork | null {
  try {
    return parseInternalNetwork(execFileSync('ip', ['route'], { encoding: 'utf-8' }));
  } catch {
    return null;
  }
}

/**
 * Ensure celilo's fleet SSH keypair exists under the celilo state dir and
 * return its public half. Idempotent: a re-deploy reuses the existing key.
 */
export function ensureFleetKey(stateDir: string): string {
  const sshDir = join(stateDir, '.ssh');
  const keyPath = join(sshDir, 'id_ed25519');
  const pubPath = `${keyPath}.pub`;
  if (!existsSync(pubPath)) {
    mkdirSync(sshDir, { recursive: true, mode: 0o700 });
    execFileSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', keyPath, '-C', 'celilo-fleet'], {
      stdio: 'pipe',
    });
  }
  return readFileSync(pubPath, 'utf-8').trim();
}
