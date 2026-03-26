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
      Action: 'Login',
      Username: username,
      Password: password,
    }),
    // Router uses self-signed cert
    // @ts-expect-error - Bun supports rejectUnauthorized
    tls: { rejectUnauthorized: false },
  });

  if (!response.ok) {
    throw new Error(`Router login failed: HTTP ${response.status}`);
  }

  const data = (await response.json()) as { SessionId?: string; Result?: string };

  if (!data.SessionId) {
    throw new Error(`Router login failed: ${data.Result || 'No session ID returned'}`);
  }

  return { baseUrl, sessionId: data.SessionId };
}

/**
 * Logout from the router (always call this, even on error)
 */
export async function routerLogout(session: RouterSession): Promise<void> {
  try {
    await fetch(`${session.baseUrl}/cgi/cgi_action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        Action: 'Logout',
        SessionId: session.sessionId,
      }),
      // @ts-expect-error - Bun supports rejectUnauthorized
      tls: { rejectUnauthorized: false },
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
  const url = `${session.baseUrl}/cgi/cgi_get?Object=${encodeURIComponent(objectPath)}&SessionId=${session.sessionId}`;

  const response = await fetch(url, {
    // @ts-expect-error - Bun supports rejectUnauthorized
    tls: { rejectUnauthorized: false },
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
    SessionId: session.sessionId,
    ...values,
  });

  const response = await fetch(`${session.baseUrl}/cgi/cgi_set`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params,
    // @ts-expect-error - Bun supports rejectUnauthorized
    tls: { rejectUnauthorized: false },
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
    SessionId: session.sessionId,
    Operation: 'Add',
    ...values,
  });

  const response = await fetch(`${session.baseUrl}/cgi/cgi_set`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params,
    // @ts-expect-error - Bun supports rejectUnauthorized
    tls: { rejectUnauthorized: false },
  });

  if (!response.ok) {
    throw new Error(`Router ADD failed: HTTP ${response.status}`);
  }

  return (await response.json()) as Record<string, unknown>;
}

/**
 * Get the router's WAN public IP address
 */
export async function getPublicIp(session: RouterSession): Promise<string> {
  const data = await routerGet(session, 'Device.IP.Interface.1.IPv4Address.1.');
  // Navigate the TR-181 data model response
  const iface = data?.Device as Record<string, unknown>;
  const ip = iface?.IP as Record<string, unknown>;
  const iface1 = ip?.Interface as Record<string, unknown>;
  const addr = iface1?.['1'] as Record<string, unknown>;
  const ipv4 = addr?.IPv4Address as Record<string, unknown>;
  const entry = ipv4?.['1'] as Record<string, unknown>;
  const address = entry?.IPAddress as string;

  if (!address) {
    // Try flat response format
    const flatKey = Object.keys(data).find((k) => k.includes('IPAddress'));
    if (flatKey) {
      return data[flatKey] as string;
    }
    throw new Error('Could not find public IP in router response');
  }

  return address;
}

/**
 * List current port forwarding rules from the router
 */
export async function listPortForwards(session: RouterSession): Promise<RouterPortForward[]> {
  const data = await routerGet(session, 'Device.NAT.PortMapping.');
  const rules: RouterPortForward[] = [];

  // The response contains numbered entries like Device.NAT.PortMapping.1., .2., etc.
  // Parse them into structured objects
  const entries = flattenRouterResponse(data);

  for (const [objName, values] of Object.entries(entries)) {
    if (!objName.startsWith('Device.NAT.PortMapping.')) continue;

    const v = values as Record<string, string>;
    rules.push({
      objName,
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
): Promise<void> {
  await routerAdd(session, 'Device.NAT.PortMapping.', {
    Enable: '1',
    Protocol: forward.protocol,
    ExternalPort: String(forward.externalPort),
    ExternalPortEndRange: String(forward.externalPortEnd || forward.externalPort),
    InternalPort: String(forward.internalPort),
    InternalClient: forward.internalIp,
    Description: forward.description,
    X_GWS_Via: 'Ansible',
  });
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
