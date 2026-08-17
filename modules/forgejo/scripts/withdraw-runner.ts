/**
 * Deregistering one runner from the forge.
 *
 * PROVIDER-SIDE (openspec/changes/consumer-removal-cleanup, D11). Not on
 * `SourceForgeCapability`: a consumer asks for a registration token, it does not
 * get to delete runners — and certainly not another module's.
 *
 * Kept out of `source-forge-functions.ts` so the object the loader hands a
 * consumer cannot carry a method that takes someone else's runner name.
 */

import type { Fetcher } from '@celilo/capabilities';
import type { RunnerRegistration } from './runner-registrations';

export interface WithdrawRunnerDeps {
  fetchImpl: Fetcher;
  /** Base URL of the Forgejo instance, e.g. http://10.0.30.5:3000 */
  apiUrl: string;
  /** Scoped API token for the celilo-bot service account. */
  apiToken: string;
}

interface ForgejoRunner {
  id: number;
  name: string;
}

/**
 * The list/delete endpoints for a registration scope.
 *
 * Deliberately a small duplicate of `runnersPath` in `source-forge-functions.ts`
 * rather than an import: that one is a closure inside the capability factory,
 * and reaching into it would mean exporting the factory's internals to make a
 * provider-side path work. The shapes are asserted in this module's own tests.
 */
function runnersPath(registration: RunnerRegistration): string {
  const { scope, owner, repo } = registration;
  switch (scope) {
    case 'instance':
      return '/api/v1/admin/actions/runners';
    case 'user':
      return `/api/v1/user/actions/runners?sudo=${encodeURIComponent(owner ?? '')}`;
    case 'repo':
      return `/api/v1/repos/${encodeURIComponent(owner ?? '')}/${encodeURIComponent(repo ?? '')}/actions/runners`;
    default:
      return `/api/v1/orgs/${encodeURIComponent(owner ?? '')}/actions/runners`;
  }
}

/** Append a sub-path to a runners path that may already carry a query string. */
function runnersSubPath(registration: RunnerRegistration, suffix: string): string {
  const [base, query] = runnersPath(registration).split('?');
  return query ? `${base}${suffix}?${query}` : `${base}${suffix}`;
}

/**
 * Delete the runner named in `registration`. Returns whether one was found.
 *
 * A missing runner is `false`, not a throw: it is the ordinary state after a
 * consumer whose deploy never reached registration, and after a second removal
 * attempt. An API error IS thrown — a forge that refused the delete is holding a
 * runner it told us it removed, and the framework marks the provider ERROR for
 * exactly that.
 */
export async function deregisterRunnerByName(
  deps: WithdrawRunnerDeps,
  registration: RunnerRegistration,
): Promise<boolean> {
  const { fetchImpl, apiUrl, apiToken } = deps;

  const call = async (path: string, options: RequestInit = {}): Promise<Response> =>
    fetchImpl(`${apiUrl}${path}`, {
      ...options,
      headers: {
        Authorization: `token ${apiToken}`,
        'Content-Type': 'application/json',
        ...(options.headers ?? {}),
      },
    });

  const listed = await call(runnersPath(registration));
  if (!listed.ok) {
    throw new Error(
      `forgejo: could not list runners at ${registration.scope} scope: ${listed.status} ${await listed.text()}`,
    );
  }

  const body = (await listed.json()) as ForgejoRunner[] | { runners?: ForgejoRunner[] };
  const runners = Array.isArray(body) ? body : (body.runners ?? []);
  const match = runners.find((r) => r.name === registration.runner_name);
  if (!match) return false;

  const deleted = await call(runnersSubPath(registration, `/${match.id}`), { method: 'DELETE' });
  if (!deleted.ok) {
    throw new Error(
      `forgejo: could not deregister runner '${registration.runner_name}' (id ${match.id}): ${deleted.status} ${await deleted.text()}`,
    );
  }
  return true;
}
