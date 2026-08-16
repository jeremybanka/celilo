/**
 * celilo-mgmt discovery helpers.
 *
 * Pure parsers (parseNameservers, chooseDns) are separated from the IO
 * wrappers so they can be unit-tested without a host — see discovery.test.ts.
 *
 * The NETWORK half of this file is gone: celilo discovers the box's own network
 * itself, via `celilo system discover-network`
 * (openspec/changes/networks-are-declared-not-written/specs/network-declaration/spec.md).
 * This module was never choosing a range — it read the kernel's routing table —
 * but it was writing a network definition through the same surface any module
 * could use, and an authority that depends on every caller behaving is not an
 * authority. DNS and the fleet SSH key stay here: neither is a network.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// ── pure parsers ────────────────────────────────────────────────────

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
