/**
 * Dual-principal enrollment (Slice 1, design D2).
 *
 * `celilo-mcp auth setup` enrolls two principals, both landing on
 * `celilo-api@<server>`, distinguished by SSH key:
 *
 *   celilo-mcp-ro → read-only verbs   → every read tool
 *   celilo-mcp-rw → full (`*`)        → every mutating tool
 *
 * For each: generate a client-side ed25519 keypair (private key never leaves
 * this host), record its path in config, and print the exact `celilo api grant`
 * line the operator runs once on the server. The MCP server *cannot*
 * self-authorize — grants are minted server-side by an operator, like SSH.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { COMMANDS } from '@celilo/core';
import { type Config, loadPartialConfig, saveConfig } from './config';
import { flattenLeaves, isReadOnlyPath, opOf } from './tools-from-registry';

/**
 * Read-only grant set for celilo-mcp-ro: every read-only leaf's authz op, derived
 * from the command registry by the same read/write classifier that routes tools
 * (single source of truth — a read tool routes RO iff RO is granted its op).
 * Deny-by-default on the server means a newer server verb just fails closed
 * (safe). Derived from the bundled registry snapshot; the grant is a one-time
 * operator action, while the live tool *surface* still comes from the server.
 */
export const RO_GRANTS: readonly string[] = [
  ...new Set(
    flattenLeaves(COMMANDS)
      .filter((l) => isReadOnlyPath(l.path))
      .map((l) => opOf(l.path)),
  ),
].sort();

/** Full grant for celilo-mcp-rw. */
export const RW_GRANTS = ['*'] as const;

interface PrincipalSpec {
  name: 'celilo-mcp-ro' | 'celilo-mcp-rw';
  grants: readonly string[];
  configField: 'roKeyPath' | 'rwKeyPath';
}

const PRINCIPALS: PrincipalSpec[] = [
  { name: 'celilo-mcp-ro', grants: RO_GRANTS, configField: 'roKeyPath' },
  { name: 'celilo-mcp-rw', grants: RW_GRANTS, configField: 'rwKeyPath' },
];

/** Result of enrolling one principal — enough to print its grant line. */
export interface EnrolledPrincipal {
  name: string;
  keyPath: string;
  publicKey: string;
  grants: readonly string[];
  /** Whether this run generated the key (false = reused an existing one). */
  generated: boolean;
}

export interface SetupReport {
  principals: EnrolledPrincipal[];
  configPath: string;
}

/** Generate an ed25519 keypair at `keyPath` (no passphrase). Injectable for tests. */
export type KeyGenerator = (keyPath: string, comment: string) => void;

const defaultKeyGen: KeyGenerator = (keyPath, comment) => {
  mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
  const gen = spawnSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-C', comment, '-f', keyPath], {
    encoding: 'utf8',
  });
  if (gen.status !== 0) {
    throw new Error(`ssh-keygen failed: ${gen.stderr?.trim() || `exit ${gen.status}`}`);
  }
};

/**
 * Enroll both principals: generate keys where missing, write their paths into
 * config, and return a report. Does NOT print — the CLI layer formats it.
 */
export function setupAuth(
  opts: {
    keyDir?: string;
    configPath?: string;
    generateKey?: KeyGenerator;
  } = {},
): SetupReport {
  const keyDir = opts.keyDir ?? join(homedir(), '.ssh');
  const generateKey = opts.generateKey ?? defaultKeyGen;

  const existing = loadPartialConfig(opts.configPath);
  const principals: EnrolledPrincipal[] = [];
  const keyFields: Partial<Config> = {};

  for (const spec of PRINCIPALS) {
    const keyPath = join(keyDir, spec.name);
    const generated = !existsSync(keyPath) || !existsSync(`${keyPath}.pub`);
    if (generated) generateKey(keyPath, spec.name);

    principals.push({
      name: spec.name,
      keyPath,
      publicKey: readFileSync(`${keyPath}.pub`, 'utf8').trim(),
      grants: spec.grants,
      generated,
    });
    keyFields[spec.configField] = keyPath;
  }

  // Persist the key paths, preserving the two-item config. server/defaultUser
  // must already be configured — auth setup enriches, it doesn't invent them.
  if (existing.server && existing.defaultUser) {
    saveConfig({ ...(existing as Config), ...keyFields }, opts.configPath);
  }

  return { principals, configPath: opts.configPath ?? '' };
}

/** The exact `celilo api grant` line an operator runs server-side for a principal. */
export function grantLine(p: EnrolledPrincipal): string {
  return `celilo api grant ${p.name} --key ${p.keyPath}.pub --can ${p.grants.join(',')}`;
}

/** Human-readable setup instructions (printed by the CLI). */
export function formatSetupReport(report: SetupReport): string {
  const lines: string[] = [
    'celilo-mcp auth setup — enrolled two principals (private keys stay on this host):',
    '',
  ];
  for (const p of report.principals) {
    lines.push(`  ${p.name}  ${p.generated ? '(new key)' : '(existing key)'}`);
    lines.push(`    private: ${p.keyPath}`);
    lines.push(`    public:  ${p.keyPath}.pub`);
  }
  lines.push(
    '',
    'Run these ONCE on the celilo server to authorize the principals',
    '(the MCP server cannot self-authorize — grants are minted server-side):',
    '',
  );
  for (const p of report.principals) {
    lines.push(`  ${grantLine(p)}`);
  }
  lines.push(
    '',
    'Then install the forced-command line on the server:',
    '  celilo api authorized-keys >> ~celilo-api/.ssh/authorized_keys',
  );
  return lines.join('\n');
}
