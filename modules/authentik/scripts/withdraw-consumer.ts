/**
 * Withdrawing an OIDC client when its owner is removed — the motivating case in
 * celilo#847 (openspec/changes/consumer-removal-cleanup, D10).
 *
 * A consumer asks authentik for an OIDC client and authentik mints one. Nothing
 * ever took it back: `module remove` deleted celilo's rows and told authentik
 * nothing, so the application and its provider stayed, with valid redirect URIs
 * pointing at a service that no longer exists.
 *
 * PROVIDER-SIDE, not on `IdpCapability`. A consumer can revoke a client it names
 * (`revoke_oidc_client`); it cannot ask for "everything belonging to module X",
 * and it should not be able to (D11).
 *
 * Kept out of `idp-functions.ts` and away from the capability object for the same
 * reason: the object the loader hands a consumer must not carry a method that
 * takes another module's id.
 */

import type { Fetcher } from '@celilo/capabilities';
import { ownerTag } from './idp-functions';

export interface WithdrawConsumerDeps {
  fetchImpl: Fetcher;
  apiUrl: string;
  token: string;
}

interface AuthentikApplication {
  slug: string;
  name: string;
  provider: number | null;
  meta_publisher?: string;
}

/**
 * Delete every authentik application `consumer` owns, and the OAuth2 provider
 * behind each. Returns the slugs removed.
 *
 * Applications are listed and filtered HERE rather than through a query
 * parameter: authentik's application filter set does not cover `meta_publisher`,
 * and a filter that silently matches nothing would report a clean withdrawal
 * over a client that is still live — the exact silence this change exists to
 * end. An authentik instance has tens of applications, not thousands.
 */
export async function withdrawConsumerClients(
  deps: WithdrawConsumerDeps,
  consumer: string,
): Promise<string[]> {
  const { fetchImpl, apiUrl, token } = deps;

  const api = async (path: string, options: RequestInit = {}): Promise<Response> =>
    fetchImpl(`${apiUrl}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(options.headers ?? {}),
      },
    });

  const apiJson = async (path: string, options: RequestInit = {}): Promise<unknown> => {
    const response = await api(path, options);
    if (!response.ok) {
      throw new Error(`authentik ${path} failed: ${response.status} ${await response.text()}`);
    }
    return response.status === 204 ? null : response.json();
  };

  const listed = (await apiJson('/api/v3/core/applications/?page_size=1000')) as {
    results: AuthentikApplication[];
  };

  const owned = listed.results.filter((app) => app.meta_publisher === ownerTag(consumer));
  const removed: string[] = [];

  for (const app of owned) {
    // The application first: deleting the provider while an application still
    // points at it leaves an application with no login behind it, which is a
    // worse state to fail in than a provider with no application.
    await apiJson(`/api/v3/core/applications/${app.slug}/`, { method: 'DELETE' });
    if (app.provider !== null) {
      await apiJson(`/api/v3/providers/oauth2/${app.provider}/`, { method: 'DELETE' });
    }
    removed.push(app.slug);
  }

  return removed;
}
