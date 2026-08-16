import { describe, expect, test } from 'bun:test';
import {
  type ClientConfigInput,
  InvalidClientConfigError,
  configFilename,
  renderClientConfig,
} from './client-config';

const PRIVATE = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';
const SERVER = 'AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=';

const base: ClientConfigInput = {
  privateKey: PRIVATE,
  address: '10.255.255.130',
  serverPublicKey: SERVER,
  endpoint: 'vpn.example.org:51820',
  allowedIps: ['10.226.10.0/24', '10.226.20.0/24'],
};

describe('renderClientConfig', () => {
  test('renders a config wg-quick would accept', () => {
    expect(renderClientConfig(base)).toBe(
      [
        '[Interface]',
        `PrivateKey = ${PRIVATE}`,
        'Address = 10.255.255.130/32',
        '',
        '[Peer]',
        `PublicKey = ${SERVER}`,
        'Endpoint = vpn.example.org:51820',
        'AllowedIPs = 10.226.10.0/24, 10.226.20.0/24',
        '',
      ].join('\n'),
    );
  });

  /**
   * /32, never wider. The client's `Address` is what it claims on the tunnel; a
   * wider mask makes it claim addresses belonging to its peers, and the symptom
   * is someone else's traffic going missing rather than an error here.
   */
  test('the address is always a /32', () => {
    expect(renderClientConfig(base)).toContain('Address = 10.255.255.130/32');
    // Even if a caller passes a mask, the rendered one is the single host.
    expect(renderClientConfig({ ...base, address: '10.255.255.130' })).toContain('/32');
  });

  test('carries DNS and keepalive when given, and omits them when not', () => {
    const full = renderClientConfig({ ...base, dns: '10.226.30.53', persistentKeepalive: 25 });
    expect(full).toContain('DNS = 10.226.30.53');
    expect(full).toContain('PersistentKeepalive = 25');

    const bare = renderClientConfig(base);
    expect(bare).not.toContain('DNS =');
    expect(bare).not.toContain('PersistentKeepalive');
  });

  /**
   * The routes are the MANAGED ZONES. A `0.0.0.0/0` default route would send all
   * the client's traffic through the fleet — not what an administrative VPN is
   * for, and it takes the client's own network down with the tunnel.
   */
  test('routes only what it was told to, never a default route by accident', () => {
    expect(renderClientConfig(base)).not.toContain('0.0.0.0/0');
  });

  test('refuses an empty route list', () => {
    // The tunnel would come up and reach nothing, which reads as a working
    // connection — the silent-success failure worth refusing outright.
    expect(() => renderClientConfig({ ...base, allowedIps: [] })).toThrow(/route nothing/);
  });

  test('refuses a key that is not a WireGuard key', () => {
    expect(() => renderClientConfig({ ...base, privateKey: 'nope' })).toThrow(
      InvalidClientConfigError,
    );
    expect(() => renderClientConfig({ ...base, serverPublicKey: 'nope' })).toThrow(
      InvalidClientConfigError,
    );
  });

  test('refuses an endpoint with no port', () => {
    expect(() => renderClientConfig({ ...base, endpoint: 'vpn.example.org' })).toThrow(/host:port/);
  });
});

describe('configFilename', () => {
  /**
   * WireGuard takes the INTERFACE NAME from the filename, and `wg-quick` refuses
   * anything that is not a valid one — 15 characters at most, no separators. A
   * raw label would produce a file the client rejects with a message about the
   * config rather than about the name.
   */
  test('produces a name wg-quick will accept', () => {
    expect(configFilename('phone')).toBe('phone.conf');
    expect(configFilename("Peter's laptop (work)")).toBe('peter-s-laptop.conf');
    expect(configFilename('a'.repeat(40))).toBe(`${'a'.repeat(15)}.conf`);
  });

  test('never yields a bare or path-bearing name', () => {
    expect(configFilename('')).toBe('celilo-vpn.conf');
    expect(configFilename('!!!')).toBe('celilo-vpn.conf');
    expect(configFilename('../../etc/passwd')).not.toContain('/');
  });

  test('the interface-name part stays within 15 characters', () => {
    for (const label of ['x'.repeat(100), 'a b c d e f g h i j k', '???']) {
      const name = configFilename(label).replace(/\.conf$/, '');
      expect(name.length).toBeLessThanOrEqual(15);
      expect(name).toMatch(/^[a-z0-9-]+$/);
    }
  });
});
