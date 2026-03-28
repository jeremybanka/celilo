/**
 * GreenWave C4000XG Router API Client
 *
 * Handles authentication and API calls to the router's REST API.
 * Uses session-based cookie auth with proper logout on completion.
 *
 * API Endpoints:
 *   /cgi/cgi_action - Authentication (login/logout)
 *   /cgi/cgi_get    - Read configuration objects
 *   /cgi/cgi_set    - Modify configuration objects
 */

// Router uses self-signed TLS certificate
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

export interface RouterSession {
  baseUrl: string;
  sessionId: string;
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
 * Login to the router and get a session
 */
export async function routerLogin(
  routerIp: string,
  username: string,
  password: string,
): Promise<RouterSession> {
  const baseUrl = `https://${routerIp}`;

  const response = await fetch(`${baseUrl}/cgi/cgi_action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      username,
      password,
    }),
  });

  if (!response.ok) {
    if (response.status === 444) {
      throw new Error('Router login failed: invalid credentials (HTTP 444)');
    }
    throw new Error(`Router login failed: HTTP ${response.status}`);
  }

  // Session ID comes from Set-Cookie header
  const setCookie = response.headers.get('set-cookie') || '';
  const sessionMatch = setCookie.match(/Session-Id=([^;]+)/);

  if (!sessionMatch) {
    // Try response body as fallback
    const data = (await response.json()) as { SessionId?: string; Result?: string };
    if (data.SessionId) {
      return { baseUrl, sessionId: data.SessionId };
    }
    throw new Error('Router login failed: no session cookie returned');
  }

  return { baseUrl, sessionId: sessionMatch[1] };
}

/**
 * Logout from the router (always call this, even on error)
 */
export async function routerLogout(session: RouterSession): Promise<void> {
  try {
    await fetch(`${session.baseUrl}/cgi/cgi_action`, {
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

/**
 * Get a configuration object from the router
 */
export async function routerGet(
  session: RouterSession,
  objectPath: string,
): Promise<Record<string, unknown>> {
  const url = `${session.baseUrl}/cgi/cgi_get?Object=${encodeURIComponent(objectPath)}`;

  const response = await fetch(url, {
    headers: { Cookie: `Session-Id=${session.sessionId}` },
  });

  if (!response.ok) {
    throw new Error(`Router GET failed: HTTP ${response.status}`);
  }

  return (await response.json()) as Record<string, unknown>;
}

/**
 * Set a configuration object on the router
 */
export async function routerSet(
  session: RouterSession,
  objectPath: string,
  values: Record<string, string>,
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({
    Object: objectPath,
    ...values,
  });

  const response = await fetch(`${session.baseUrl}/cgi/cgi_set`, {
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

/**
 * Add an object (e.g., port forward rule) to the router
 */
export async function routerAdd(
  session: RouterSession,
  objectPath: string,
  values: Record<string, string>,
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({
    Object: objectPath,
    Operation: 'Add',
    ...values,
  });

  const response = await fetch(`${session.baseUrl}/cgi/cgi_set`, {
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
 * The WAN interface is Interface.3 (PPPoE) on the GreenWave C4000XG.
 * Response format: { Objects: [{ ObjName, Param: [{ ParamName, ParamValue }] }] }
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
    throw new Error(`No objects in router response`);
  }

  for (const obj of objects) {
    if (!obj.Param) continue;
    const param = obj.Param.find((p) => p.ParamName === paramName);
    if (param) return param.ParamValue;
  }

  throw new Error(`Parameter '${paramName}' not found in router response`);
}

/**
 * List current port forwarding rules from the router
 *
 * Response format: { Objects: [{ ObjName, Param: [{ ParamName, ParamValue }] }] }
 */
export async function listPortForwards(session: RouterSession): Promise<RouterPortForward[]> {
  const data = await routerGet(session, 'Device.NAT.PortMapping.');
  const rules: RouterPortForward[] = [];

  const objects = data.Objects as Array<{
    ObjName: string;
    Param?: Array<{ ParamName: string; ParamValue: string }>;
  }>;

  if (!objects) return rules;

  for (const obj of objects) {
    if (!obj.Param || !obj.ObjName.startsWith('Device.NAT.PortMapping.')) continue;

    // Convert Param array to a key-value map
    const v: Record<string, string> = {};
    for (const p of obj.Param) {
      v[p.ParamName] = p.ParamValue;
    }

    rules.push({
      objName: obj.ObjName,
      externalPort: Number.parseInt(v.ExternalPort || '0'),
      externalPortEnd: v.ExternalPortEndRange ? Number.parseInt(v.ExternalPortEndRange) : undefined,
      internalPort: Number.parseInt(v.InternalPort || '0'),
      internalIp: v.InternalClient || '',
      protocol: (v.Protocol || 'TCP') as 'TCP' | 'UDP' | 'TCP/UDP',
      description: v.Description || '',
      enabled: v.Enable !== '0',
      via: v.X_GWS_Via || 'Unknown',
    });
  }

  return rules;
}

/**
 * Add a port forwarding rule to the router
 */
export async function addPortForward(
  session: RouterSession,
  forward: PortForward,
): Promise<Record<string, unknown>> {
  // The router requires exact parameter order and headers matching the web UI.
  // Key: RemoteHost and X_LANTIQ_COM_INTERFACE before ports, no trailing &,
  // X-Requested-With header, and X_GWS_Via=UI.
  const desc = forward.description.replace(/[^a-zA-Z0-9_-]/g, '_');
  const body = [
    'Object=Device.NAT.PortMapping',
    'Operation=Add',
    'AllInterfaces=0',
    'RemoteHost=',
    'X_LANTIQ_COM_INTERFACE=wan',
    `ExternalPort=${forward.externalPort}`,
    `ExternalPortEndRange=${forward.externalPortEnd || forward.externalPort}`,
    `InternalPort=${forward.internalPort}`,
    `InternalClient=${forward.internalIp}`,
    'Enable=1',
    `Description=${desc}`,
    'X_GWS_Via=UI',
    `Protocol=${forward.protocol}`,
  ].join('&');

  const response = await fetch(`${session.baseUrl}/cgi/cgi_set`, {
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

/**
 * Flatten nested router API response into a map of object paths to values
 */
function flattenRouterResponse(
  data: Record<string, unknown>,
  prefix = '',
): Record<string, Record<string, string>> {
  const result: Record<string, Record<string, string>> = {};

  for (const [key, value] of Object.entries(data)) {
    const path = prefix ? `${prefix}.${key}` : key;

    if (value && typeof value === 'object' && !Array.isArray(value)) {
      // Check if this looks like a leaf object (has string values)
      const entries = Object.entries(value as Record<string, unknown>);
      const isLeaf = entries.some(([, v]) => typeof v === 'string');

      if (isLeaf) {
        result[path] = {};
        for (const [k, v] of entries) {
          if (typeof v === 'string') {
            result[path][k] = v;
          }
        }
      } else {
        // Recurse
        const nested = flattenRouterResponse(value as Record<string, unknown>, path);
        Object.assign(result, nested);
      }
    }
  }

  return result;
}
