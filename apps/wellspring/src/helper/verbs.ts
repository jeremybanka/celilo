import { existsSync } from 'node:fs';

/**
 * The helper's closed verb set, and the validation every argument passes.
 *
 * **This file is the security boundary.** The `sudoers` entry names the helper
 * path with no arguments and no wildcards, which means every restriction on
 * what can be done as root lives here. Argument wildcards in `sudoers` are
 * routinely bypassable, so there are none; instead the helper is small,
 * shell-free, and validates twice — against a strict pattern AND against live
 * system state.
 *
 * Validating against a pattern alone is not enough. `^[A-Za-z0-9 -]+$` happily
 * accepts a service that does not exist, and a verb that acts on a
 * non-existent service is a verb whose behaviour nobody has reasoned about.
 * Both checks, or neither.
 *
 * Everything here is PURE except the `live` lookups, which are injected — so
 * the negative tests can drive every rejection path without a macOS.
 */

/**
 * Where `wg`/`wg-quick` may live. A FIXED ALLOWLIST, resolved by existence.
 *
 * Deliberately not configurable and deliberately not a $PATH lookup: this
 * process runs as root, so a path that anything else can influence would let
 * that thing choose what root executes. Two entries, both package-manager
 * prefixes, chosen by which one is actually present (Apple Silicon Homebrew
 * uses /opt/homebrew; Intel uses /usr/local).
 */
const WG_BIN_CANDIDATES = ['/opt/homebrew/bin', '/usr/local/bin'] as const;

function resolveWgBinary(name: 'wg' | 'wg-quick'): string {
  for (const dir of WG_BIN_CANDIDATES) {
    const candidate = `${dir}/${name}`;
    if (existsSync(candidate)) return candidate;
  }
  // Absent: return the first candidate so the failure is a clean "no such
  // file" from execve rather than a $PATH lookup that could find anything.
  return `${WG_BIN_CANDIDATES[0]}/${name}`;
}

/** The complete verb set. Adding to it is a security review, not a change. */
export const VERBS = ['dns-set', 'vpn-up', 'vpn-down', 'pf-show', 'wg-show'] as const;
export type Verb = (typeof VERBS)[number];

export function isVerb(candidate: string): candidate is Verb {
  return (VERBS as readonly string[]).includes(candidate);
}

/**
 * Live system state the helper validates against. Injected so every rejection
 * path is testable, and so the helper never shells out to discover it.
 */
export interface LiveState {
  /** Network service names as `networksetup` currently reports them. */
  services: readonly string[];
  /** Tunnel names that have a config file in the wg-quick config directory. */
  tunnels: readonly string[];
}

export type Validation = { ok: true; argv: string[] } | { ok: false; reason: string };

const reject = (reason: string): Validation => ({ ok: false, reason });

/**
 * A network service name. macOS allows spaces ("Belkin USB-C LAN"), so the
 * pattern cannot be as tight as one would like — which is precisely why the
 * live-state check below is not optional.
 */
const SERVICE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,62}$/;

/** A wg-quick interface name: what `wg-quick` itself accepts, no more. */
const TUNNEL_PATTERN = /^[a-zA-Z0-9_=+.-]{1,15}$/;

/** A bare IPv4 or IPv6 literal. Never a hostname — that would be a lookup. */
const ADDRESS_PATTERN = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9A-Fa-f:]{2,45})$/;

function isAddressLiteral(value: string): boolean {
  if (!ADDRESS_PATTERN.test(value)) return false;
  if (value.includes('.')) {
    return value.split('.').every((octet) => Number(octet) >= 0 && Number(octet) <= 255);
  }
  return value.includes(':');
}

/**
 * PURE — validate a verb invocation and return the exact argv to `execve`.
 *
 * The returned argv is constructed here, never assembled from the caller's
 * input by concatenation. There is no string to escape and therefore no
 * escaping bug.
 */
export function validate(verb: string, args: readonly string[], live: LiveState): Validation {
  if (!isVerb(verb)) return reject(`unknown verb: ${verb}`);

  switch (verb) {
    case 'dns-set': {
      const [service, ...addresses] = args;
      if (service === undefined) return reject('dns-set requires a service');
      if (!SERVICE_PATTERN.test(service)) return reject('service name failed validation');
      if (!live.services.includes(service)) {
        return reject(`no such network service: ${service}`);
      }
      if (addresses.length === 0) return reject('dns-set requires addresses, or Empty');
      // `Empty` is networksetup's own sentinel for "revert to DHCP". It is the
      // ONLY non-literal accepted, and only on its own.
      if (addresses.length === 1 && addresses[0] === 'Empty') {
        return { ok: true, argv: ['/usr/sbin/networksetup', '-setdnsservers', service, 'Empty'] };
      }
      for (const address of addresses) {
        if (!isAddressLiteral(address)) {
          return reject(`not an address literal: ${address}`);
        }
      }
      return {
        ok: true,
        argv: ['/usr/sbin/networksetup', '-setdnsservers', service, ...addresses],
      };
    }

    case 'vpn-up':
    case 'vpn-down': {
      const [tunnel, ...rest] = args;
      if (tunnel === undefined) return reject(`${verb} requires a tunnel name`);
      if (rest.length > 0) return reject(`${verb} takes exactly one argument`);
      if (!TUNNEL_PATTERN.test(tunnel)) return reject('tunnel name failed validation');
      if (!live.tunnels.includes(tunnel)) {
        return reject(`no such tunnel configuration: ${tunnel}`);
      }
      return {
        ok: true,
        argv: [resolveWgBinary('wg-quick'), verb === 'vpn-up' ? 'up' : 'down', tunnel],
      };
    }

    case 'pf-show': {
      if (args.length > 0) return reject('pf-show takes no arguments');
      // READ-ONLY, deliberately. `-f` loads an arbitrary ruleset, which is
      // passwordless root by another name; `-e`/`-d`/flush are absent for the
      // same reason. Arbitrary root-level firewall control is not a reasonable
      // price for a button pressed twice a year — those remediations print.
      return { ok: true, argv: ['/sbin/pfctl', '-si', '-sr'] };
    }

    case 'wg-show': {
      if (args.length > 0) return reject('wg-show takes no arguments');
      // Added after the migration proved that handshake age and byte counters —
      // the entire reason for moving off the GUI app — are root-only. Read-only.
      return { ok: true, argv: [resolveWgBinary('wg'), 'show'] };
    }
  }
}

/** PURE — verbs that only read. Used to keep the mutating set honest. */
export const READ_ONLY_VERBS: readonly Verb[] = ['pf-show', 'wg-show'];

/** PURE — true if this verb changes system state. */
export function mutates(verb: Verb): boolean {
  return !READ_ONLY_VERBS.includes(verb);
}
