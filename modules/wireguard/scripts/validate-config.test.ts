import { describe, expect, test } from 'bun:test';
import type { WireguardConfig } from '../celilo/types';
import { validateWireguardConfig } from './validate-config';

const PEER_A = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';
const PEER_B = 'AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=';

const base: WireguardConfig = {
  host_ip: '192.168.0.254',
  interface: 'wg0',
  listen_port: 51820,
  client_subnet: '10.255.255.0/24',
  peers: [],
  post_up: [],
  post_down: [],
};

describe('validateWireguardConfig', () => {
  test('accepts a minimal valid tunnel', () => {
    expect(() => validateWireguardConfig(base)).not.toThrow();
  });

  test('requires the managed interface to be named explicitly and validly', () => {
    expect(() => validateWireguardConfig({ ...base, interface: '' })).toThrow(/interface/);
    expect(() => validateWireguardConfig({ ...base, interface: 'a/b' })).toThrow(/interface/);
    expect(() => validateWireguardConfig({ ...base, interface: 'x'.repeat(16) })).toThrow(
      /interface/,
    );
  });

  test('rejects a client_subnet that is not a CIDR', () => {
    expect(() => validateWireguardConfig({ ...base, client_subnet: '10.255.255.1' })).toThrow(
      /client_subnet/,
    );
  });

  test('rejects a bad listen_port', () => {
    expect(() => validateWireguardConfig({ ...base, listen_port: 0 })).toThrow(/listen_port/);
    expect(() => validateWireguardConfig({ ...base, listen_port: 70000 })).toThrow(/listen_port/);
  });

  test('rejects a peer missing its parts', () => {
    expect(() =>
      validateWireguardConfig({
        ...base,
        peers: [{ name: '', public_key: PEER_A, allowed_ips: '10.255.255.2/32' }],
      }),
    ).toThrow(/name/);
    expect(() =>
      validateWireguardConfig({
        ...base,
        peers: [{ name: 'laptop', public_key: PEER_A, allowed_ips: '' }],
      }),
    ).toThrow(/allowed_ips/);
  });

  // Module config is the one place key material must never land, and a pasted
  // private key looks exactly like a public one to a careless eye.
  test('rejects something that is not a base64 WireGuard key', () => {
    expect(() =>
      validateWireguardConfig({
        ...base,
        peers: [{ name: 'laptop', public_key: 'not-a-key', allowed_ips: '10.255.255.2/32' }],
      }),
    ).toThrow(/base64 WireGuard key/);
  });

  test('rejects two peers sharing a public key', () => {
    expect(() =>
      validateWireguardConfig({
        ...base,
        peers: [
          { name: 'laptop', public_key: PEER_A, allowed_ips: '10.255.255.2/32' },
          { name: 'phone', public_key: PEER_A, allowed_ips: '10.255.255.3/32' },
        ],
      }),
    ).toThrow(/reuses a public_key/);
  });

  test('accepts distinct peers', () => {
    expect(() =>
      validateWireguardConfig({
        ...base,
        peers: [
          { name: 'laptop', public_key: PEER_A, allowed_ips: '10.255.255.2/32' },
          { name: 'phone', public_key: PEER_B, allowed_ips: '10.255.255.3/32' },
        ],
      }),
    ).not.toThrow();
  });
});

/**
 * The pool split (design D4).
 *
 * The capability's allocator and the operator's hand cannot see each other, so
 * the client subnet is DIVIDED rather than negotiated — and this check is the
 * only place a bad division is caught. D4 is explicit that it must exist before
 * the first deploy rather than after: by the time a collision surfaces, a client
 * is already holding a downloaded config for an address that belongs to someone
 * else, and the symptom is a third party's tunnel breaking.
 */
describe('validateWireguardConfig — the client pool', () => {
  const pooled: WireguardConfig = { ...base, client_pool: '10.255.255.128/25' };

  test('accepts a pool inside the client subnet with peers outside it', () => {
    expect(() =>
      validateWireguardConfig({
        ...pooled,
        peers: [{ name: 'laptop', public_key: PEER_A, allowed_ips: '10.255.255.10/32' }],
      }),
    ).not.toThrow();
  });

  test('REFUSES a declared peer inside the pool, naming the peer and the pool', () => {
    expect(() =>
      validateWireguardConfig({
        ...pooled,
        peers: [{ name: 'laptop', public_key: PEER_A, allowed_ips: '10.255.255.130/32' }],
      }),
    ).toThrow(/peer 'laptop'.*inside client_pool 10\.255\.255\.128\/25/s);
  });

  // The boundary is where an octet comparison would get it wrong, so it is
  // asserted on both sides rather than in the middle of the range.
  test('is exact at the pool boundary', () => {
    const at = (ip: string) => () =>
      validateWireguardConfig({
        ...pooled,
        peers: [{ name: 'edge', public_key: PEER_A, allowed_ips: `${ip}/32` }],
      });
    expect(at('10.255.255.127')).not.toThrow();
    expect(at('10.255.255.128')).toThrow(/inside client_pool/);
  });

  test('refuses a pool that is not inside the client subnet', () => {
    expect(() => validateWireguardConfig({ ...pooled, client_pool: '10.99.99.0/25' })).toThrow(
      /not inside the tunnel's client subnet/,
    );
  });

  test('refuses a pool that is not a CIDR', () => {
    expect(() => validateWireguardConfig({ ...pooled, client_pool: '10.255.255.128' })).toThrow(
      /client_pool must be a CIDR/,
    );
  });

  test('no pool is a supported state — nothing has to register clients', () => {
    expect(() =>
      validateWireguardConfig({
        ...base,
        peers: [{ name: 'laptop', public_key: PEER_A, allowed_ips: '10.255.255.130/32' }],
      }),
    ).not.toThrow();
  });
});
