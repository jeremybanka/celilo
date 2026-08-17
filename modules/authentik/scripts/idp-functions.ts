/**
 * IDP Capability Functions
 *
 * Provides OIDC client management for modules that require the idp capability.
 * Uses the Authentik REST API with the bootstrap token for authentication.
 *
 * All operations are idempotent — safe to call multiple times.
 *
 * The `fetchImpl` seam lets unit tests assert on exact API calls without
 * touching a live Authentik server.
 */

import { defineCapabilityFunction } from '@celilo/capabilities';
import type { Fetcher, IdpCapability } from '@celilo/capabilities';
import type { AuthentikConfig } from '../celilo/types';

interface AuthentikSecrets {
  authentik_bootstrap_token: string;
  [key: string]: string;
}

export interface CreateAuthentikIdpDeps {
  fetchImpl: Fetcher;
  apiUrl: string;
  token: string;
  /**
   * The module CALLING this capability, stamped onto every application it has
   * authentik create (openspec/changes/consumer-removal-cleanup, D2). It is what
   * lets `withdrawConsumer` find an OIDC client again when its owner is removed
   * — without it the provider holds a client it cannot attribute to anyone, and
   * the removal path has nothing to go on.
   *
   * Empty when the provider runs its own hooks; those paths do not create
   * clients, and `withdrawConsumer` takes the departing id as an argument.
   */
  consumerModuleId?: string;
}

/**
 * The authentik `Application.meta_publisher` value that marks celilo as the
 * owner and names the module that asked for it. A free-text field authentik
 * shows in its own UI, so an operator looking at the application sees who it
 * belongs to — the attribution is not hidden in a side table celilo alone reads.
 */
export function ownerTag(moduleId: string): string {
  return `celilo:${moduleId}`;
}

export function createAuthentikIdp(deps: CreateAuthentikIdpDeps): IdpCapability {
  const { fetchImpl, apiUrl, token, consumerModuleId = '' } = deps;

  async function authentikApi(path: string, options: RequestInit = {}): Promise<Response> {
    return fetchImpl(`${apiUrl}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...((options.headers as Record<string, string>) || {}),
      },
    });
  }

  async function authentikApiJson(path: string, options: RequestInit = {}): Promise<unknown> {
    const resp = await authentikApi(path, options);
    if (!resp.ok) {
      const body = await resp.text();
      throw new Error(
        `Authentik API ${options.method || 'GET'} ${path} failed: ${resp.status} ${body}`,
      );
    }
    const contentType = resp.headers.get('content-type');
    if (contentType?.includes('application/json')) {
      return resp.json();
    }
    return null;
  }

  async function getFlow(slug: string): Promise<string> {
    const data = (await authentikApiJson(`/api/v3/flows/instances/?slug=${slug}`)) as {
      results: Array<{ pk: string }>;
    };
    if (data.results.length === 0) throw new Error(`Flow not found: ${slug}`);
    return data.results[0].pk;
  }

  async function getSigningKey(): Promise<string> {
    const data = (await authentikApiJson(
      '/api/v3/crypto/certificatekeypairs/?name=authentik+Self-signed+Certificate',
    )) as { results: Array<{ pk: string }> };
    if (data.results.length > 0) return data.results[0].pk;

    const all = (await authentikApiJson('/api/v3/crypto/certificatekeypairs/')) as {
      results: Array<{ pk: string }>;
    };
    if (all.results.length > 0) return all.results[0].pk;
    throw new Error('No signing certificate found in Authentik');
  }

  async function ensureGroupsScopeMapping(): Promise<string> {
    const data = (await authentikApiJson('/api/v3/propertymappings/scope/?scope_name=groups')) as {
      results: Array<{ pk: string }>;
    };
    if (data.results.length > 0) return data.results[0].pk;

    const mapping = (await authentikApiJson('/api/v3/propertymappings/scope/', {
      method: 'POST',
      body: JSON.stringify({
        name: 'OAuth2 Groups Claim',
        scope_name: 'groups',
        description: 'Include user groups in the access token',
        expression: 'return [group.name for group in request.user.ak_groups.all()]',
      }),
    })) as { pk: string };
    return mapping.pk;
  }

  async function getBuiltinScopeMappingPks(): Promise<Record<string, string>> {
    const data = (await authentikApiJson(
      '/api/v3/propertymappings/scope/?ordering=scope_name',
    )) as { results: Array<{ pk: string; scope_name: string }> };
    const mappings: Record<string, string> = {};
    for (const m of data.results) mappings[m.scope_name] = m.pk;
    return mappings;
  }

  /**
   * Resolve a username to its authentik pk. Throws if the user is absent —
   * token operations can't proceed without a real account.
   */
  async function findUserId(username: string): Promise<number> {
    const resp = (await authentikApiJson(
      `/api/v3/core/users/?username=${encodeURIComponent(username)}`,
    )) as { results: Array<{ pk: number }> };
    if (resp.results.length === 0) {
      throw new Error(`user '${username}' not found. Call create_user first.`);
    }
    return resp.results[0].pk;
  }

  async function ensureGroup(name: string): Promise<string> {
    const data = (await authentikApiJson(
      `/api/v3/core/groups/?name=${encodeURIComponent(name)}`,
    )) as { results: Array<{ pk: string }> };
    if (data.results.length > 0) return data.results[0].pk;

    const group = (await authentikApiJson('/api/v3/core/groups/', {
      method: 'POST',
      body: JSON.stringify({ name }),
    })) as { pk: string };
    return group.pk;
  }

  return {
    async create_oidc_client(request) {
      const {
        client_name,
        redirect_uris,
        client_type = 'public',
        groups = [],
        scopes = ['openid', 'email', 'profile', 'groups'],
      } = request;

      const slug = client_name.toLowerCase().replace(/[^a-z0-9-]/g, '-');

      const existing = (await authentikApiJson(
        `/api/v3/providers/oauth2/?name=${encodeURIComponent(`${client_name}-oauth`)}`,
      )) as {
        results: Array<{ pk: number; client_id: string; client_secret: string }>;
      };

      if (existing.results.length > 0) {
        const provider = existing.results[0];

        await authentikApiJson(`/api/v3/providers/oauth2/${provider.pk}/`, {
          method: 'PATCH',
          body: JSON.stringify({ redirect_uris: redirect_uris.join('\n') }),
        });

        const apps = (await authentikApiJson(
          `/api/v3/core/applications/?slug=${encodeURIComponent(slug)}`,
        )) as { results: Array<{ slug: string }> };

        if (apps.results.length === 0) {
          await authentikApiJson('/api/v3/core/applications/', {
            method: 'POST',
            body: JSON.stringify({
              name: client_name,
              slug,
              provider: provider.pk,
              policy_engine_mode: 'any',
              meta_publisher: ownerTag(consumerModuleId),
            }),
          });
        } else {
          // Re-stamp: an application created before ownership was recorded is
          // otherwise unattributable forever, and a redeploy is the one moment
          // we can say who it belongs to.
          await authentikApiJson(`/api/v3/core/applications/${slug}/`, {
            method: 'PATCH',
            body: JSON.stringify({ meta_publisher: ownerTag(consumerModuleId) }),
          });
        }

        for (const groupName of groups) {
          await ensureGroup(groupName);
        }

        return {
          client_id: provider.client_id,
          client_secret: provider.client_secret || '',
          provider_id: provider.pk,
          application_slug: slug,
        };
      }

      const authFlowPk = await getFlow('default-provider-authorization-implicit-consent');
      const invalidationFlowPk = await getFlow('default-invalidation-flow');
      const signingKeyPk = await getSigningKey();

      const groupsScopePk = await ensureGroupsScopeMapping();
      const builtinScopes = await getBuiltinScopeMappingPks();
      const scopeMappingPks = scopes
        .map((s) => (s === 'groups' ? groupsScopePk : builtinScopes[s]))
        .filter(Boolean);

      const provider = (await authentikApiJson('/api/v3/providers/oauth2/', {
        method: 'POST',
        body: JSON.stringify({
          name: `${client_name}-oauth`,
          authorization_flow: authFlowPk,
          invalidation_flow: invalidationFlowPk,
          client_type,
          client_id: `${client_name}-web`,
          access_code_validity: 'minutes=10',
          access_token_validity: 'days=30',
          refresh_token_validity: 'days=30',
          redirect_uris: redirect_uris.join('\n'),
          property_mappings: scopeMappingPks,
          signing_key: signingKeyPk,
          sub_mode: 'hashed_user_id',
          include_claims_in_id_token: true,
        }),
      })) as { pk: number; client_id: string; client_secret: string };

      await authentikApiJson('/api/v3/core/applications/', {
        method: 'POST',
        body: JSON.stringify({
          name: client_name,
          slug,
          provider: provider.pk,
          policy_engine_mode: 'any',
          meta_publisher: ownerTag(consumerModuleId),
        }),
      });

      for (const groupName of groups) {
        await ensureGroup(groupName);
      }

      return {
        client_id: provider.client_id,
        client_secret: provider.client_secret || '',
        provider_id: provider.pk,
        application_slug: slug,
      };
    },

    async revoke_oidc_client(request) {
      const { client_id } = request;

      const providers = (await authentikApiJson(
        `/api/v3/providers/oauth2/?client_id=${encodeURIComponent(client_id)}`,
      )) as { results: Array<{ pk: number }> };
      if (providers.results.length === 0) return;

      const provider = providers.results[0];

      const apps = (await authentikApiJson(
        `/api/v3/core/applications/?provider=${provider.pk}`,
      )) as { results: Array<{ slug: string }> };

      for (const app of apps.results) {
        await authentikApiJson(`/api/v3/core/applications/${app.slug}/`, { method: 'DELETE' });
      }

      await authentikApiJson(`/api/v3/providers/oauth2/${provider.pk}/`, { method: 'DELETE' });
    },

    async create_user(request) {
      const { username, email, password, groups = [] } = request;

      const existing = (await authentikApiJson(
        `/api/v3/core/users/?username=${encodeURIComponent(username)}`,
      )) as { results: Array<{ pk: number }> };

      if (existing.results.length > 0) {
        const userId = existing.results[0].pk;

        for (const groupName of groups) {
          const groupPk = await ensureGroup(groupName);
          const resp = await authentikApi(`/api/v3/core/groups/${groupPk}/add_user/`, {
            method: 'POST',
            body: JSON.stringify({ pk: userId }),
          });
          if (!resp.ok && resp.status !== 400) {
            const body = await resp.text();
            throw new Error(`Failed to add user to group ${groupName}: ${resp.status} ${body}`);
          }
        }

        return { user_id: userId, created: false };
      }

      const user = (await authentikApiJson('/api/v3/core/users/', {
        method: 'POST',
        body: JSON.stringify({ username, email, name: username, is_active: true }),
      })) as { pk: number };

      await authentikApiJson(`/api/v3/core/users/${user.pk}/set_password/`, {
        method: 'POST',
        body: JSON.stringify({ password }),
      });

      for (const groupName of groups) {
        const groupPk = await ensureGroup(groupName);
        await authentikApi(`/api/v3/core/groups/${groupPk}/add_user/`, {
          method: 'POST',
          body: JSON.stringify({ pk: user.pk }),
        });
      }

      return { user_id: user.pk, created: true };
    },

    async create_token(request) {
      const { username, identifier, description } = request;

      // Find the user by username so we can mint a token for their pk.
      const userId = await findUserId(username);

      // Idempotency: if a token with this identifier already exists,
      // return it as-is. Authentik's `key` field on a token is the
      // bearer string; `view_key` only exposes it on the original
      // creation response, so we have to mint fresh if missing AND
      // re-fetch via `view_key` if the row exists. There's a quirk
      // here — authentik's list endpoint redacts `key` for security,
      // so the only way to read an existing token's bearer string is
      // the dedicated `view_key` action.
      //
      // Also: `view_key` is keyed by `identifier`, NOT `pk`. The list
      // and detail endpoints use `pk` (UUID), but action endpoints
      // like `/view_key/`, `/set_key/` route by identifier. Passing
      // a UUID-shaped pk to `/view_key/` returns 404.
      const existing = (await authentikApiJson(
        `/api/v3/core/tokens/?identifier=${encodeURIComponent(identifier)}`,
      )) as { results: Array<{ identifier: string }> };

      if (existing.results.length > 0) {
        const view = (await authentikApiJson(
          `/api/v3/core/tokens/${encodeURIComponent(identifier)}/view_key/`,
        )) as { key: string };
        return { token: view.key, created: false };
      }

      // Mint a new token. `intent: 'api'` produces a long-lived bearer
      // token suitable for service-account use (validates against
      // authentik's API and the SPA's tRPC backend via the user's
      // groups claim). `expiring: false` keeps it indefinite — the
      // operator rotates by deleting the token and re-running deploy.
      await authentikApiJson('/api/v3/core/tokens/', {
        method: 'POST',
        body: JSON.stringify({
          identifier,
          user: userId,
          intent: 'api',
          description: description ?? `Service-account token for ${username}`,
          expiring: false,
        }),
      });

      const view = (await authentikApiJson(
        `/api/v3/core/tokens/${encodeURIComponent(identifier)}/view_key/`,
      )) as { key: string };

      return { token: view.key, created: true };
    },

    async list_tokens(request) {
      const { username } = request;
      const userId = await findUserId(username);

      // Only `intent: 'api'` tokens — the long-lived service/publish tokens
      // create_token mints. Session/recovery tokens authentik manages
      // internally aren't contributor-facing and would be noise (and un-
      // revocable via this path).
      const data = (await authentikApiJson(`/api/v3/core/tokens/?user=${userId}`)) as {
        results: Array<{
          identifier: string;
          description?: string;
          expiring?: boolean;
          expires?: string | null;
          intent?: string;
        }>;
      };

      return data.results
        .filter((t) => t.intent === 'api')
        .map((t) => ({
          identifier: t.identifier,
          description: t.description ?? '',
          expiring: t.expiring ?? false,
          expires: t.expires ?? null,
        }));
    },

    async revoke_token(request) {
      const { identifier } = request;

      // Token endpoints route by `identifier`, not pk (see the create_token
      // note). A DELETE on a missing identifier 404s — treat that as an
      // idempotent no-op so `revoke` is safe to re-run.
      const resp = await authentikApi(`/api/v3/core/tokens/${encodeURIComponent(identifier)}/`, {
        method: 'DELETE',
      });
      if (resp.status === 404) return { revoked: false };
      if (!resp.ok) {
        const body = await resp.text();
        throw new Error(`Failed to revoke token '${identifier}': ${resp.status} ${body}`);
      }
      return { revoked: true };
    },
  };
}

export default defineCapabilityFunction<'idp', AuthentikConfig, AuthentikSecrets>({
  capability: 'idp',
  handler: ({ secrets, systems, consumerModuleId }) => {
    const containerIp = systems[0]?.ipv4_address ?? '';
    const apiUrl = `http://${containerIp}:9000`;
    const token = secrets.authentik_bootstrap_token;

    if (!containerIp || !token) {
      throw new Error('IDP capability requires a deployed system and authentik_bootstrap_token');
    }

    return createAuthentikIdp({ fetchImpl: fetch, apiUrl, token, consumerModuleId });
  },
});
