import { describe, expect, test } from 'bun:test';
import { createMockFetcher } from '@celilo/capabilities';
import {
  addPortForward,
  buildAddPortForwardBody,
  extractParam,
  getPublicIp,
  listPortForwards,
  parsePortMappings,
  routerLogin,
  routerLogout,
} from './router-api';

// `find` is typed as possibly-undefined; in these assertions an absent call IS
// the failure, so surface it as one instead of a non-null assertion.
function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`expected ${what}, but it was never made`);
  return value;
}

describe('extractParam', () => {
  test('returns value when parameter exists', () => {
    const data = {
      Objects: [{ Param: [{ ParamName: 'IPAddress', ParamValue: '203.0.113.5' }] }],
    };
    expect(extractParam(data, 'IPAddress')).toBe('203.0.113.5');
  });

  test('throws when no objects returned', () => {
    expect(() => extractParam({ Objects: [] }, 'X')).toThrow('No objects in router response');
  });

  test('throws when parameter not found', () => {
    const data = {
      Objects: [{ Param: [{ ParamName: 'Other', ParamValue: 'x' }] }],
    };
    expect(() => extractParam(data, 'Missing')).toThrow("Parameter 'Missing' not found");
  });

  test('skips objects with no Param array', () => {
    const data = {
      Objects: [
        {}, // no Param
        { Param: [{ ParamName: 'IPAddress', ParamValue: '1.1.1.1' }] },
      ],
    };
    expect(extractParam(data, 'IPAddress')).toBe('1.1.1.1');
  });
});

describe('parsePortMappings', () => {
  test('returns empty when Objects missing', () => {
    expect(parsePortMappings({})).toEqual([]);
  });

  test('parses single port mapping with defaults', () => {
    const data = {
      Objects: [
        {
          ObjName: 'Device.NAT.PortMapping.1.',
          Param: [
            { ParamName: 'ExternalPort', ParamValue: '80' },
            { ParamName: 'InternalPort', ParamValue: '80' },
            { ParamName: 'InternalClient', ParamValue: '10.0.10.10' },
            { ParamName: 'Protocol', ParamValue: 'TCP' },
            { ParamName: 'Description', ParamValue: 'Caddy HTTP' },
            { ParamName: 'Enable', ParamValue: '1' },
            { ParamName: 'X_AXON_Via', ParamValue: 'UI' },
          ],
        },
      ],
    };

    const rules = parsePortMappings(data);
    expect(rules).toHaveLength(1);
    expect(rules[0]).toEqual({
      objName: 'Device.NAT.PortMapping.1.',
      externalPort: 80,
      externalPortEnd: undefined,
      internalPort: 80,
      internalIp: '10.0.10.10',
      protocol: 'TCP',
      description: 'Caddy HTTP',
      enabled: true,
      via: 'UI',
    });
  });

  test('parses port range when ExternalPortEndRange present', () => {
    const data = {
      Objects: [
        {
          ObjName: 'Device.NAT.PortMapping.2.',
          Param: [
            { ParamName: 'ExternalPort', ParamValue: '1000' },
            { ParamName: 'ExternalPortEndRange', ParamValue: '1005' },
            { ParamName: 'InternalPort', ParamValue: '1000' },
            { ParamName: 'InternalClient', ParamValue: '10.0.10.10' },
          ],
        },
      ],
    };
    expect(parsePortMappings(data)[0].externalPortEnd).toBe(1005);
  });

  test('skips non-PortMapping entries', () => {
    const data = {
      Objects: [
        { ObjName: 'Device.Other.1.', Param: [{ ParamName: 'X', ParamValue: 'y' }] },
        { ObjName: 'Device.NAT.PortMapping.1.' }, // no Param — skipped by guard
      ],
    };
    expect(parsePortMappings(data)).toHaveLength(0);
  });

  // A router with ZERO port forwards does not answer with an empty Objects
  // array -- it answers with one object whose ObjName still satisfies the
  // startsWith guard, carrying a Failure param. Captured verbatim from a live
  // Q1000K (QKX002-06.01.25.00) whose Device.NAT reported
  // PortMappingNumberOfEntries=0. Without the guard this parses as one phantom
  // rule on port 0, and listExposedServices reports a forward that isn't there.
  test('returns empty for the Failure shape a router with no forwards returns', () => {
    const data = {
      Objects: [
        {
          ObjName: 'Device.NAT.PortMapping.',
          Param: [{ ParamName: 'Failure', ParamValue: 'Error Requested Object is Invalid' }],
        },
      ],
    };
    expect(parsePortMappings(data)).toEqual([]);
  });
});

describe('buildAddPortForwardBody', () => {
  test('emits fields in router-required order', () => {
    const body = buildAddPortForwardBody({
      externalPort: 443,
      internalPort: 443,
      internalIp: '192.168.0.253',
      protocol: 'TCP',
      description: 'Caddy HTTPS',
    });

    expect(body.split('&')).toEqual([
      'Object=Device.NAT.PortMapping',
      'Operation=Add',
      'AllInterfaces=0',
      'RemoteHost=',
      'X_AXON_INTERFACE=wan',
      'ExternalPort=443',
      'ExternalPortEndRange=443',
      'InternalPort=443',
      'InternalClient=192.168.0.253',
      'Enable=1',
      'Description=Caddy_HTTPS',
      'X_AXON_Via=UI',
      'Protocol=TCP',
    ]);
  });

  test('sanitizes description (strips unsafe chars)', () => {
    const body = buildAddPortForwardBody({
      externalPort: 80,
      internalPort: 80,
      internalIp: '10.0.0.1',
      protocol: 'TCP',
      description: 'Hello World! / port@80',
    });
    const descField = must(
      body.split('&').find((p) => p.startsWith('Description=')),
      'a Description= field',
    );
    expect(descField).toBe('Description=Hello_World____port_80');
  });

  test('uses externalPortEnd when a range is specified', () => {
    const body = buildAddPortForwardBody({
      externalPort: 10000,
      externalPortEnd: 10099,
      internalPort: 10000,
      internalIp: '10.0.0.1',
      protocol: 'TCP',
      description: 'range',
    });
    expect(body).toContain('ExternalPortEndRange=10099');
  });
});

describe('routerLogin', () => {
  test('returns session from Set-Cookie header', async () => {
    const { fetch } = createMockFetcher([
      {
        match: '/cgi/cgi_action',
        status: 200,
        headers: { 'set-cookie': 'Session-Id=abc123; Path=/' },
      },
    ]);

    const session = await routerLogin('192.168.0.1', 'admin', 'pw', fetch);

    expect(session.sessionId).toBe('abc123');
    expect(session.baseUrl).toBe('https://192.168.0.1');
  });

  test('falls back to SessionId in JSON body when no cookie', async () => {
    const { fetch } = createMockFetcher([
      {
        match: '/cgi/cgi_action',
        status: 200,
        body: { SessionId: 'xyz789' },
      },
    ]);

    const session = await routerLogin('192.168.0.1', 'admin', 'pw', fetch);
    expect(session.sessionId).toBe('xyz789');
  });

  test('maps HTTP 444 to "invalid credentials"', async () => {
    const { fetch } = createMockFetcher([{ match: '/cgi/cgi_action', status: 444 }]);
    await expect(routerLogin('192.168.0.1', 'admin', 'pw', fetch)).rejects.toThrow(
      /invalid credentials.*HTTP 444/,
    );
  });

  test('throws on other non-2xx responses', async () => {
    const { fetch } = createMockFetcher([{ match: '/cgi/cgi_action', status: 500 }]);
    await expect(routerLogin('192.168.0.1', 'admin', 'pw', fetch)).rejects.toThrow(/HTTP 500/);
  });
});

describe('routerLogout', () => {
  test('swallows errors (best-effort)', async () => {
    const { fetch } = createMockFetcher([{ match: '/cgi/cgi_action', status: 500 }]);
    const session = {
      baseUrl: 'https://192.168.0.1',
      sessionId: 'abc',
      fetchImpl: fetch,
    };

    // Should not throw
    await routerLogout(session);
  });
});

describe('getPublicIp + routerGet (integration-style)', () => {
  test('extracts IPAddress from Device.IP.Interface.3', async () => {
    const { fetch, calls } = createMockFetcher([
      {
        match: 'Device.IP.Interface.3.IPv4Address.1.',
        body: {
          Objects: [{ Param: [{ ParamName: 'IPAddress', ParamValue: '203.0.113.5' }] }],
        },
      },
    ]);
    const session = { baseUrl: 'https://router', sessionId: 's', fetchImpl: fetch };

    const ip = await getPublicIp(session);

    expect(ip).toBe('203.0.113.5');
    expect(calls[0].url).toContain('cgi_get?Object=');
    expect((calls[0].init?.headers as Record<string, string>)?.Cookie).toBe('Session-Id=s');
  });
});

describe('listPortForwards', () => {
  test('returns typed rules from the router response', async () => {
    const { fetch } = createMockFetcher([
      {
        match: 'Device.NAT.PortMapping.',
        body: {
          Objects: [
            {
              ObjName: 'Device.NAT.PortMapping.1.',
              Param: [
                { ParamName: 'ExternalPort', ParamValue: '443' },
                { ParamName: 'InternalPort', ParamValue: '443' },
                { ParamName: 'InternalClient', ParamValue: '10.0.10.10' },
                { ParamName: 'Protocol', ParamValue: 'TCP' },
                { ParamName: 'Description', ParamValue: 'Caddy' },
                { ParamName: 'Enable', ParamValue: '1' },
                { ParamName: 'X_AXON_Via', ParamValue: 'UI' },
              ],
            },
          ],
        },
      },
    ]);
    const session = { baseUrl: 'https://router', sessionId: 's', fetchImpl: fetch };

    const rules = await listPortForwards(session);
    expect(rules).toHaveLength(1);
    expect(rules[0].externalPort).toBe(443);
  });
});

describe('addPortForward', () => {
  test('POSTs the ordered body with X-Requested-With header', async () => {
    const { fetch, calls } = createMockFetcher([{ match: 'cgi_set', body: { Result: 'OK' } }]);
    const session = { baseUrl: 'https://router', sessionId: 's', fetchImpl: fetch };

    await addPortForward(session, {
      externalPort: 80,
      internalPort: 80,
      internalIp: '10.0.10.10',
      protocol: 'TCP',
      description: 'test',
    });

    expect(calls[0].init?.method).toBe('POST');
    expect((calls[0].init?.headers as Record<string, string>)?.['X-Requested-With']).toBe(
      'XMLHttpRequest',
    );
    const body = calls[0].init?.body as string;
    expect(body).toContain('ExternalPort=80');
    expect(body).toContain('Protocol=TCP');
  });

  test('throws on non-2xx', async () => {
    const { fetch } = createMockFetcher([{ match: 'cgi_set', status: 500 }]);
    const session = { baseUrl: 'https://router', sessionId: 's', fetchImpl: fetch };

    await expect(
      addPortForward(session, {
        externalPort: 80,
        internalPort: 80,
        internalIp: '10.0.10.10',
        protocol: 'TCP',
        description: 'test',
      }),
    ).rejects.toThrow(/HTTP 500/);
  });
});
