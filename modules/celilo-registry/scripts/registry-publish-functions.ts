/**
 * registry_publish Capability Functions
 *
 * Mints + revokes per-repo, package-scoped publish tokens against the
 * celilo-registry server (build-bus Phase 3, ISS-0140 / openspec/changes/build-bus-poll-cd/proposal.md).
 * `source_forge.registerRepo` consumes this to obtain the token it sets as a
 * repo's CELILO_PUBLISH_TOKEN Actions secret.
 *
 * Authenticates to the registry's admin endpoints with an admin (`*`-scoped)
 * publish token — a bare line in the registry's PUBLISH_TOKENS secret. Reaches
 * the registry directly at its container address + path prefix (the same posture
 * as the forgejo source_forge provider), so this never depends on public DNS/TLS.
 *
 * The `fetchImpl` seam lets unit tests assert exact API calls without a live
 * registry; the real endpoint shapes are exercised by the registry-server tests
 * + the build-bus e2e.
 */

import { defineCapabilityFunction } from '@celilo/capabilities';
import type { Fetcher, RegistryPublishCapability } from '@celilo/capabilities';
import type { CeliloRegistryConfig } from '../celilo/types';

interface CeliloRegistrySecrets {
  publish_tokens: string;
  [key: string]: string;
}

export interface CreateRegistryPublishDeps {
  fetchImpl: Fetcher;
  /** Registry base URL incl. path prefix, e.g. http://10.0.30.5:3000/registry */
  apiUrl: string;
  /** Admin (`*`-scoped) publish token used to mint/revoke. */
  adminToken: string;
}

/**
 * Pick the first admin token from a PUBLISH_TOKENS value. Admin tokens are bare
 * lines (no ` <scope>` suffix); scoped tokens cannot mint, so they're skipped.
 */
export function firstAdminToken(publishTokens: string): string {
  for (const line of publishTokens.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!/\s/.test(trimmed)) return trimmed;
  }
  throw new Error(
    'registry_publish requires an admin publish token — a bare (unscoped) line in PUBLISH_TOKENS',
  );
}

export function createRegistryPublish(deps: CreateRegistryPublishDeps): RegistryPublishCapability {
  const { fetchImpl, apiUrl, adminToken } = deps;

  async function post(path: string, body: unknown): Promise<Response> {
    const resp = await fetchImpl(`${apiUrl}${path}`, {
      method: 'POST',
      headers: { Authorization: adminToken, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`registry ${path} failed: ${resp.status} ${text}`);
    }
    return resp;
  }

  return {
    async mintScopedToken({ repo, scope }) {
      const resp = await post('/api/v1/modules/tokens/mint', { repo, scope });
      const data = (await resp.json()) as { token: string };
      if (!data.token) {
        throw new Error(`registry mint returned no token for ${repo}`);
      }
      return { token: data.token };
    },

    async revokeRepo({ repo }) {
      await post('/api/v1/modules/tokens/revoke', { repo });
    },
  };
}

export default defineCapabilityFunction<
  'registry_publish',
  CeliloRegistryConfig,
  CeliloRegistrySecrets
>({
  capability: 'registry_publish',
  handler: ({ config, secrets, systems }) => {
    const containerIp = systems[0]?.ipv4_address ?? '';
    if (!containerIp) {
      throw new Error('registry_publish capability requires a deployed registry system');
    }
    const apiUrl = `http://${containerIp}:3000${config.path_prefix}`;
    const adminToken = firstAdminToken(secrets.publish_tokens);
    return createRegistryPublish({ fetchImpl: fetch, apiUrl, adminToken });
  },
});
