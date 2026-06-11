import { describe, expect, test } from 'bun:test';
import { findNodeForVmid } from './proxmox';

describe('findNodeForVmid (ISS-0090 — Proxmox is source of truth for current location)', () => {
  // A trimmed /cluster/resources payload: guest rows carry a vmid; node/storage
  // rows do not (only a node name).
  const resources = [
    { node: 'node2' }, // node row — no vmid
    { node: 'node3' }, // storage row — no vmid
    { vmid: 200, node: 'node2' }, // caddy
    { vmid: 201, node: 'node3' }, // authentik
  ];

  test('returns the node a vmid currently lives on', () => {
    expect(findNodeForVmid(resources, 200)).toBe('node2');
    expect(findNodeForVmid(resources, 201)).toBe('node3');
  });

  test('returns null when the vmid is absent — container not created yet (first deploy)', () => {
    expect(findNodeForVmid(resources, 999)).toBeNull();
  });

  test('never matches a node/storage row that has no vmid', () => {
    expect(findNodeForVmid([{ node: 'node2' }, { node: 'node3' }], 200)).toBeNull();
  });

  test('returns null for an empty inventory', () => {
    expect(findNodeForVmid([], 200)).toBeNull();
  });
});
