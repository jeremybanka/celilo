import { describe, expect, test } from 'bun:test';
import { ipToNumber, resolveDhcpPool } from './dhcp-pool';

const ROUTER = '192.168.0.1';

describe('ipToNumber', () => {
  test('orders addresses across an octet boundary', () => {
    const low = ipToNumber('192.168.0.9');
    const high = ipToNumber('192.168.0.150');
    expect(low).not.toBeNull();
    expect(high).not.toBeNull();
    expect((low as number) < (high as number)).toBe(true);
  });

  test('the top octet does not go negative', () => {
    // 1 << 31 is negative in JS; multiplication keeps this ordered.
    expect(ipToNumber('255.255.255.255')).toBe(4294967295);
    expect((ipToNumber('200.0.0.0') as number) > 0).toBe(true);
  });

  test('rejects out-of-range octets and malformed input', () => {
    expect(ipToNumber('192.168.0.256')).toBeNull();
    expect(ipToNumber('192.168.0')).toBeNull();
    expect(ipToNumber('not-an-ip')).toBeNull();
    expect(ipToNumber('')).toBeNull();
  });
});

describe('resolveDhcpPool', () => {
  test('both unset means leave the router alone', () => {
    expect(resolveDhcpPool(undefined, undefined, ROUTER)).toBeNull();
    expect(resolveDhcpPool('', '  ', ROUTER)).toBeNull();
  });

  test('accepts a pool that sits above the router and below IPAM', () => {
    expect(resolveDhcpPool('192.168.0.2', '192.168.0.150', ROUTER)).toEqual({
      start: '192.168.0.2',
      end: '192.168.0.150',
    });
  });

  test('one bound without the other is rejected rather than half-applied', () => {
    expect(() => resolveDhcpPool('192.168.0.2', undefined, ROUTER)).toThrow('must be set together');
    expect(() => resolveDhcpPool(undefined, '192.168.0.150', ROUTER)).toThrow(
      'must be set together',
    );
  });

  test('rejects a reversed range', () => {
    expect(() => resolveDhcpPool('192.168.0.150', '192.168.0.2', ROUTER)).toThrow('is above');
  });

  test('rejects a pool on a different subnet than the router', () => {
    expect(() => resolveDhcpPool('10.0.10.2', '10.0.10.150', ROUTER)).toThrow(
      "not on the router's subnet",
    );
  });

  test('rejects a pool containing the router itself', () => {
    // .1 inside .1-.150 would let the router lease away the gateway.
    expect(() => resolveDhcpPool('192.168.0.1', '192.168.0.150', ROUTER)).toThrow(
      "contains the router's own address",
    );
  });

  test('rejects malformed bounds with the offending value named', () => {
    expect(() => resolveDhcpPool('192.168.0.999', '192.168.0.150', ROUTER)).toThrow(
      'dhcp_pool_start is not a valid IPv4 address: 192.168.0.999',
    );
    expect(() => resolveDhcpPool('192.168.0.2', 'nope', ROUTER)).toThrow(
      'dhcp_pool_end is not a valid IPv4 address: nope',
    );
  });
});
