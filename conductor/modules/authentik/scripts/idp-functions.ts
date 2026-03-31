/**
 * IDP Capability Functions
 *
 * Provides OIDC client management for modules that require the idp capability.
 * Uses the Authentik REST API with the bootstrap token for authentication.
 */

interface IdpCredentials {
  config: Record<string, unknown>;
  secrets: Record<string, string>;
}

interface CreateOidcClientRequest {
  client_name: string;
  redirect_uris: string[];
}

interface CreateOidcClientResult {
  client_id: string;
  client_secret: string;
  provider_id: number;
}

interface RevokeOidcClientRequest {
  client_id: string;
}

async function authentikApi(
  apiUrl: string,
  token: string,
  path: string,
  options: RequestInit = {},
): Promise<unknown> {
  const resp = await fetch(`${apiUrl}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string> || {}),
    },
  });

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

export function createIdp({ config, secrets }: IdpCredentials) {
  const containerIp = String(config.container_ip || '').split('/')[0];
  const apiUrl = `http://${containerIp}:9000`;
  const token = secrets.authentik_bootstrap_token;

  if (!containerIp || !token) {
    throw new Error('IDP capability requires container_ip and authentik_bootstrap_token');
  }

  return {
    async create_oidc_client(request: CreateOidcClientRequest): Promise<CreateOidcClientResult> {
      const { client_name, redirect_uris } = request;

      // Step 1: Create OAuth2 provider
      const provider = (await authentikApi(apiUrl, token, '/api/v3/providers/oauth2/', {
        method: 'POST',
        body: JSON.stringify({
          name: `${client_name} Provider`,
          authorization_flow: 'default-provider-authorization-implicit-consent',
          client_type: 'confidential',
          redirect_uris: redirect_uris.join('\n'),
        }),
      })) as { pk: number; client_id: string; client_secret: string };

      // Step 2: Create application
      await authentikApi(apiUrl, token, '/api/v3/core/applications/', {
        method: 'POST',
        body: JSON.stringify({
          name: client_name,
          slug: client_name.toLowerCase().replace(/[^a-z0-9-]/g, '-'),
          provider: provider.pk,
        }),
      });

      return {
        client_id: provider.client_id,
        client_secret: provider.client_secret,
        provider_id: provider.pk,
      };
    },

    async revoke_oidc_client(request: RevokeOidcClientRequest): Promise<void> {
      const { client_id } = request;

      // Find the provider by client_id
      const providers = (await authentikApi(apiUrl, token, `/api/v3/providers/oauth2/?client_id=${client_id}`)) as {
        results: Array<{ pk: number; name: string }>;
      };

      if (providers.results.length === 0) {
        return; // Already deleted or doesn't exist
      }

      const provider = providers.results[0];

      // Find and delete associated application
      const apps = (await authentikApi(apiUrl, token, `/api/v3/core/applications/?provider=${provider.pk}`)) as {
        results: Array<{ slug: string }>;
      };

      for (const app of apps.results) {
        await authentikApi(apiUrl, token, `/api/v3/core/applications/${app.slug}/`, {
          method: 'DELETE',
        });
      }

      // Delete the provider
      await authentikApi(apiUrl, token, `/api/v3/providers/oauth2/${provider.pk}/`, {
        method: 'DELETE',
      });
    },
  };
}
