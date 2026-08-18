import { describe, expect, test } from 'bun:test';
import { parseInterfaceForAddress } from '../simulators/greenwave/state';

describe('Greenwave external interface discovery', () => {
  test('extracts the interface that owns the public address', () => {
    expect(
      parseInterfaceForAddress(
        '2: eth1    inet 203.0.113.100/24 brd 203.0.113.255 scope global eth1\\       valid_lft forever preferred_lft forever',
      ),
    ).toBe('eth1');
  });

  test('removes Docker peer suffixes from interface names', () => {
    expect(
      parseInterfaceForAddress(
        '3: eth0@if86    inet 203.0.113.100/24 brd 203.0.113.255 scope global eth0',
      ),
    ).toBe('eth0');
  });

  test('rejects output without an IPv4 interface record', () => {
    expect(parseInterfaceForAddress('')).toBeNull();
  });
});
