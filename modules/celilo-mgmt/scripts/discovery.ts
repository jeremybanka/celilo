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
 * The `network.internal.*` config overrides to write at install. Discovery
 * is a first-install fallback, NOT an override: when the subnet is already
 * set we return nothing so a redeploy preserves the operator's value. This
 * matters because on a management box that lives off the internal network
 * `discoverInternalNetwork()` returns the WRONG subnet (issue #300).
 */
export function networkOverrides(
  internal: InternalNetwork | null,
  internalAlreadySet: boolean,
): string[] {
  if (!internal || internalAlreadySet) return [];
  return [
    `network.internal.subnet=${internal.subnet}`,
    `network.internal.gateway=${internal.gateway}`,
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
