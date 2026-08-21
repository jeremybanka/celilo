import { describe, expect, test } from 'bun:test';
import { parseUpstreamAccessRules, validateUpstreamAccessPolicy } from './upstream-access';

const AXON = {
  source: '10.77.20.32/32',
  destination: '192.168.0.1/32',
  protocol: 'tcp',
  port: 443,
  description: 'celilo-mgr to Q1000K API',
};

describe('parseUpstreamAccessRules', () => {
  test('accepts JSON or an array and normalizes the protocol', () => {
    const expected = [{ ...AXON, protocol: 'TCP' }];
    expect(parseUpstreamAccessRules([AXON])).toEqual(expected);
    expect(parseUpstreamAccessRules(JSON.stringify([AXON]))).toEqual(expected);
  });

  test('defaults to no exceptions', () => {
    expect(parseUpstreamAccessRules(undefined)).toEqual([]);
    expect(parseUpstreamAccessRules([])).toEqual([]);
  });

  test('rejects malformed CIDRs, protocols, ports, and misspelled fields', () => {
    expect(() => parseUpstreamAccessRules([{ ...AXON, source: '10.77.20.32' }])).toThrow(
      /source must be an IPv4 CIDR/,
    );
    expect(() => parseUpstreamAccessRules([{ ...AXON, protocol: 'ICMP' }])).toThrow(/TCP or UDP/);
    expect(() => parseUpstreamAccessRules([{ ...AXON, port: 65_536 }])).toThrow(/1 to 65535/);
    expect(() => parseUpstreamAccessRules([{ ...AXON, destnation: '192.168.0.1/32' }])).toThrow(
      /unknown field.*destnation/,
    );
  });
});

describe('validateUpstreamAccessPolicy', () => {
  const parsed = parseUpstreamAccessRules([AXON]);

  test('accepts a host-to-host rule contained by declared boundaries', () => {
    expect(() =>
      validateUpstreamAccessPolicy(parsed, '192.168.0.0/24', ['10.77.20.0/24']),
    ).not.toThrow();
  });

  test('rejects a destination outside or broader than the upstream network', () => {
    const outside = parseUpstreamAccessRules([{ ...AXON, destination: '192.168.1.1/32' }]);
    expect(() =>
      validateUpstreamAccessPolicy(outside, '192.168.0.0/24', ['10.77.20.0/24']),
    ).toThrow(/outside declared upstream subnet/);

    const tooBroad = parseUpstreamAccessRules([{ ...AXON, destination: '192.168.0.0/16' }]);
    expect(() =>
      validateUpstreamAccessPolicy(tooBroad, '192.168.0.0/24', ['10.77.20.0/24']),
    ).toThrow(/outside declared upstream subnet/);
  });

  test('rejects an unknown or over-broad downstream source', () => {
    const unknown = parseUpstreamAccessRules([{ ...AXON, source: '10.77.40.2/32' }]);
    expect(() =>
      validateUpstreamAccessPolicy(unknown, '192.168.0.0/24', ['10.77.20.0/24']),
    ).toThrow(/outside every Celilo-managed downstream subnet/);

    const tooBroad = parseUpstreamAccessRules([{ ...AXON, source: '10.77.0.0/16' }]);
    expect(() =>
      validateUpstreamAccessPolicy(tooBroad, '192.168.0.0/24', ['10.77.20.0/24']),
    ).toThrow(/outside every Celilo-managed downstream subnet/);
  });
});
