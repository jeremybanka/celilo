/**
 * source_forge Capability Functions
 *
 * Provides runner-registration-token management for modules that require the
 * `source_forge` capability (the forgejo-actions runner — openspec/specs/forgejo-runner/spec.md).
 *
 * Authenticates as the `celilo-bot` service account via a scoped API token
 * (ISS-0123). The token is minted by the forgejo `on_install` hook via
 * `forgejo admin user generate-access-token` and stored as the `forge_api_token`
 * celilo secret. Token auth decouples celilo from the operator's admin password —
 * rotating the break-glass account no longer breaks runner registration.
 *
 * The `fetchImpl` seam lets unit tests assert on exact API calls without a
 * live Forgejo server. Exact endpoint response shapes are verified against a
 * real Forgejo in openspec/specs/forgejo-runner/spec.md Phase B (e2e).
 */

import { execFileSync } from 'node:child_process';
import { defineCapabilityFunction } from '@celilo/capabilities';
import type { Fetcher, SourceForgeCapability, SourceForgeScope } from '@celilo/capabilities';
import type { ForgejoConfig } from '../celilo/types';
import {
  type RunnerRegistration,
  parseRunnerRegistrations,
  upsertRunnerRegistration,
} from './runner-registrations';

interface ForgejoSecrets {
  forge_api_token: string;
  [key: string]: string;
}

export interface CreateForgejoSourceForgeDeps {
  fetchImpl: Fetcher;
  /** Base URL of the Forgejo instance, e.g. http://10.0.30.5:3000 */
  apiUrl: string;
  /** Scoped API token for the celilo-bot service account (ISS-0123). */
  apiToken: string;
  /**
   * The module CALLING this capability, recorded against every runner
   * registration it asks for (openspec/changes/consumer-removal-cleanup, D2).
   * Empty when forgejo runs its own hooks, which issue no tokens.
   */
  consumerModuleId?: string;
  /** Runner registrations already on record; from forgejo's own module config. */
  runnerRegistrations?: RunnerRegistration[];
  /** Persist the ledger. Injectable so tests do not shell out to celilo. */
  writeRunnerRegistrations?: (registrations: RunnerRegistration[]) => void;
}

/**
 * Persist the ledger into forgejo's own config.
 *
 * The literal module id and key are inline on purpose — the integration test
 * that proves a module only writes keys its manifest declares reads this shape
 * out of the source and cannot follow an indirection.
 */
function realWriteRunnerRegistrations(registrations: RunnerRegistration[]): void {
  execFileSync('celilo', [
    'module',
    'config',
    'set',
    'forgejo',
    'runner_registrations',
    JSON.stringify(registrations),
  ]);
}

/**
 * Just the fields needed to address a scope's runner endpoints.
 *
 * `owner` is OPTIONAL because `SourceForgeScope` gained an `instance` scope,
 * which covers the whole forge and therefore has no owner (celilo#627). Every
 * other scope still requires one — enforced at runtime in `runnersPath`, where
 * the distinction actually lives.
 *
 * Declaring it required here is what broke: `IssueRunnerTokenRequest.owner`
 * became `string | undefined` in @celilo/capabilities 0.11.0, so assigning a
 * request to a `ScopeRef` with a required `owner` no longer compiles. Widening
 * it costs nothing against 0.10.0 (callers always pass an owner) and unbreaks
 * 0.11.0, so this file compiles against both.
 */
interface ScopeRef {
  scope?: SourceForgeScope;
  owner?: string;
  repo?: string;
}

export function createForgejoSourceForge(
  deps: CreateForgejoSourceForgeDeps,
): SourceForgeCapability {
  const {
    fetchImpl,
    apiUrl,
    apiToken,
    consumerModuleId = '',
    writeRunnerRegistrations = realWriteRunnerRegistrations,
  } = deps;
  const authHeader = `token ${apiToken}`;
  let runnerRegistrations = deps.runnerRegistrations ?? [];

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

  /** Like forgejoApi but asserts a 2xx and ignores the (often empty) body. */
  async function forgejoApiVoid(path: string, options: RequestInit = {}): Promise<void> {
    const resp = await forgejoApi(path, options);
    if (!resp.ok) {
      const body = await resp.text();
      throw new Error(
        `Forgejo API ${options.method || 'GET'} ${path} failed: ${resp.status} ${body}`,
      );
    }
  }

  /** Split an `owner/name` repo path, rejecting anything malformed. */
  function splitRepo(repo: string): { owner: string; name: string } {
    const parts = repo.split('/');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new Error(`source_forge.registerRepo: repo must be "owner/name", got "${repo}"`);
    }
    return { owner: parts[0], name: parts[1] };
  }

  /**
   * Create-or-update branch protection on `branch` (idempotent). Forgejo's
   * branch_protections collection is keyed by `rule_name`; we POST when absent
   * and PATCH when present.
   */
  async function ensureBranchProtection(
    owner: string,
    name: string,
    branch: string,
    requiredChecks: string[],
  ): Promise<void> {
    const base = `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/branch_protections`;
    const existing = (await forgejoApiJson(base)) as Array<{ rule_name?: string }> | null;
    const present = Array.isArray(existing) && existing.some((p) => p.rule_name === branch);
    const rule = {
      enable_push: false, // PRs only — no direct pushes to the protected branch
      enable_status_check: requiredChecks.length > 0,
      status_check_contexts: requiredChecks,
    };
    if (present) {
      await forgejoApiVoid(`${base}/${encodeURIComponent(branch)}`, {
        method: 'PATCH',
        body: JSON.stringify(rule),
      });
    } else {
      await forgejoApiVoid(base, {
        method: 'POST',
        body: JSON.stringify({ ...rule, rule_name: branch }),
      });
    }
  }

  /**
   * Build the `/api/v1/.../actions/runners` base path for a scope, plus any
   * query string the scope needs.
   *
   * The four paths are NOT interchangeable and getting one wrong fails silently
   * in the worst way — the token is issued, the runner registers, and then it
   * simply never claims the jobs you expected (celilo#627). So every scope
   * validates its own arguments and rejects the ones it does not take, rather
   * than ignoring them.
   *
   * `user` is the odd one: Forgejo's route is `/user/...`, meaning *the
   * authenticated user*, with no path segment for a target. Registering in
   * another user's namespace therefore goes through `?sudo=<login>`
   * impersonation, which Forgejo grants to site administrators — which
   * celilo-bot is (`admin user create … --admin` in setup.ts).
   */
  function runnersPath(ref: ScopeRef): string {
    const scope = ref.scope ?? 'org';

    if (scope !== 'repo' && ref.repo) {
      throw new Error(`source_forge ${scope} scope does not take a repo (got "${ref.repo}")`);
    }

    switch (scope) {
      case 'instance':
        // The whole forge. No owner: an `instance` request that carries one is
        // a caller who thinks they are scoping to that owner, and quietly
        // handing them every repo on the forge is exactly the mistake worth
        // being loud about.
        if (ref.owner) {
          throw new Error(
            `source_forge instance scope covers the whole forge and takes no owner (got "${ref.owner}") — use scope 'org' or 'user' to scope to "${ref.owner}"`,
          );
        }
        return '/api/v1/admin/actions/runners';

      case 'user':
        if (!ref.owner) {
          throw new Error('source_forge user scope requires owner (the user login)');
        }
        return `/api/v1/user/actions/runners?sudo=${encodeURIComponent(ref.owner)}`;

      case 'repo':
        if (!ref.owner || !ref.repo) {
          throw new Error('source_forge repo scope requires both owner and repo');
        }
        return `/api/v1/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/actions/runners`;

      case 'org':
        if (!ref.owner) {
          throw new Error('source_forge org scope requires owner');
        }
        return `/api/v1/orgs/${encodeURIComponent(ref.owner)}/actions/runners`;

      default: {
        // Exhaustiveness: a new SourceForgeScope must be handled here, not
        // silently fall through to org and register at the wrong level.
        const unreachable: never = scope;
        throw new Error(`source_forge: unhandled scope "${unreachable}"`);
      }
    }
  }

  /**
   * Append a sub-path to a runners path that may already carry a query string
   * (`user` scope does — see `runnersPath`). Naive concatenation would produce
   * `/user/actions/runners?sudo=x/registration-token`, which Forgejo answers
   * for the WRONG thing rather than erroring.
   */
  function runnersSubPath(ref: ScopeRef, suffix: string): string {
    const path = runnersPath(ref);
    const [base, query] = path.split('?');
    return query ? `${base}${suffix}?${query}` : `${base}${suffix}`;
  }

  return {
    async issue_runner_token(request) {
      // Forgejo holds one rotating registration token per scope; GET returns
      // the current value (minting one on first request), so this is
      // idempotent without a create/lookup dance.
      //
      // NOTE: this endpoint is deprecated in Forgejo 15 in favour of
      // `POST .../actions/runners` (which also returns an id, making the
      // registration revocable). Migration is tracked in celilo#632.
      const data = (await forgejoApiJson(runnersSubPath(request, '/registration-token'))) as {
        token: string;
      };

      // Record WHO is about to register, and under what name. The token is
      // per-scope and shared, so this is the only thing that will ever let the
      // forge tell one consumer's runner from another's when it has to withdraw
      // one (openspec/changes/consumer-removal-cleanup, D2/D10). Written before
      // the token is handed over: a registration we failed to record is one we
      // could never deregister, which is worse than a ledger entry for a runner
      // that never came up.
      runnerRegistrations = upsertRunnerRegistration(runnerRegistrations, {
        module_id: consumerModuleId,
        runner_name: request.runnerName,
        scope: request.scope ?? 'org',
        owner: request.owner,
        repo: request.repo,
      });
      writeRunnerRegistrations(runnerRegistrations);

      return { token: data.token };
    },

    async registerRepo(request) {
      const { owner, name } = splitRepo(request.repo);
      const branch = request.defaultBranch ?? 'main';

      // 1. The main thing: set CELILO_PUBLISH_TOKEN as the repo's Actions secret.
      // Forgejo's secret PUT is an upsert — idempotent across rotations.
      await forgejoApiVoid(
        `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/actions/secrets/CELILO_PUBLISH_TOKEN`,
        { method: 'PUT', body: JSON.stringify({ data: request.publishToken }) },
      );

      // 2. Standard repo shape: branch protection on the default branch.
      // celilo does NOT write .forgejo/workflows — the app owns its workflows.
      await ensureBranchProtection(owner, name, branch, request.requiredChecks ?? []);

      return { repo: request.repo, protectedBranch: branch };
    },
  };
}

export default defineCapabilityFunction<'source_forge', ForgejoConfig, ForgejoSecrets>({
  capability: 'source_forge',
  handler: ({ config, secrets, systems, consumerModuleId }) => {
    const containerIp = systems[0]?.ipv4_address ?? '';
    const apiUrl = `http://${containerIp}:3000`;
    const apiToken = secrets.forge_api_token;

    if (!containerIp || !apiToken) {
      throw new Error(
        'source_forge capability requires a deployed system and forge_api_token secret (set by on_install)',
      );
    }

    return createForgejoSourceForge({
      fetchImpl: fetch,
      apiUrl,
      apiToken,
      consumerModuleId,
      runnerRegistrations: parseRunnerRegistrations(
        (config as unknown as Record<string, unknown>).runner_registrations,
      ),
    });
  },
});
