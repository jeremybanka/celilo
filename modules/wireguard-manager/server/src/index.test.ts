import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { configFromEnvironment, tunnelParameters } from './index';

const REQUIRED = {
  CLIENT_POOL: '10.255.255.128/25',
  RECONCILE_TOKEN: 'token',
  OIDC_ISSUER: 'https://auth.example.org/application/o/wireguard-manager/',
  OIDC_CLIENT_ID: 'wireguard-manager-web',
  OIDC_CLIENT_SECRET: 'client-secret-value',
  OIDC_REDIRECT_URI: 'https://vpn.example.org/auth/callback',
  ADMIN_GROUP: 'vpn-administrators',
  VPN_ENDPOINT: 'vpn.example.org:51820',
  VPN_SERVER_PUBLIC_KEY: `${'A'.repeat(43)}=`,
  VPN_ALLOWED_IPS: '10.226.10.0/24, 10.226.20.0/24',
};

let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = {};
  for (const key of Object.keys(REQUIRED)) {
    saved[key] = process.env[key];
    process.env[key] = REQUIRED[key as keyof typeof REQUIRED];
  }
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('configFromEnvironment', () => {
  test('reads the tunnel parameters', () => {
    const config = configFromEnvironment();
    expect(config.clientPool).toBe('10.255.255.128/25');
    expect(config.allowedIps).toEqual(['10.226.10.0/24', '10.226.20.0/24']);
  });

  /**
   * Every required value refuses a default. A guessed token would be a shared
   * secret published in a git repository; a guessed pool would allocate out of a
   * range the tunnel does not route. Each fails silently and late.
   */
  test.each(Object.keys(REQUIRED))('refuses to start without %s', (key) => {
    delete process.env[key];
    expect(() => configFromEnvironment()).toThrow(new RegExp(key));
  });

  /**
   * Rule 6.1 — validate at init, not at call time.
   *
   * `allocateAddress` would reject a malformed pool anyway, but at request time
   * and as a 507, which reads as "the pool is full" when it is in fact
   * unparseable. That message goes to a user who cannot fix it, once per click,
   * instead of to the operator, once, at deploy.
   */
  test('refuses to start on a pool that is not a CIDR', () => {
    for (const bad of ['10.255.255.128', 'not-a-cidr', '10.255.255.128/33']) {
      process.env.CLIENT_POOL = bad;
      expect(() => configFromEnvironment()).toThrow(/is not a CIDR/);
    }
  });

  test('names the config key an operator would go and look at', () => {
    process.env.CLIENT_POOL = 'nonsense';
    expect(() => configFromEnvironment()).toThrow(/client_pool/);
  });
});

describe('tunnelParameters', () => {
  test('carries nothing secret — every field is public by construction', () => {
    const params = tunnelParameters(configFromEnvironment());
    const serialised = JSON.stringify(params);
    // The reconcile token and the OIDC client secret are the secrets in reach
    // of this function, and its result is handed to the BROWSER, so this
    // asserts neither can leak there.
    expect(serialised).not.toContain(REQUIRED.RECONCILE_TOKEN);
    expect(serialised).not.toContain(REQUIRED.OIDC_CLIENT_SECRET);
    expect(Object.keys(params).sort()).toEqual([
      'allowedIps',
      'dns',
      'endpoint',
      'persistentKeepalive',
      'serverPublicKey',
    ]);
  });
});
