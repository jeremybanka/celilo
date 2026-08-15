/**
 * dns_internal Capability Functions for Technitium DNS Server
 *
 * Registers / deletes DNS records via Technitium's HTTP API using session-
 * based auth (login with admin credentials). The HTTP seam is injectable
 * so unit tests can assert on exact URLs without making real requests.
 */

import { defineCapabilityFunction, registrableDomain } from '@celilo/capabilities';
import type { DnsInternalCapability, Fetcher, HookLogger } from '@celilo/capabilities';
import type { TechnitiumConfig } from '../celilo/types';

interface TechnitiumSecrets {
  admin_password: string;
  [key: string]: string;
}

/**
 * Technitium's Split Horizon DNS app — needed to serve source-based
 * split-horizon answers (ISS-0156, openspec/specs/internal-dns-zone-views/spec.md). A
 * caddy-fronted hostname is served by an APP record (type=APP) whose
 * `recordData` maps client-network → answer, instead of a plain A record.
 * The store URL is stable; the app name is what Technitium lists it under.
 */
export const SPLIT_HORIZON_APP_NAME = 'Split Horizon';
export const SPLIT_HORIZON_APP_URL =
  'https://download.technitium.com/dns/apps/SplitHorizonApp-v11.zip';
const SPLIT_HORIZON_CLASS_PATH = 'SplitHorizon.SimpleAddress';

/** A segmented zone that has a configured subnet — gets a recordData entry. */
export interface ZoneSubnet {
  /** Zone name (dmz/app/secure/vpn). Unused in the JSON (the subnet is the key). */
  zone: string;
  /** The zone's client subnet in CIDR form (operator config, never hardcoded). */
  subnet: string;
}

export interface CreateTechnitiumDnsInternalDeps {
  fetchImpl: Fetcher;
  baseUrl: string;
  adminPassword: string;
  defaultZone: string | undefined;
  /**
   * Every zone Technitium is authoritative for (multi-domain split-horizon,
   * openspec/specs/internal-dns-split-horizon/spec.md D2). When a record request omits
   * `zone`, we longest-suffix-match the host against these. Optional: when
   * absent we fall back to `defaultZone` (single-zone behaviour).
   */
  zones?: string[];
  /**
   * Segmented zones (dmz/app/secure) with their client subnets, for source-based
   * split-horizon (ISS-0156). For a caddy-fronted host each subnet becomes a
   * Split Horizon recordData key answering caddy's zone-routable IP; in-zone
   * clients get that instead of the natIp default. Empty = no per-zone answers
   * (a fronted host then answers the natIp everywhere). Derived from the
   * firewall's network.<zone>.subnet.
   */
  zoneSubnets?: ZoneSubnet[];
  /**
   * Firewall zone-gateway IPs (ISS-0156). An `internal`-zone query reaching this
   * dmz resolver is NAT'd to the firewall's zone-gateway address, which sits
   * inside a protected subnet and would otherwise match that zone's recordData
   * entry; an explicit `<gw>/32` key answers the natIp instead so internal
   * clients aren't mistaken for in-zone hosts. Derived from network.<zone>.gateway.
   */
  gatewayIps?: string[];
  /** The `internal` zone subnet → answered the natIp (network.internal.subnet). */
  internalSubnet?: string;
  logger: HookLogger;
}

/**
 * Build the Split Horizon app's `recordData` JSON for a caddy-fronted host
 * (ISS-0156, openspec/specs/internal-dns-zone-views/spec.md). Maps each protected-zone subnet →
 * [caddyIp] (in-zone clients reach caddy at its zone-routable dmz IP); the
 * built-in `private`/`public` networks → [natIp] (LAN + everyone else reach it
 * only through the firewall DNAT); and each firewall zone-gateway as `<gw>/32` →
 * [natIp] (a more-specific entry so NAT'd internal traffic landing on a zone
 * gateway isn't treated as an in-zone host).
 *
 * Pure (Rule 10.1) and deterministic: subnet keys are emitted in zoneSubnets
 * order, then sorted gateway /32 keys, then `private`, then `public`, so an
 * unchanged desired state yields byte-identical JSON. Exported for unit testing.
 */
export function buildSplitHorizonAppData(
  zoneSubnets: ZoneSubnet[],
  caddyIp: string,
  natIp: string,
  gatewayIps: string[],
  internalSubnet?: string,
): string {
  const data: Record<string, string[]> = {};
  for (const z of zoneSubnets) {
    if (z.subnet.length > 0) data[z.subnet] = [caddyIp];
  }
  // Firewall zone-gateway /32s → natIp: an `internal` query reaching this dmz
  // resolver via the DNS-ingress DNAT is SNAT'd to the firewall's dmz gateway,
  // which lands inside the dmz subnet; the /32 wins (most-specific) so it gets
  // the natIp, not the in-zone answer (ISS-0156, confirmed via live probe).
  for (const gw of [...new Set(gatewayIps.filter((g) => g.length > 0))].sort()) {
    data[`${gw}/32`] = [natIp];
  }
  // The `internal` subnet → natIp (for a source-preserved internal client).
  if (internalSubnet && internalSubnet.length > 0) data[internalSubnet] = [natIp];
  // Catch-all for anything outside the managed zones. Deliberately NOT "private":
  // Technitium's SimpleAddress treats "private" as the whole RFC1918 group, which
  // SHADOWS the more-specific protected 10.x CIDRs (confirmed via live probe —
  // a 10.0.20.x app client matched "private" → natIp instead of its zone view).
  data.public = [natIp];
  return JSON.stringify(data);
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

/**
 * Every zone whose split-horizon view comes from a `network.<zone>.subnet`
 * config value, paired with the module variable that carries it.
 *
 * A TABLE rather than a run of `if`s, because the run of `if`s is where the
 * defect lived and could not be seen. `buildSplitHorizonAppData` — which turns
 * these into views — has always been thoroughly unit-tested, but those tests
 * hand it a `zoneSubnets` array. Two of the five entries could never actually be
 * produced: `vpn_subnet` and `secure_mgmt_subnet` derive from config keys whose
 * names contain a hyphen, and `$system:` derivation stopped at the first hyphen
 * and threw, swallowed because the variables are optional. So the suite proved
 * the rendering of views the fleet had never once rendered. Testing the
 * ASSEMBLY is the missing half (celilo#786).
 */
export const ZONE_SUBNET_SOURCES = [
  { zone: 'dmz', variable: 'dmz_subnet' },
  { zone: 'app', variable: 'app_subnet' },
  { zone: 'secure', variable: 'secure_subnet' },
  // WireGuard VPN clients route into the 10-net to reach this dmz resolver, so
  // they get the in-zone (caddy dmz) view — same as a protected zone — not the
  // natIp hairpin (#275). From network.control-plane-vpn.subnet.
  { zone: 'control-plane-vpn', variable: 'vpn_subnet' },
  // celilo's control plane. Mechanically like the VPN, but `secure-mgmt` is a
  // HOSTING zone rather than a pure-client range: the management server (and any
  // management-plane module) lives there and must resolve internal names to an
  // address it can actually reach, not the public record it would have to
  // hairpin. Without this entry the query matches no view at all.
  { zone: 'secure-mgmt', variable: 'secure_mgmt_subnet' },
] as const satisfies ReadonlyArray<{ zone: string; variable: keyof TechnitiumConfig }>;

/**
 * The zone→subnet pairs this install can serve a split-horizon view for.
 *
 * A zone whose subnet is unset is simply omitted: celilo defines a network only
 * when something needs it, so an absent one means the fleet has no such network,
 * not that a value went missing.
 */
export function buildZoneSubnets(config: TechnitiumConfig): ZoneSubnet[] {
  const zoneSubnets: ZoneSubnet[] = [];
  for (const source of ZONE_SUBNET_SOURCES) {
    const subnet = config[source.variable];
    if (typeof subnet === 'string' && subnet.length > 0) {
      zoneSubnets.push({ zone: source.zone, subnet });
    }
  }
  return zoneSubnets;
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

async function technitiumLogin(
  fetchImpl: Fetcher,
  baseUrl: string,
  password: string,
): Promise<string> {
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
  const {
    fetchImpl,
    baseUrl,
    adminPassword,
    defaultZone,
    zones,
    zoneSubnets,
    gatewayIps,
    internalSubnet,
    logger,
  } = deps;
  const segmentSubnets = zoneSubnets ?? [];
  const segmentGateways = gatewayIps ?? [];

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

  // Whether the "Split Horizon" DNS app has been confirmed installed this
  // session (cached like the token so each fronted register doesn't re-list).
  let splitHorizonReady = false;
  /**
   * Idempotently install Technitium's "Split Horizon" DNS app — required before
   * adding the APP records that serve source-based split-horizon (ISS-0156). No-op
   * if already installed.
   */
  async function ensureSplitHorizonApp(token: string): Promise<void> {
    if (splitHorizonReady) return;
    const listed = await technitiumApi(fetchImpl, baseUrl, 'apps/list', token, {});
    const apps = ((listed.response as { apps?: Array<{ name?: string }> })?.apps ?? []).map(
      (a) => a.name,
    );
    if (!apps.includes(SPLIT_HORIZON_APP_NAME)) {
      logger.info(`Installing Technitium "${SPLIT_HORIZON_APP_NAME}" app for split-horizon DNS`);
      await technitiumApi(fetchImpl, baseUrl, 'apps/downloadAndInstall', token, {
        name: SPLIT_HORIZON_APP_NAME,
        url: SPLIT_HORIZON_APP_URL,
      });
    }
    splitHorizonReady = true;
  }

  /** True on "record not found / zone missing" delete responses (tolerated). */
  function isAlreadyGone(error: unknown): boolean {
    const msg = error instanceof Error ? error.message : String(error);
    return (
      msg.includes('was not found') ||
      msg.includes('does not exist') ||
      msg.includes('No such zone') ||
      msg.includes('does not exist for') ||
      msg.includes('no such record exists') ||
      msg.includes('Cannot delete record') ||
      msg.includes('cannot be deleted')
    );
  }

  /** Delete a record type for a host, tolerating "already gone". */
  async function deleteRecordType(
    host: string,
    zone: string,
    token: string,
    params: Record<string, string>,
  ): Promise<void> {
    try {
      await technitiumApi(fetchImpl, baseUrl, 'zones/records/delete', token, {
        domain: host,
        zone,
        ...params,
      });
    } catch (error) {
      if (!isAlreadyGone(error)) throw error;
      logger.info(`Record already gone: ${host}`);
    }
  }

  return {
    async registerRecord(request) {
      const token = await getToken();
      const zone = zoneForHost(request.host, request.zone);
      // Only auto-create a zone we RESOLVED. An explicit request.zone is the
      // caller's contract — trust it exists (matches pre-ISS-0029 behaviour).
      if (!request.zone) await ensureZone(zone, token);

      // ISS-0156 split-horizon: a caddy-fronted host (zoneRoutableValue set and
      // distinct from the natIp default) is served by a "Split Horizon" APP
      // record — protected-zone clients get caddy's zone-routable IP, everyone
      // else (private/public) gets the natIp. A plain A record SHADOWS the APP
      // record (confirmed), so we add the APP record and DELETE any plain A.
      const fronted =
        typeof request.zoneRoutableValue === 'string' &&
        request.zoneRoutableValue.length > 0 &&
        request.zoneRoutableValue !== request.value;

      if (fronted && request.type === 'A') {
        await ensureSplitHorizonApp(token);
        const appData = buildSplitHorizonAppData(
          segmentSubnets,
          request.zoneRoutableValue as string,
          request.value,
          segmentGateways,
          internalSubnet,
        );
        logger.info(
          `Registering split-horizon APP record: ${request.host} → ${request.zoneRoutableValue} (in-zone) / ${request.value} (natIp) in zone ${zone}`,
        );
        await technitiumApi(fetchImpl, baseUrl, 'zones/records/add', token, {
          domain: request.host,
          zone,
          type: 'APP',
          appName: SPLIT_HORIZON_APP_NAME,
          classPath: SPLIT_HORIZON_CLASS_PATH,
          recordData: appData,
          overwrite: 'true',
        });
        // Remove the plain A so the APP record actually answers.
        await deleteRecordType(request.host, zone, token, {
          type: 'A',
          ipAddress: request.value,
        });
        return;
      }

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
        } else {
          throw error;
        }
      }
      // A host that was previously fronted keeps a stale APP record here, but a
      // plain A record SHADOWS the APP (confirmed), so the natIp answer wins —
      // de-fronting needs no extra cleanup call.
    },

    async deleteRecord(request) {
      const token = await getToken();
      // No ensureZone on delete — if the zone doesn't exist, the record is
      // already gone (tolerated by deleteRecordType).
      const zone = zoneForHost(request.host, request.zone);
      logger.info(`Deleting ${request.type} record: ${request.host} from zone ${zone}`);

      // Delete the plain record AND any split-horizon APP record for the host —
      // a fronted host has an APP record instead of an A (ISS-0156), so we must
      // clear both to fully deregister.
      await deleteRecordType(request.host, zone, token, {
        type: request.type,
        ipAddress: request.value,
      });
      if (request.type === 'A') {
        await deleteRecordType(request.host, zone, token, {
          type: 'APP',
          appName: SPLIT_HORIZON_APP_NAME,
          classPath: SPLIT_HORIZON_CLASS_PATH,
        });
      }
    },
  };
}

export default defineCapabilityFunction<'dns_internal', TechnitiumConfig, TechnitiumSecrets>({
  capability: 'dns_internal',
  handler: ({ config, secrets, systems, logger }) => {
    // The Technitium server's own host (openspec/specs/module-systems-addressing/spec.md) —
    // ipv4_address is already CIDR-stripped.
    const containerIp = systems[0]?.ipv4_address ?? '';
    const baseUrl = `http://${containerIp}:5380`;

    // Segmented-zone subnets/gateways for split-horizon APP records (ISS-0156),
    // derived from the firewall's network.<zone>.subnet/gateway via source:system
    // vars. See ZONE_SUBNET_SOURCES for the table and why it is one.
    const zoneSubnets = buildZoneSubnets(config);
    const gatewayIps = [config.dmz_gateway, config.app_gateway, config.secure_gateway].filter(
      (g): g is string => typeof g === 'string' && g.length > 0,
    );

    return createTechnitiumDnsInternal({
      fetchImpl: fetch,
      baseUrl,
      adminPassword: secrets.admin_password,
      defaultZone: config.domain,
      // Wire the full authoritative zone set so a record like
      // `www.celilo.computer` is added to the celilo.computer zone, not the
      // primary `domain` (openspec/specs/internal-dns-split-horizon/spec.md D2).
      zones: zonesFromConfig(config),
      zoneSubnets,
      gatewayIps,
      internalSubnet: config.internal_subnet,
      logger,
    });
  },
});
