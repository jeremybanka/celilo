/**
 * Unit tests for iptables on_install pure helpers (zone provisioning).
 */

import { describe, expect, test } from 'bun:test';
import { buildApplyConfigArgs, parseProvidedNetworks } from './on_install';

describe('parseProvidedNetworks', () => {
  test('keeps well-formed dmz/app/secure entries', () => {
    const raw = [
      { zone: 'dmz', subnet: '10.0.10.0/24', gateway: '10.0.10.1', vlan: 10 },
      { zone: 'app', subnet: '10.0.20.0/24' },
    ];
    expect(parseProvidedNetworks(raw)).toEqual([
      { zone: 'dmz', subnet: '10.0.10.0/24', gateway: '10.0.10.1', vlan: 10 },
      { zone: 'app', subnet: '10.0.20.0/24', gateway: undefined, vlan: undefined },
    ]);
  });

  test('drops the internal zone (mgmt box owns it, not the firewall)', () => {
    const raw = [
      { zone: 'internal', subnet: '192.168.0.0/24' },
      { zone: 'secure', subnet: '10.0.30.0/24' },
    ];
    expect(parseProvidedNetworks(raw).map((n) => n.zone)).toEqual(['secure']);
  });

  test('drops entries missing zone or subnet, and unknown zones', () => {
    const raw = [
      { subnet: '10.0.10.0/24' },
      { zone: 'dmz' },
      { zone: 'bogus', subnet: '10.0.99.0/24' },
      { zone: 'dmz', subnet: '' },
      { zone: 'app', subnet: '10.0.20.0/24' },
    ];
    expect(parseProvidedNetworks(raw)).toEqual([
      { zone: 'app', subnet: '10.0.20.0/24', gateway: undefined, vlan: undefined },
    ]);
  });

  test('returns [] for non-array / undefined input', () => {
    expect(parseProvidedNetworks(undefined)).toEqual([]);
    expect(parseProvidedNetworks('nope')).toEqual([]);
    expect(parseProvidedNetworks({})).toEqual([]);
  });
});

describe('buildApplyConfigArgs', () => {
  test('emits subnet always, gateway/vlan only when present', () => {
    const args = buildApplyConfigArgs([
      { zone: 'dmz', subnet: '10.0.10.0/24', gateway: '10.0.10.1', vlan: 10 },
      { zone: 'app', subnet: '10.0.20.0/24' },
    ]);
    expect(args).toEqual([
      'network.dmz.subnet=10.0.10.0/24',
      'network.dmz.gateway=10.0.10.1',
      'network.dmz.vlan=10',
      'network.app.subnet=10.0.20.0/24',
    ]);
  });

  test('handles a randomized subnet (no hard-coded assumption)', () => {
    const c = Math.floor(Math.random() * 256);
    const subnet = `10.40.${c}.0/24`;
    const args = buildApplyConfigArgs([{ zone: 'secure', subnet }]);
    expect(args).toEqual([`network.secure.subnet=${subnet}`]);
  });
});
