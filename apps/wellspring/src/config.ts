/**
 * Everything that is about YOUR network rather than about networks.
 *
 * The audit that produced this file found exactly one value that was truly
 * operator-specific — the celilo endpoint — and a handful that were merely
 * opinionated defaults (which public host to probe, how long to wait). Both
 * belong here: the first because it is wrong for everyone else, the second
 * because "reasonable default" and "correct for this network" are different
 * claims and only the operator can make the second.
 *
 * **What is deliberately NOT configurable: the helper's binary paths.** A
 * config-controlled path in a program that runs as root would let anyone who
 * can write the config choose what root executes — the entire vulnerability
 * the closed verb set exists to prevent. Those are resolved from a fixed
 * allowlist by existence, never from input.
 *
 * Validation is per-field and non-fatal: a bad value falls back to the default
 * AND is reported. A diagnostic that refuses to start because its config is
 * malformed has failed at the one moment it was needed, but silently ignoring
 * a value the operator deliberately set is worse than either.
 */

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { TransitTarget } from './rungs/path';

export interface WellspringConfig {
  /** `user@host` for celilo's remote API. The one truly site-specific value. */
  celiloEndpoint: string;
  /** A name any resolver should be able to answer, for the resolution rung. */
  probeName: string;
  /** Off-net targets. At least one should be addressed by NAME, at least one by IP. */
  transitTargets: TransitTarget[];
  /** Captive-portal probe, and the body text that means "not intercepted". */
  captiveUrl: string;
  captiveExpect: string;
  /** Where the overlay rung asks what address the world sees. */
  egressUrl: string;
  /** HTTPS destinations whose TLS chain the app rung verifies. */
  tlsDestinations: string[];
  /** Total run budget, ms. Every probe timeout is clamped to what remains. */
  runBudgetMs: number;
  /** How long a fault must persist before it is actionable, ms. */
  graceWindowMs: number;
  /** A handshake older than this means the tunnel is not carrying traffic, s. */
  staleHandshakeSec: number;
}

export const DEFAULTS: WellspringConfig = {
  celiloEndpoint: 'celilo-api@celilo-mgr',
  probeName: 'example.com',
  transitTargets: [
    { host: '1.1.1.1', port: 443, label: 'a public resolver', url: 'https://1.1.1.1/' },
    { host: '8.8.8.8', port: 443, label: 'a second public resolver', url: 'https://8.8.8.8/' },
    {
      host: 'example.com',
      port: 443,
      label: 'a well-known host by name',
      url: 'https://example.com/',
    },
  ],
  captiveUrl: 'http://captive.apple.com/hotspot-detect.html',
  captiveExpect: 'Success',
  egressUrl: 'https://api.ipify.org',
  tlsDestinations: ['https://example.com'],
  runBudgetMs: 30_000,
  graceWindowMs: 30_000,
  staleHandshakeSec: 300,
};

export function defaultConfigPath(): string {
  return join(homedir(), '.config', 'wellspring', 'config.json');
}

export interface LoadedConfig {
  config: WellspringConfig;
  /** Fields that were present but unusable, and why. Reported, never silent. */
  problems: string[];
  /** Whether a config file was found at all. */
  found: boolean;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPositiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isTransitTarget(value: unknown): value is TransitTarget {
  if (typeof value !== 'object' || value === null) return false;
  const t = value as Record<string, unknown>;
  return (
    isNonEmptyString(t.host) &&
    isPositiveNumber(t.port) &&
    isNonEmptyString(t.url) &&
    isNonEmptyString(t.label)
  );
}

/**
 * PURE — merge a parsed object over the defaults, field by field.
 *
 * Each field is validated on its own, so one bad value does not discard the
 * rest of a config the operator wrote deliberately.
 */
export function mergeConfig(raw: unknown): { config: WellspringConfig; problems: string[] } {
  const config: WellspringConfig = { ...DEFAULTS, transitTargets: [...DEFAULTS.transitTargets] };
  const problems: string[] = [];
  if (typeof raw !== 'object' || raw === null) {
    return { config, problems: ['config is not an object; using defaults'] };
  }
  const input = raw as Record<string, unknown>;

  const strings = [
    'celiloEndpoint',
    'probeName',
    'captiveUrl',
    'captiveExpect',
    'egressUrl',
  ] as const;
  for (const field of strings) {
    if (input[field] === undefined) continue;
    if (isNonEmptyString(input[field])) config[field] = input[field];
    else problems.push(`${field} must be a non-empty string; kept the default`);
  }

  const numbers = ['runBudgetMs', 'graceWindowMs', 'staleHandshakeSec'] as const;
  for (const field of numbers) {
    if (input[field] === undefined) continue;
    if (isPositiveNumber(input[field])) config[field] = input[field];
    else problems.push(`${field} must be a positive number; kept the default`);
  }

  if (input.tlsDestinations !== undefined) {
    if (Array.isArray(input.tlsDestinations) && input.tlsDestinations.every(isNonEmptyString)) {
      config.tlsDestinations = input.tlsDestinations;
    } else {
      problems.push('tlsDestinations must be an array of URLs; kept the default');
    }
  }

  if (input.transitTargets !== undefined) {
    if (Array.isArray(input.transitTargets) && input.transitTargets.every(isTransitTarget)) {
      if (input.transitTargets.length === 0) {
        problems.push(
          'transitTargets was empty; kept the default (a rung with no target is blind)',
        );
      } else {
        config.transitTargets = input.transitTargets;
      }
    } else {
      problems.push('transitTargets must be [{host, port, url, label}]; kept the default');
    }
  }

  // Unknown keys are named rather than ignored: the usual cause is a typo in a
  // field the operator believes is taking effect.
  const known = new Set<string>(Object.keys(DEFAULTS));
  for (const key of Object.keys(input)) {
    if (!known.has(key)) problems.push(`unknown setting "${key}" (ignored — typo?)`);
  }

  return { config, problems };
}

/** I/O — read and validate. Never throws; an unreadable config is defaults. */
export function loadConfig(path: string = defaultConfigPath()): LoadedConfig {
  let text: string;
  try {
    text = readFileSync(path, 'utf-8');
  } catch {
    return { config: DEFAULTS, problems: [], found: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      config: DEFAULTS,
      problems: [`${path} is not valid JSON (${String(error)}); using defaults`],
      found: true,
    };
  }
  const { config, problems } = mergeConfig(parsed);
  return { config, problems, found: true };
}
