/**
 * Axon Networks Q1000K Router API Client
 *
 * Handles authentication and API calls to the router's REST API.
 * Uses session-based cookie auth with proper logout on completion.
 *
 * API Endpoints:
 *   /cgi/cgi_action - Authentication (login/logout)
 *   /cgi/cgi_get    - Read configuration objects
 *   /cgi/cgi_set    - Modify configuration objects
 *
 * Every function reads `fetchImpl` from the RouterSession so unit tests
 * can substitute a mock without monkey-patching globals.
 *
 * This is a fork of `modules/greenwave` (GreenWave C4000XG). The wire protocol
 * and the TR-181 object paths are identical; only the vendor extension prefix
 * differs.
 *
 * Kept as a separate module rather than one module with a vendor-prefix setting
 * so the C4000XG's behavior does not come to depend on code paths exercised only
 * by the Q1000K. The cost is real and accepted: this file and its siblings are
 * duplicated, so a protocol fix must be made twice. Extract a shared package
 * when a THIRD device appears, or the first time a bug has to be fixed in both
 * — not before; today's symmetry is not yet evidence of a pattern.
 */

import type { Fetcher } from '@celilo/capabilities';

// Router uses self-signed TLS certificate
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

/**
 * Vendor extension prefix for TR-181 parameters on this device family.
 *
 * The C4000XG spelled these two parameters `X_LANTIQ_COM_INTERFACE` (the Lantiq
 * chipset vendor) and `X_GWS_Via` (GreenWave Systems). Axon firmware uses a
 * single `X_AXON_` prefix for both. Confirmed against a live Q1000K
 * (QKX002-06.01.25.00): `Device.NAT.X_AXON_DMZ` and
 * `Device.IP.Interface.1.X_AXON_WANConnection.` exist on the device, and the
 * router's own web UI posts `X_AXON_INTERFACE=wan` / `X_AXON_Via=UI`.
 *
 * This constant is the ONLY intended divergence from modules/greenwave. Keep it
 * that way: `diff -r modules/greenwave/scripts modules/axon/scripts` should show
 * this block, the derived names below, and renamed identifiers — nothing else.
 */
export const VENDOR_PREFIX = 'X_AXON_';

/** Selects which WAN interface an added port forward binds to. */
export const PARAM_INTERFACE = `${VENDOR_PREFIX}INTERFACE`;

/** Provenance tag the router stores on each rule ("UI", "UPnP", "Ansible", …). */
export const PARAM_VIA = `${VENDOR_PREFIX}Via`;

export interface RouterSession {
  baseUrl: string;
  sessionId: string;
  /** HTTP client used for every subsequent call on this session. */
  fetchImpl: Fetcher;
}

export interface PortForward {
  externalPort: number;
  externalPortEnd?: number;
  internalPort: number;
  internalIp: string;
  protocol: 'TCP' | 'UDP' | 'TCP/UDP';
  description: string;
  enabled?: boolean;
}

export interface RouterPortForward extends PortForward {
  objName: string;
  via: string; // "Ansible", "WebUI", "UPnP", etc.
}

/**
 * Login to the router and get a session.
 *
 * `fetchImpl` is optional; omit it in production (uses the global fetch)
 * and inject a mock in tests.
 */
export async function routerLogin(
  routerIp: string,
  username: string,
  password: string,
  fetchImpl: Fetcher = fetch,
): Promise<RouterSession> {
  const baseUrl = `https://${routerIp}`;

  const response = await fetchImpl(`${baseUrl}/cgi/cgi_action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username, password }),
  });

  if (!response.ok) {
    if (response.status === 444) {
      throw new Error('Router login failed: invalid credentials (HTTP 444)');
    }
    throw new Error(`Router login failed: HTTP ${response.status}`);
  }

  const setCookie = response.headers.get('set-cookie') || '';
  const sessionMatch = setCookie.match(/Session-Id=([^;]+)/);

  if (!sessionMatch) {
    const data = (await response.json()) as { SessionId?: string; Result?: string };
    if (data.SessionId) {
      return { baseUrl, sessionId: data.SessionId, fetchImpl };
    }
    throw new Error('Router login failed: no session cookie returned');
  }

  return { baseUrl, sessionId: sessionMatch[1], fetchImpl };
}

export async function routerLogout(session: RouterSession): Promise<void> {
  try {
    await session.fetchImpl(`${session.baseUrl}/cgi/cgi_action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: `Session-Id=${session.sessionId}`,
      },
      body: new URLSearchParams({ logout: 'true' }),
    });
  } catch {
    // Best effort logout
  }
}

export async function routerGet(
  session: RouterSession,
  objectPath: string,
): Promise<Record<string, unknown>> {
  const url = `${session.baseUrl}/cgi/cgi_get?Object=${encodeURIComponent(objectPath)}`;

  const response = await session.fetchImpl(url, {
    headers: { Cookie: `Session-Id=${session.sessionId}` },
  });

  if (!response.ok) {
    throw new Error(`Router GET failed: HTTP ${response.status}`);
  }

  return (await response.json()) as Record<string, unknown>;
}

export async function routerSet(
  session: RouterSession,
  objectPath: string,
  values: Record<string, string>,
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({ Object: objectPath, ...values });

  const response = await session.fetchImpl(`${session.baseUrl}/cgi/cgi_set`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: `Session-Id=${session.sessionId}`,
    },
    body: params,
  });

  if (!response.ok) {
    throw new Error(`Router SET failed: HTTP ${response.status}`);
  }

  return (await response.json()) as Record<string, unknown>;
}

export async function routerAdd(
  session: RouterSession,
  objectPath: string,
  values: Record<string, string>,
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({ Object: objectPath, Operation: 'Add', ...values });

  const response = await session.fetchImpl(`${session.baseUrl}/cgi/cgi_set`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: `Session-Id=${session.sessionId}`,
    },
    body: params,
  });

  if (!response.ok) {
    throw new Error(`Router ADD failed: HTTP ${response.status}`);
  }

  return (await response.json()) as Record<string, unknown>;
}

/**
 * Get the router's WAN public IP address
 *
 * The WAN interface is Interface.3 on the Q1000K too — `eth0.8.201`, DHCP.
 * Note this index is positional and nothing guarantees a firmware push keeps
 * it; deriving it from `Device.IP.Interface.` is tracked as a follow-up.
 */
export async function getPublicIp(session: RouterSession): Promise<string> {
  const data = await routerGet(session, 'Device.IP.Interface.3.IPv4Address.1.');
  return extractParam(data, 'IPAddress');
}

/**
 * Extract a parameter value from a router API response
 *
 * Response format: { Objects: [{ Param: [{ ParamName, ParamValue }] }] }
 */
export function extractParam(data: Record<string, unknown>, paramName: string): string {
  const objects = data.Objects as Array<{
    Param?: Array<{ ParamName: string; ParamValue: string }>;
  }>;

  if (!objects || objects.length === 0) {
    throw new Error('No objects in router response');
  }

  for (const obj of objects) {
    if (!obj.Param) continue;
    const param = obj.Param.find((p) => p.ParamName === paramName);
    if (param) return param.ParamValue;
  }

  throw new Error(`Parameter '${paramName}' not found in router response`);
}

/** Parse the raw Device.NAT.PortMapping response into typed RouterPortForward records. */
export function parsePortMappings(data: Record<string, unknown>): RouterPortForward[] {
  const objects = data.Objects as Array<{
    ObjName: string;
    Param?: Array<{ ParamName: string; ParamValue: string }>;
  }>;

  if (!objects) return [];

  const rules: RouterPortForward[] = [];
  for (const obj of objects) {
    if (!obj.Param || !obj.ObjName.startsWith('Device.NAT.PortMapping.')) continue;

    const v: Record<string, string> = {};
    for (const p of obj.Param) v[p.ParamName] = p.ParamValue;

    // An EMPTY port-forward table is not an empty Objects array on this
    // firmware -- it is one object carrying a Failure param:
    //   ObjName: "Device.NAT.PortMapping.",
    //   Param:   [{ ParamName: "Failure",
    //               ParamValue: "Error Requested Object is Invalid" }]
    // That ObjName satisfies the startsWith guard above, so without this check
    // a freshly-provisioned router parses as one phantom rule on port 0.
    if (v.Failure !== undefined) continue;

    rules.push({
      objName: obj.ObjName,
      externalPort: Number.parseInt(v.ExternalPort || '0'),
      externalPortEnd: v.ExternalPortEndRange ? Number.parseInt(v.ExternalPortEndRange) : undefined,
      internalPort: Number.parseInt(v.InternalPort || '0'),
      internalIp: v.InternalClient || '',
      protocol: (v.Protocol || 'TCP') as 'TCP' | 'UDP' | 'TCP/UDP',
      description: v.Description || '',
      enabled: v.Enable !== '0',
      via: v[PARAM_VIA] || 'Unknown',
    });
  }

  return rules;
}

export async function listPortForwards(session: RouterSession): Promise<RouterPortForward[]> {
  const data = await routerGet(session, 'Device.NAT.PortMapping.');
  return parsePortMappings(data);
}

/**
 * Build the exact body string the router expects for an ADD port-forward
 * call. The router is order-sensitive: RemoteHost and the interface selector
 * must come before the port fields. Description is sanitized to match what
 * the web UI accepts.
 *
 * Field order here mirrors what the Q1000K's own web UI posts.
 */
export function buildAddPortForwardBody(forward: PortForward): string {
  const desc = forward.description.replace(/[^a-zA-Z0-9_-]/g, '_');
  return [
    'Object=Device.NAT.PortMapping',
    'Operation=Add',
    'AllInterfaces=0',
    'RemoteHost=',
    `${PARAM_INTERFACE}=wan`,
    `ExternalPort=${forward.externalPort}`,
    `ExternalPortEndRange=${forward.externalPortEnd || forward.externalPort}`,
    `InternalPort=${forward.internalPort}`,
    `InternalClient=${forward.internalIp}`,
    'Enable=1',
    `Description=${desc}`,
    `${PARAM_VIA}=UI`,
    `Protocol=${forward.protocol}`,
  ].join('&');
}

export async function addPortForward(
  session: RouterSession,
  forward: PortForward,
): Promise<Record<string, unknown>> {
  const body = buildAddPortForwardBody(forward);

  const response = await session.fetchImpl(`${session.baseUrl}/cgi/cgi_set`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: `Session-Id=${session.sessionId}`,
      'X-Requested-With': 'XMLHttpRequest',
    },
    body,
  });

  if (!response.ok) {
    throw new Error(`Router ADD port forward failed: HTTP ${response.status}`);
  }

  return (await response.json()) as Record<string, unknown>;
}
