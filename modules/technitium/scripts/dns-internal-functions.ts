/**
 * dns_internal Capability Functions for Technitium DNS Server
 *
 * Allows other modules (and the framework) to register and delete
 * DNS records in Technitium's internal zone via the HTTP API.
 *
 * Uses session-based auth (login with admin credentials) rather than
 * a persistent API token, so no api_token secret is needed.
 */

import { defineCapabilityFunction } from '@celilo/capabilities';
import type { TechnitiumConfig } from '../conductor/types';

interface TechnitiumSecrets {
  admin_password: string;
  [key: string]: string;
}

/**
 * Login to Technitium and get a session token.
 */
async function technitiumLogin(baseUrl: string, password: string): Promise<string> {
  const url = `${baseUrl}/api/user/login?user=admin&pass=${encodeURIComponent(password)}`;
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`Technitium login failed: HTTP ${response.status}`);
  }

  const data = (await response.json()) as { status: string; token?: string; errorMessage?: string };
  if (data.status !== 'ok' || !data.token) {
    throw new Error(`Technitium login failed: ${data.errorMessage || 'no token returned'}`);
  }

  return data.token;
}

async function technitiumApi(
  baseUrl: string,
  endpoint: string,
  token: string,
  params: Record<string, string>,
): Promise<Record<string, unknown>> {
  const query = new URLSearchParams({ token, ...params });
  const url = `${baseUrl}/api/${endpoint}?${query}`;

  const response = await fetch(url, { method: 'GET' });

  if (!response.ok) {
    throw new Error(`Technitium API ${endpoint} failed: HTTP ${response.status}`);
  }

  const data = (await response.json()) as Record<string, unknown>;
  if (data.status === 'error') {
    throw new Error(`Technitium API ${endpoint}: ${data.errorMessage || 'Unknown error'}`);
  }

  return data;
}

export default defineCapabilityFunction<'dns_internal', TechnitiumConfig, TechnitiumSecrets>({
  capability: 'dns_internal',
  handler: ({ config, secrets, logger }) => {
    const containerIp = String(
      (config as unknown as Record<string, unknown>).container_ip || '',
    ).split('/')[0];
    const baseUrl = `http://${containerIp}:5380`;
    const password = secrets.admin_password;
    const defaultZone = config.primary_zone;

    // Cache session token across calls within the same capability load
    let sessionToken: string | null = null;

    async function getToken(): Promise<string> {
      if (!sessionToken) {
        sessionToken = await technitiumLogin(baseUrl, password);
      }
      return sessionToken;
    }

    return {
      async registerRecord(request): Promise<void> {
        const zone = request.zone || defaultZone;
        const token = await getToken();
        logger.info(`Registering ${request.type} record: ${request.host} → ${request.value} in zone ${zone}`);

        try {
          await technitiumApi(baseUrl, 'zones/records/add', token, {
            domain: request.host,
            zone,
            type: request.type,
            ipAddress: request.value,
            overwrite: 'true',
          });
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          if (msg.includes('already exists')) {
            logger.info(`Record already exists: ${request.host}`);
            return;
          }
          throw error;
        }
      },

      async deleteRecord(request): Promise<void> {
        const zone = request.zone || defaultZone;
        const token = await getToken();
        logger.info(`Deleting ${request.type} record: ${request.host} from zone ${zone}`);

        try {
          await technitiumApi(baseUrl, 'zones/records/delete', token, {
            domain: request.host,
            zone,
            type: request.type,
            ipAddress: request.value,
          });
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          if (msg.includes('was not found') || msg.includes('does not exist')) {
            logger.info(`Record already gone: ${request.host}`);
            return;
          }
          throw error;
        }
      },
    };
  },
});
