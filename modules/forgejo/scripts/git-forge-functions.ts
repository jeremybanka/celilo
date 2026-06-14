/**
 * git_forge Capability Functions
 *
 * Provides runner-registration-token management for modules that require the
 * `git_forge` capability (the forgejo-actions runner — v2/FORGEJO_RUNNER.md).
 *
 * Uses the Forgejo REST API authenticated as the bootstrap admin via HTTP
 * Basic auth (Forgejo accepts `Authorization: Basic <base64(user:pass)>` on
 * /api/v1). Reusing the existing break-glass admin credentials keeps this
 * self-contained — no new secret, no Ansible token-generation. A dedicated
 * scoped service token is a possible future hardening.
 *
 * The `fetchImpl` seam lets unit tests assert on exact API calls without a
 * live Forgejo server. Exact endpoint response shapes are verified against a
 * real Forgejo in v2/FORGEJO_RUNNER.md Phase B (e2e).
 */

import { defineCapabilityFunction } from '@celilo/capabilities';
import type { Fetcher, GitForgeCapability, GitForgeScope } from '@celilo/capabilities';
import type { ForgejoConfig } from '../celilo/types';

interface ForgejoSecrets {
  bootstrap_admin_password: string;
  [key: string]: string;
}

export interface CreateForgejoGitForgeDeps {
  fetchImpl: Fetcher;
  /** Base URL of the Forgejo instance, e.g. http://10.0.30.5:3000 */
  apiUrl: string;
  /** Bootstrap admin username (the HTTP Basic principal). */
  username: string;
  /** Bootstrap admin password. */
  password: string;
}

/** Just the fields needed to address a scope's runner endpoints. */
interface ScopeRef {
  scope?: GitForgeScope;
  owner: string;
  repo?: string;
}

export function createForgejoGitForge(deps: CreateForgejoGitForgeDeps): GitForgeCapability {
  const { fetchImpl, apiUrl, username, password } = deps;
  const authHeader = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;

  async function forgejoApi(path: string, options: RequestInit = {}): Promise<Response> {
    return fetchImpl(`${apiUrl}${path}`, {
      ...options,
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
        ...((options.headers as Record<string, string>) || {}),
      },
    });
  }

  async function forgejoApiJson(path: string, options: RequestInit = {}): Promise<unknown> {
    const resp = await forgejoApi(path, options);
    if (!resp.ok) {
      const body = await resp.text();
      throw new Error(
        `Forgejo API ${options.method || 'GET'} ${path} failed: ${resp.status} ${body}`,
      );
    }
    const contentType = resp.headers.get('content-type');
    if (contentType?.includes('application/json')) {
      return resp.json();
    }
    return null;
  }

  /** Build the `/api/v1/.../actions/runners` base path for a scope. */
  function runnersBase(ref: ScopeRef): string {
    const scope = ref.scope ?? 'org';
    if (scope === 'repo') {
      if (!ref.owner || !ref.repo) {
        throw new Error('git_forge repo scope requires both owner and repo');
      }
      return `/api/v1/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/actions/runners`;
    }
    if (!ref.owner) {
      throw new Error('git_forge org scope requires owner');
    }
    return `/api/v1/orgs/${encodeURIComponent(ref.owner)}/actions/runners`;
  }

  return {
    async issue_runner_token(request) {
      // Forgejo holds one rotating registration token per scope; GET returns
      // the current value (minting one on first request), so this is
      // idempotent without a create/lookup dance.
      const data = (await forgejoApiJson(`${runnersBase(request)}/registration-token`)) as {
        token: string;
      };
      return { token: data.token };
    },
  };
}

export default defineCapabilityFunction<'git_forge', ForgejoConfig, ForgejoSecrets>({
  capability: 'git_forge',
  handler: ({ config, secrets, systems }) => {
    const containerIp = systems[0]?.ipv4_address ?? '';
    const apiUrl = `http://${containerIp}:3000`;
    const username = config.admin_username;
    const password = secrets.bootstrap_admin_password;

    if (!containerIp || !username || !password) {
      throw new Error(
        'git_forge capability requires a deployed system, admin_username, and bootstrap_admin_password',
      );
    }

    return createForgejoGitForge({ fetchImpl: fetch, apiUrl, username, password });
  },
});
