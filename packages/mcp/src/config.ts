/**
 * celilo-mcp configuration (Slice 1, design D1/D2).
 *
 * D1: exactly two operator-facing settings — `server` (host/IP or an
 * ~/.ssh/config alias) and `defaultUser` — which map onto the remote API dest
 * `<defaultUser>@<server>`. Anything richer (port, IdentityFile, ProxyJump)
 * lives once in ~/.ssh/config; no third setting is ever needed.
 *
 * D2 adds two derived paths written by `auth setup`: the RO and RW private-key
 * files. They are config, not operator input — the keys never leave this host.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';

export const ConfigSchema = z
  .object({
    /** Remote host/IP, or an ~/.ssh/config `Host` alias. */
    server: z.string().min(1),
    /** Default landing user for the remote API (dest = `<defaultUser>@<server>`). */
    defaultUser: z.string().min(1),
    /** Private key enrolled for the read-only principal (set by `auth setup`). */
    roKeyPath: z.string().optional(),
    /** Private key enrolled for the read-write principal (set by `auth setup`). */
    rwKeyPath: z.string().optional(),
  })
  .strict();

export type Config = z.infer<typeof ConfigSchema>;

/** Config file path: `$CELILO_MCP_CONFIG` or `~/.config/celilo-mcp/config.json`. */
export function configPath(): string {
  return (
    process.env.CELILO_MCP_CONFIG ?? join(homedir(), '.config', 'celilo-mcp', 'config.json')
  );
}

/** Config items provided via environment variables (env wins over the file). */
export function envOverrides(): Partial<Config> {
  return {
    ...pick('server', process.env.CELILO_MCP_SERVER),
    ...pick('defaultUser', process.env.CELILO_MCP_USER),
    ...pick('roKeyPath', process.env.CELILO_MCP_RO_KEY),
    ...pick('rwKeyPath', process.env.CELILO_MCP_RW_KEY),
  };
}

/**
 * Load config, layering env overrides on top of the config file. Env wins so an
 * operator can point at a different server without editing the file. Throws (via
 * Zod) if the result isn't a valid two-item config — fail fast, Rule 4.2.
 */
export function loadConfig(path: string = configPath()): Config {
  return ConfigSchema.parse({ ...loadPartialConfig(path), ...envOverrides() });
}

/**
 * Resolve the config so far without failing when it is incomplete — file plus
 * env overrides. Used by `auth setup`, which enriches and writes it.
 */
export function loadPartialConfig(path: string = configPath()): Partial<Config> {
  const fromFile = existsSync(path)
    ? (JSON.parse(readFileSync(path, 'utf8')) as Partial<Config>)
    : {};
  return { ...fromFile, ...envOverrides() };
}

/** Persist config, creating the parent directory. */
export function saveConfig(config: Config, path: string = configPath()): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}

/** The remote API dest string for this config. */
export function remoteDest(config: Config): string {
  return `${config.defaultUser}@${config.server}`;
}

function pick(key: string, value: string | undefined): Record<string, string> {
  return value ? { [key]: value } : {};
}
