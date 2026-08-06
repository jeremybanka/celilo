/**
 * Live fetch of the server's command registry + configured state (Slice 2, D3).
 *
 * The MCP server never compiles in a copy of celilo's command surface — it
 * fetches it from the connected server at runtime, so it mirrors whatever
 * version celilo-mgr runs (requirement 4, "100% of the API, always current").
 * Two reads, both over the RO principal:
 *
 *  - `commands --json` → the command registry (`CommandDef[]`) → the tool surface.
 *  - `service list --json` → configured providers → auto-detect group gating.
 *
 * Both come back as captured `log` output from the round trip; we parse + Zod-
 * validate at the boundary (Rule 3.7 — data from outside the system).
 */

import type { CommandDef, RemoteTransport } from '@celilo/core';
import { z } from 'zod';
import { type Config, remoteDest } from './config';
import { runRemoteCapture } from './transport';

/** Zod mirror of `@celilo/core`'s `CommandDef` (lazy — recursive subcommands). */
const FlagDefSchema = z.object({
  name: z.string(),
  description: z.string(),
  takesValue: z.boolean(),
  valueHint: z.string().optional(),
});

const ArgDefSchema = z.object({
  name: z.string(),
  description: z.string(),
  variadic: z.boolean().optional(),
  completion: z.string().optional(),
});

const CommandDefSchema: z.ZodType<CommandDef> = z.lazy(() =>
  z.object({
    name: z.string(),
    description: z.string(),
    subcommands: z.array(CommandDefSchema).optional(),
    args: z.array(ArgDefSchema).optional(),
    flags: z.array(FlagDefSchema).optional(),
  }),
);

const RegistrySchema = z.array(CommandDefSchema);

/** One configured container service, as `service list --json` emits it. */
const ServiceSchema = z.object({
  serviceId: z.string(),
  name: z.string(),
  provider: z.string(),
  zones: z.array(z.string()),
  verified: z.boolean().optional(),
});
const ServiceListSchema = z.array(ServiceSchema);

/** The server's configured state that gates which tool groups surface (D3). */
export interface FleetState {
  /** Distinct provider names of configured container services (e.g. `proxmox`). */
  providers: string[];
}

export type FetchOpts = { openTransport?: (dest: string) => RemoteTransport };

/** Run a read verb over the RO principal and return its captured JSON output. */
async function readJson(config: Config, argv: string[], opts: FetchOpts): Promise<unknown> {
  if (!config.roKeyPath) {
    throw new Error(
      'No read-only key configured. Run `celilo-mcp auth setup` and grant celilo-mcp-ro on the server.',
    );
  }
  const result = await runRemoteCapture(remoteDest(config), argv, config.roKeyPath, opts);
  if (!result.success) {
    throw new Error(
      `\`celilo ${argv.join(' ')}\` failed (exit ${result.exitCode}): ${result.output}`,
    );
  }
  return JSON.parse(result.output);
}

/** Fetch the live command registry from the connected server. */
export async function fetchRegistry(config: Config, opts: FetchOpts = {}): Promise<CommandDef[]> {
  return RegistrySchema.parse(await readJson(config, ['commands', '--json'], opts));
}

/** Fetch the configured providers that gate auto-detected tool groups. */
export async function fetchFleetState(config: Config, opts: FetchOpts = {}): Promise<FleetState> {
  const services = ServiceListSchema.parse(
    await readJson(config, ['service', 'list', '--json'], opts),
  );
  return { providers: [...new Set(services.map((s) => s.provider))] };
}
