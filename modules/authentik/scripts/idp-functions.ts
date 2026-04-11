/**
 * IDP Capability Functions
 *
 * Provides OIDC client management for modules that require the idp capability.
 * Uses the Authentik REST API with the bootstrap token for authentication.
 *
 * All operations are idempotent — safe to call multiple times.
 *
 * Migrated to HOOK_API_V2 Phase 8: defineCapabilityFunction with the
 * canonical IdpCapability interface from @conductor/capabilities. The
 * framework's wrapWithLogging decorator (Phase 6) auto-logs every method
 * call. Local interface declarations are gone — all types come from the
 * capabilities package.
 */

import { defineCapabilityFunction } from '@conductor/capabilities';
import type { AuthentikConfig } from '../conductor/types';

interface AuthentikSecrets {
  authentik_bootstrap_token: string;
  [key: string]: string;
}

// ─── API helpers ───

async function authentikApi(
  apiUrl: string,
  token: string,
  path: string,
  options: RequestInit = {},
): Promise<Response> {
  const resp = await fetch(`${apiUrl}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string> || {}),
    },
  });
  return resp;
}

async function authentikApiJson(
  apiUrl: string,
  token: string,
  path: string,
  options: RequestInit = {},
): Promise<unknown> {
  const resp = await authentikApi(apiUrl, token, path, options);
  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`Authentik API ${options.method || 'GET'} ${path} failed: ${resp.status} ${body}`);
  }
  const contentType = resp.headers.get('content-type');
  if (contentType?.includes('application/json')) {
    return resp.json();
  }
  return null;
}

// ─── Lookup helpers (idempotent) ───

async function getFlow(apiUrl: string, token: string, slug: string): Promise<string> {
  const data = await authentikApiJson(apiUrl, token, `/api/v3/flows/instances/?slug=${slug}`) as {
    results: Array<{ pk: string }>;
  };
  if (data.results.length === 0) {
    throw new Error(`Flow not found: ${slug}`);
  }
  return data.results[0].pk;
}

async function getSigningKey(apiUrl: string, token: string): Promise<string> {
  const data = await authentikApiJson(
    apiUrl, token,
    '/api/v3/crypto/certificatekeypairs/?name=authentik+Self-signed+Certificate',
  ) as { results: Array<{ pk: string }> };

  if (data.results.length > 0) return data.results[0].pk;

  // Fallback: use any available cert
  const all = await authentikApiJson(apiUrl, token, '/api/v3/crypto/certificatekeypairs/') as {
    results: Array<{ pk: string }>;
  };
  if (all.results.length > 0) return all.results[0].pk;
  throw new Error('No signing certificate found in Authentik');
}

async function ensureGroupsScopeMapping(apiUrl: string, token: string): Promise<string> {
  const data = await authentikApiJson(
    apiUrl, token, '/api/v3/propertymappings/scope/?scope_name=groups',
  ) as { results: Array<{ pk: string }> };

  if (data.results.length > 0) return data.results[0].pk;

  const mapping = await authentikApiJson(apiUrl, token, '/api/v3/propertymappings/scope/', {
    method: 'POST',
    body: JSON.stringify({
      name: 'OAuth2 Groups Claim',
      scope_name: 'groups',
      description: 'Include user groups in the access token',
      expression: 'return [group.name for group in request.user.ak_groups.all()]',
    }),
  }) as { pk: string };

  return mapping.pk;
}

async function getBuiltinScopeMappingPks(apiUrl: string, token: string): Promise<Record<string, string>> {
  const data = await authentikApiJson(
    apiUrl, token, '/api/v3/propertymappings/scope/?ordering=scope_name',
  ) as { results: Array<{ pk: string; scope_name: string }> };

  const mappings: Record<string, string> = {};
  for (const m of data.results) {
    mappings[m.scope_name] = m.pk;
  }
  return mappings;
}

async function ensureGroup(apiUrl: string, token: string, name: string): Promise<string> {
  const data = await authentikApiJson(
    apiUrl, token, `/api/v3/core/groups/?name=${encodeURIComponent(name)}`,
  ) as { results: Array<{ pk: string }> };

  if (data.results.length > 0) return data.results[0].pk;

  const group = await authentikApiJson(apiUrl, token, '/api/v3/core/groups/', {
    method: 'POST',
    body: JSON.stringify({ name }),
  }) as { pk: string };

  return group.pk;
}

// ─── Main capability factory ───

export default defineCapabilityFunction<'idp', AuthentikConfig, AuthentikSecrets>({
  capability: 'idp',
  handler: ({ config, secrets }) => {
    const containerIp = String(
      (config as unknown as Record<string, unknown>).container_ip || '',
    ).split('/')[0];
    const apiUrl = `http://${containerIp}:9000`;
    const token = secrets.authentik_bootstrap_token;

    if (!containerIp || !token) {
      throw new Error('IDP capability requires container_ip and authentik_bootstrap_token');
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

        // Check if provider already exists
        const existing = await authentikApiJson(
          apiUrl, token,
          `/api/v3/providers/oauth2/?name=${encodeURIComponent(`${client_name}-oauth`)}`,
        ) as { results: Array<{ pk: number; client_id: string; client_secret: string }> };

        if (existing.results.length > 0) {
          const provider = existing.results[0];

          // Update redirect URIs if they've changed
          await authentikApiJson(apiUrl, token, `/api/v3/providers/oauth2/${provider.pk}/`, {
            method: 'PATCH',
            body: JSON.stringify({
              redirect_uris: redirect_uris.join('\n'),
            }),
          });

          // Ensure application exists too
          const apps = await authentikApiJson(
            apiUrl, token,
            `/api/v3/core/applications/?slug=${encodeURIComponent(slug)}`,
          ) as { results: Array<{ slug: string }> };

          if (apps.results.length === 0) {
            await authentikApiJson(apiUrl, token, '/api/v3/core/applications/', {
              method: 'POST',
              body: JSON.stringify({
                name: client_name,
                slug,
                provider: provider.pk,
                policy_engine_mode: 'any',
              }),
            });
          }

          // Ensure groups exist
          for (const groupName of groups) {
            await ensureGroup(apiUrl, token, groupName);
          }

          return {
            client_id: provider.client_id,
            client_secret: provider.client_secret || '',
            provider_id: provider.pk,
            application_slug: slug,
          };
        }

        // Look up flows
        const authFlowPk = await getFlow(apiUrl, token, 'default-provider-authorization-implicit-consent');
        const invalidationFlowPk = await getFlow(apiUrl, token, 'default-invalidation-flow');
        const signingKeyPk = await getSigningKey(apiUrl, token);

        // Ensure groups scope mapping and collect all scope mapping PKs
        const groupsScopePk = await ensureGroupsScopeMapping(apiUrl, token);
        const builtinScopes = await getBuiltinScopeMappingPks(apiUrl, token);
        const scopeMappingPks = scopes
          .map(s => s === 'groups' ? groupsScopePk : builtinScopes[s])
          .filter(Boolean);

        // Create OAuth2 provider
        const provider = await authentikApiJson(apiUrl, token, '/api/v3/providers/oauth2/', {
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
        }) as { pk: number; client_id: string; client_secret: string };

        // Create application
        await authentikApiJson(apiUrl, token, '/api/v3/core/applications/', {
          method: 'POST',
          body: JSON.stringify({
            name: client_name,
            slug,
            provider: provider.pk,
            policy_engine_mode: 'any',
          }),
        });

        // Create RBAC groups
        for (const groupName of groups) {
          await ensureGroup(apiUrl, token, groupName);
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

        // Find the provider by client_id
        const providers = await authentikApiJson(
          apiUrl, token, `/api/v3/providers/oauth2/?client_id=${encodeURIComponent(client_id)}`,
        ) as { results: Array<{ pk: number }> };

        if (providers.results.length === 0) return;

        const provider = providers.results[0];

        // Find and delete associated applications
        const apps = await authentikApiJson(
          apiUrl, token, `/api/v3/core/applications/?provider=${provider.pk}`,
        ) as { results: Array<{ slug: string }> };

        for (const app of apps.results) {
          await authentikApiJson(apiUrl, token, `/api/v3/core/applications/${app.slug}/`, {
            method: 'DELETE',
          });
        }

        // Delete the provider
        await authentikApiJson(apiUrl, token, `/api/v3/providers/oauth2/${provider.pk}/`, {
          method: 'DELETE',
        });
      },

      async create_user(request) {
        const { username, email, password, groups = [] } = request;

        // Check if user already exists — if so, skip entirely (don't reset password)
        const existing = await authentikApiJson(
          apiUrl, token, `/api/v3/core/users/?username=${encodeURIComponent(username)}`,
        ) as { results: Array<{ pk: number }> };

        if (existing.results.length > 0) {
          const userId = existing.results[0].pk;

          // Still ensure group membership
          for (const groupName of groups) {
            const groupPk = await ensureGroup(apiUrl, token, groupName);
            const resp = await authentikApi(apiUrl, token, `/api/v3/core/groups/${groupPk}/add_user/`, {
              method: 'POST',
              body: JSON.stringify({ pk: userId }),
            });
            // 400 = already in group, which is fine
            if (!resp.ok && resp.status !== 400) {
              const body = await resp.text();
              throw new Error(`Failed to add user to group ${groupName}: ${resp.status} ${body}`);
            }
          }

          return { user_id: userId, created: false };
        }

        // Create user
        const user = await authentikApiJson(apiUrl, token, '/api/v3/core/users/', {
          method: 'POST',
          body: JSON.stringify({
            username,
            email,
            name: username,
            is_active: true,
          }),
        }) as { pk: number };

        // Set password
        await authentikApiJson(apiUrl, token, `/api/v3/core/users/${user.pk}/set_password/`, {
          method: 'POST',
          body: JSON.stringify({ password }),
        });

        // Add to groups
        for (const groupName of groups) {
          const groupPk = await ensureGroup(apiUrl, token, groupName);
          await authentikApi(apiUrl, token, `/api/v3/core/groups/${groupPk}/add_user/`, {
            method: 'POST',
            body: JSON.stringify({ pk: user.pk }),
          });
        }

        return { user_id: user.pk, created: true };
      },
    };
  },
});
