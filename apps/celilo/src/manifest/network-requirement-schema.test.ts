/**
 * `requires.networks` — a module NAMES the networks it depends on and never
 * carries their values
 * (openspec/changes/networks-are-declared-not-written/specs/network-declaration/spec.md).
 *
 * The rejection below is the schema-level half of "a module has no path to
 * create a network definition". The other half is the write path
 * ([[cli/commands/system-apply-config.ts]]).
 */

import { describe, expect, test } from 'bun:test';
import { NetworkRequirementSchema, getRequiredNetworkNames } from './schema';
import type { ModuleManifest } from './schema';

describe('NetworkRequirementSchema', () => {
  test('a requirement is just a name', () => {
    expect(NetworkRequirementSchema.safeParse({ name: 'control-plane-vpn' }).success).toBe(true);
  });

  test('names are kebab-case, like every other user-facing identifier', () => {
    expect(NetworkRequirementSchema.safeParse({ name: 'control_plane_vpn' }).success).toBe(false);
    expect(NetworkRequirementSchema.safeParse({ name: 'DMZ' }).success).toBe(false);
  });

  test('a requirement carrying a subnet is rejected, and the message says why', () => {
    const result = NetworkRequirementSchema.safeParse({
      name: 'control-plane-vpn',
      subnet: '10.255.255.0/24',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    const message = result.error.errors.map((e) => e.message).join(' ');
    expect(message).toContain('celilo owns');
    expect(message).toContain('$system:network.<name>.subnet');
  });

  test('a gateway or vlan on the requirement is rejected too', () => {
    expect(NetworkRequirementSchema.safeParse({ name: 'dmz', gateway: '10.0.10.1' }).success).toBe(
      false,
    );
    expect(NetworkRequirementSchema.safeParse({ name: 'dmz', vlan: 10 }).success).toBe(false);
  });
});

describe('getRequiredNetworkNames', () => {
  function manifestWith(networks: Array<{ name: string }> | undefined): ModuleManifest {
    return {
      requires: { capabilities: [], networks },
    } as unknown as ModuleManifest;
  }

  test('is empty for a module that requires no network', () => {
    expect(getRequiredNetworkNames(manifestWith(undefined))).toEqual([]);
  });

  test('keeps declaration order and drops duplicates', () => {
    expect(
      getRequiredNetworkNames(manifestWith([{ name: 'dmz' }, { name: 'app' }, { name: 'dmz' }])),
    ).toEqual(['dmz', 'app']);
  });
});
