/**
 * dns_internal Capability Functions for Technitium DNS Server
 *
 * Registers / deletes DNS records via Technitium's HTTP API using session-
 * based auth (login with admin credentials). The HTTP seam is injectable
 * so unit tests can assert on exact URLs without making real requests.
 */

import { defineCapabilityFunction } from '@celilo/capabilities';
import type {
  DnsInternalCapability,
  Fetcher,
  HookLogger,
} from '@celilo/capabilities';
import type { TechnitiumConfig } from '../celilo/types';

interface TechnitiumSecrets {
  admin_password: string;
  [key: string]: string;
}

export interface CreateTechnitiumDnsInternalDeps {
  fetchImpl: Fetcher;
  baseUrl: string;
  adminPassword: string;
  defaultZone: string | undefined;
  logger: HookLogger;
}

export function buildLoginUrl(baseUrl: string, password: string): string {
  return `${baseUrl}/api/user/login?user=admin&pass=${encodeURIComponent(password)}`;
}

export function buildApiUrl(
  baseUrl: string,
  endpoint: string,
  token: string,
  params: Record<string, string>,
): string {
  const query = new URLSearchParams({ token, ...params });
  return `${baseUrl}/api/${endpoint}?${query}`;
}

async function technitiumLogin(fetchImpl: Fetcher, baseUrl: string, password: string): Promise<string> {
  const response = await fetchImpl(buildLoginUrl(baseUrl, password));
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
  fetchImpl: Fetcher,
  baseUrl: string,
  endpoint: string,
  token: string,
  params: Record<string, string>,
): Promise<Record<string, unknown>> {
  const url = buildApiUrl(baseUrl, endpoint, token, params);
  const response = await fetchImpl(url, { method: 'GET' });

  if (!response.ok) {
    throw new Error(`Technitium API ${endpoint} failed: HTTP ${response.status}`);
  }

  const data = (await response.json()) as Record<string, unknown>;
  if (data.status === 'error') {
    throw new Error(`Technitium API ${endpoint}: ${data.errorMessage || 'Unknown error'}`);
  }

  return data;
}

export function createTechnitiumDnsInternal(
  deps: CreateTechnitiumDnsInternalDeps,
): DnsInternalCapability {
  const { fetchImpl, baseUrl, adminPassword, defaultZone, logger } = deps;

  let sessionToken: string | null = null;
  async function getToken(): Promise<string> {
    if (!sessionToken) {
      sessionToken = await technitiumLogin(fetchImpl, baseUrl, adminPassword);
    }
    return sessionToken;
  }

  return {
    async registerRecord(request) {
      const zone = request.zone || defaultZone || '';
      const token = await getToken();
      logger.info(
        `Registering ${request.type} record: ${request.host} → ${request.value} in zone ${zone}`,
      );

      try {
        await technitiumApi(fetchImpl, baseUrl, 'zones/records/add', token, {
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

    async deleteRecord(request) {
      const zone = request.zone || defaultZone || '';
      const token = await getToken();
      logger.info(`Deleting ${request.type} record: ${request.host} from zone ${zone}`);

      try {
        await technitiumApi(fetchImpl, baseUrl, 'zones/records/delete', token, {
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
}

export default defineCapabilityFunction<'dns_internal', TechnitiumConfig, TechnitiumSecrets>({
  capability: 'dns_internal',
  handler: ({ config, secrets, logger }) => {
    const containerIp = String(
      (config as unknown as Record<string, unknown>).target_ip || '',
    ).split('/')[0];
    const baseUrl = `http://${containerIp}:5380`;

    return createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl,
      adminPassword: secrets.admin_password,
      defaultZone: config.primary_zone,
      logger,
    });
  },
});
