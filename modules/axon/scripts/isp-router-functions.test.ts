import { describe, expect, test } from 'bun:test';
import { createMockFetcher } from '@celilo/capabilities';
import type { MockFetchResponse } from '@celilo/capabilities';
import { createIspRouter, withRequestTimeout } from './isp-router-functions';

// `find` is typed as possibly-undefined; in these assertions an absent call IS
// the failure, so surface it as one instead of a non-null assertion.
function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`expected ${what}, but it was never made`);
  return value;
}

const creds = {
  routerIp: '192.168.0.1',
  routerUsername: 'admin',
  routerPassword: 'pw',
};

const loginOk: MockFetchResponse = {
  match: '/cgi/cgi_action',
  headers: { 'set-cookie': 'Session-Id=s' },
};

function portMappingResponse(
  rules: Array<Partial<Record<string, string>>>,
  opts: { once?: boolean } = {},
): MockFetchResponse {
  return {
    match: 'Device.NAT.PortMapping.',
    once: opts.once,
    body: {
      Objects: rules.map((r, i) => ({
        ObjName: `Device.NAT.PortMapping.${i + 1}.`,
        Param: Object.entries(r).map(([ParamName, ParamValue]) => ({ ParamName, ParamValue })),
      })),
    },
  };
}

describe('createIspRouter.addPortForward', () => {
  test('creates rule then verifies it appears in the list', async () => {
    const { fetch, calls } = createMockFetcher([
      loginOk,
      portMappingResponse([], { once: true }), // pre-add list: empty
      { match: 'cgi_set', body: { Result: 'OK' } }, // add
      portMappingResponse(
        [
          {
            ExternalPort: '80',
            InternalPort: '80',
            InternalClient: '192.168.0.253',
            Protocol: 'TCP',
            Enable: '1',
            Description: 'ok',
            X_AXON_Via: 'UI',
          },
        ],
        { once: true },
      ),
      loginOk, // logout
    ]);

    const router = createIspRouter({ ...creds, fetchImpl: fetch });

    await router.addPortForward({
      externalPort: 80,
      internalPort: 80,
      internalIp: '192.168.0.253',
      protocol: 'TCP',
      description: 'ok',
    });

    const setCall = calls.find((c) => c.url.includes('cgi_set'));
    expect(setCall).toBeDefined();
    expect((setCall?.init?.body as string) || '').toContain('ExternalPort=80');
  });

  test('is idempotent when identical rule already exists', async () => {
    const existing = portMappingResponse([
      {
        ExternalPort: '80',
        InternalPort: '80',
        InternalClient: '192.168.0.253',
        Protocol: 'TCP',
        Enable: '1',
        Description: 'ok',
        X_AXON_Via: 'UI',
      },
    ]);
    const { fetch, calls } = createMockFetcher([loginOk, existing, loginOk]);
    const router = createIspRouter({ ...creds, fetchImpl: fetch });

    await router.addPortForward({
      externalPort: 80,
      internalPort: 80,
      internalIp: '192.168.0.253',
      protocol: 'TCP',
      description: 'ok',
    });

    expect(calls.some((c) => c.url.includes('cgi_set'))).toBe(false);
  });

  test('throws when a different rule exists on the same port', async () => {
    const existing = portMappingResponse([
      {
        ExternalPort: '80',
        InternalPort: '80',
        InternalClient: '192.168.0.99', // different internal IP
        Protocol: 'TCP',
        Enable: '1',
        Description: 'other',
        X_AXON_Via: 'UI',
      },
    ]);
    const { fetch } = createMockFetcher([loginOk, existing, loginOk]);
    const router = createIspRouter({ ...creds, fetchImpl: fetch });

    await expect(
      router.addPortForward({
        externalPort: 80,
        internalPort: 80,
        internalIp: '192.168.0.253',
        protocol: 'TCP',
        description: 'ok',
      }),
    ).rejects.toThrow(/already forwarded to 192\.168\.0\.99/);
  });

  test('throws when router accepts the add but does not create the rule', async () => {
    const { fetch } = createMockFetcher([
      loginOk,
      portMappingResponse([], { once: true }), // pre-add: empty
      { match: 'cgi_set', body: { Result: 'OK' } },
      portMappingResponse([], { once: true }), // post-add: still empty (silent rejection)
      loginOk,
    ]);
    const router = createIspRouter({ ...creds, fetchImpl: fetch });

    await expect(
      router.addPortForward({
        externalPort: 80,
        internalPort: 80,
        internalIp: '10.0.10.10',
        protocol: 'TCP',
        description: 'x',
      }),
    ).rejects.toThrow(/router cannot forward to 10\.0\.10\.10/);
  });
});

describe('createIspRouter DHCP methods', () => {
  test('getDhcpDns splits comma-separated DNSServers and trims', async () => {
    const { fetch } = createMockFetcher([
      loginOk,
      {
        match: 'Device.DHCPv4.Server.Pool.1.',
        body: {
          Objects: [{ Param: [{ ParamName: 'DNSServers', ParamValue: '1.1.1.1, 8.8.8.8 ,  ' }] }],
        },
      },
      loginOk, // logout
    ]);
    const router = createIspRouter({ ...creds, fetchImpl: fetch });

    expect(await router.getDhcpDns()).toEqual(['1.1.1.1', '8.8.8.8']);
  });

  test('setDhcpDns joins servers with comma for DNSServers param', async () => {
    const { fetch, calls } = createMockFetcher([
      loginOk,
      { match: 'cgi_set', body: { Result: 'OK' } },
      { match: 'cgi_set', body: { Result: 'OK' } },
      loginOk,
    ]);
    const router = createIspRouter({ ...creds, fetchImpl: fetch });

    await router.setDhcpDns(['1.1.1.1', '8.8.8.8']);

    const poolCall = must(
      calls.find((c) => {
        const body = c.init?.body as URLSearchParams | undefined;
        return c.url.includes('cgi_set') && body?.get('Object') === 'Device.DHCPv4.Server.Pool.1.';
      }),
      'a cgi_set against the DHCP pool',
    );
    expect((poolCall.init?.body as URLSearchParams).get('DNSServers')).toBe('1.1.1.1,8.8.8.8');
  });

  // celilo#739: writing only the pool value is not enough — the router
  // regenerates it from its own upstream resolver list. X_AXON_CustomServer is
  // the input to that computation and is what makes the setting stick.
  test('setDhcpDns also points the router own resolver at the same servers', async () => {
    const { fetch, calls } = createMockFetcher([
      loginOk,
      { match: 'cgi_set', body: { Result: 'OK' } },
      { match: 'cgi_set', body: { Result: 'OK' } },
      loginOk,
    ]);
    const router = createIspRouter({ ...creds, fetchImpl: fetch });

    await router.setDhcpDns(['192.168.0.151']);

    const customCall = must(
      calls.find((c) => {
        const body = c.init?.body as URLSearchParams | undefined;
        return (
          c.url.includes('cgi_set') && body?.get('Object') === 'Device.DNS.X_AXON_CustomServer.'
        );
      }),
      'a cgi_set against X_AXON_CustomServer',
    );
    const body = customCall.init?.body as URLSearchParams;
    expect(body.get('Enable')).toBe('1');
    expect(body.get('DNSServers')).toBe('192.168.0.151');
  });

  test('setDhcpDomainName issues a single cgi_set with DomainName param', async () => {
    const { fetch, calls } = createMockFetcher([
      loginOk,
      { match: 'cgi_set', body: { Result: 'OK' } },
      loginOk,
    ]);
    const router = createIspRouter({ ...creds, fetchImpl: fetch });

    await router.setDhcpDomainName('internal.example.org');

    const setCall = must(
      calls.find((c) => c.url.includes('cgi_set')),
      'a cgi_set call',
    );
    expect((setCall.init?.body as URLSearchParams).get('DomainName')).toBe('internal.example.org');
  });
});

describe('createIspRouter logout', () => {
  test('always logs out, even after an exception', async () => {
    const { fetch, calls } = createMockFetcher([
      loginOk,
      { match: 'Device.IP.Interface.3.IPv4Address.1.', status: 500 },
      loginOk,
    ]);
    const router = createIspRouter({ ...creds, fetchImpl: fetch });

    await expect(router.getPublicIp()).rejects.toThrow(/HTTP 500/);

    // login + public-ip-fetch + logout = 3 calls
    expect(calls).toHaveLength(3);
  });
});

describe('withRequestTimeout', () => {
  // Regression: the router client had NO request timeout. A C4000XG accepted
  // the connection for `Device.DHCPv4.Server.Pool.1.` and never answered, so
  // the unbounded fetch consumed technitium's entire 30s hook budget. The hook
  // died as "Hook total timeout exceeded" -- naming the hook, never the router.
  // Carried into this fork on the same reasoning; see isp-router-functions.ts.
  test('a hanging request rejects instead of hanging forever', async () => {
    const neverResolves = () => new Promise<Response>(() => {});
    const bounded = withRequestTimeout(neverResolves, 25);

    await expect(bounded('http://192.168.0.1/x')).rejects.toThrow(/timed out after 25ms/);
  });

  test('the error names the router request, so the cause is attributable', async () => {
    const bounded = withRequestTimeout(() => new Promise<Response>(() => {}), 15);

    await expect(bounded('http://192.168.0.1/Device.DHCPv4.Server.Pool.1.')).rejects.toThrow(
      /Device\.DHCPv4\.Server\.Pool\.1\./,
    );
  });

  test('a fast response passes straight through untouched', async () => {
    const expected = new Response('ok', { status: 200 });
    const bounded = withRequestTimeout(async () => expected, 5_000);

    expect(await bounded('http://192.168.0.1/x')).toBe(expected);
  });

  test('a transport error propagates as itself, not as a timeout', async () => {
    const bounded = withRequestTimeout(async () => {
      throw new Error('ECONNREFUSED');
    }, 5_000);

    await expect(bounded('http://192.168.0.1/x')).rejects.toThrow('ECONNREFUSED');
  });
});
