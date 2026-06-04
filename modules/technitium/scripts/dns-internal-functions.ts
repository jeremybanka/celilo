/**
 * dns_internal Capability Functions for Technitium DNS Server
 *
 * Registers / deletes DNS records via Technitium's HTTP API using session-
 * based auth (login with admin credentials). The HTTP seam is injectable
 * so unit tests can assert on exact URLs without making real requests.
 */

import { defineCapabilityFunction, registrableDomain } from '@celilo/capabilities';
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
  /**
   * Every zone Technitium is authoritative for (multi-domain split-horizon,
   * v2/INTERNAL_DNS_DHCP_AND_SPLIT_HORIZON.md D2). When a record request omits
   * `zone`, we longest-suffix-match the host against these. Optional: when
   * absent we fall back to `defaultZone` (single-zone behaviour).
   */
  zones?: string[];
  logger: HookLogger;
}

/**
 * Pick the zone a host belongs to by LONGEST registered-zone suffix match.
 *
 * Pure (Rule 10.1). `www.celilo.computer` against
 * `["example.net","celilo.computer"]` → `celilo.computer`; an apex host
 * equal to a zone matches that zone. Returns undefined if no zone is a
 * suffix of the host, so callers can produce a clear error rather than
 * writing into the wrong zone.
 */
export function deriveZone(host: string, zones: string[]): string | undefined {
  let best: string | undefined;
  for (const zone of zones) {
    if (host === zone || host.endsWith(`.${zone}`)) {
      if (best === undefined || zone.length > best.length) {
        best = zone;
      }
    }
  }
  return best;
}

/** Narrow an imported capability var (array or JSON-string, ISS-0006) to string[]. */
function asStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((d): d is string => typeof d === 'string' && d.length > 0);
  }
  if (typeof raw === 'string' && raw.length > 0) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((d): d is string => typeof d === 'string' && d.length > 0);
      }
    } catch {
      /* not JSON — fall through */
    }
  }
  return [];
}

/**
 * Every zone this resolver is authoritative for: `domain` ∪ `managed_domains`,
 * deduped. Passed to the capability so `resolveZone`/`deriveZone` can route each
 * FQDN to its correct zone. Mirrors the on_system_event hook's
 * authoritativeZones (consolidation tracked by v2/issues/ISS-0003).
 */
export function zonesFromConfig(config: TechnitiumConfig): string[] {
  const zones: string[] = [];
  if (typeof config.domain === 'string' && config.domain.length > 0) {
    zones.push(config.domain);
  }
  zones.push(...asStringArray(config.managed_domains));
  return [...new Set(zones)];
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
  const { fetchImpl, baseUrl, adminPassword, defaultZone, zones, logger } = deps;

  // `multiZone` reflects the ORIGINAL configured set: when zones were declared
  // (domain + managed_domains), a host that matches none gets its own
  // split-horizon zone created on demand (ISS-0029). Single-zone deploys (only
  // a defaultZone) keep the old "everything in the one zone" behaviour.
  const multiZone = (zones?.length ?? 0) > 0;
  // Mutable, and seeded with the defaultZone, so a zone created on demand is
  // remembered (repeat records hit the fast path) and the pre-existing
  // configured/default zones are never re-created.
  const knownZones = [...new Set([...(zones ?? []), ...(defaultZone ? [defaultZone] : [])])];

  let sessionToken: string | null = null;
  async function getToken(): Promise<string> {
    if (!sessionToken) {
      sessionToken = await technitiumLogin(fetchImpl, baseUrl, adminPassword);
    }
    return sessionToken;
  }

  /**
   * Which zone a request targets: an explicit `request.zone` wins; in multi-zone
   * mode, longest-suffix-match against the known zones, else the host's
   * registrable parent domain (ISS-0029) — apt.celilo.computer → celilo.computer
   * — which `ensureZone` creates on demand; in single-zone mode, the defaultZone.
   * Never throws: a host outside the pre-configured zones gets its own
   * split-horizon zone instead of a rejection.
   */
  function zoneForHost(host: string, requestZone: string | undefined): string {
    if (requestZone) return requestZone;
    if (multiZone) {
      return deriveZone(host, knownZones) ?? registrableDomain(host);
    }
    return defaultZone ?? registrableDomain(host);
  }

  /**
   * Create a Primary split-horizon zone if Technitium isn't already
   * authoritative for it. Idempotent (tolerates "already exists"); records the
   * zone in `knownZones` so later records skip the create call.
   */
  async function ensureZone(zone: string, token: string): Promise<void> {
    if (knownZones.includes(zone)) return;
    try {
      await technitiumApi(fetchImpl, baseUrl, 'zones/create', token, {
        zone,
        type: 'Primary',
      });
      logger.info(`Created internal split-horizon zone '${zone}' on demand`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (!msg.includes('already exists')) throw error;
    }
    knownZones.push(zone);
  }

  return {
    async registerRecord(request) {
      const token = await getToken();
      const zone = zoneForHost(request.host, request.zone);
      // Only auto-create a zone we RESOLVED. An explicit request.zone is the
      // caller's contract — trust it exists (matches pre-ISS-0029 behaviour).
      if (!request.zone) await ensureZone(zone, token);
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
      const token = await getToken();
      // No ensureZone on delete — if the zone doesn't exist, the record is
      // already gone (tolerated below alongside missing-record errors).
      const zone = zoneForHost(request.host, request.zone);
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
        if (
          msg.includes('was not found') ||
          msg.includes('does not exist') ||
          msg.includes('No such zone') ||
          msg.includes('does not exist for')
        ) {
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
  handler: ({ config, secrets, systems, logger }) => {
    // The Technitium server's own host (v2/MODULE_SYSTEMS_ADDRESSING.md) —
    // ipv4_address is already CIDR-stripped.
    const containerIp = systems[0]?.ipv4_address ?? '';
    const baseUrl = `http://${containerIp}:5380`;

    return createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl,
      adminPassword: secrets.admin_password,
      defaultZone: config.domain,
      // Wire the full authoritative zone set so a record like
      // `www.celilo.computer` is added to the celilo.computer zone, not the
      // primary `domain` (v2/INTERNAL_DNS_DHCP_AND_SPLIT_HORIZON.md D2).
      zones: zonesFromConfig(config),
      logger,
    });
  },
});
