import { describe, expect, test } from 'bun:test';
import { auditCapabilityAbi } from './capability-abi';

describe('auditCapabilityAbi (Phase 1 stub)', () => {
  test('returns no findings — real implementation lands in Phase 2', async () => {
    expect(await auditCapabilityAbi({ modules: [] })).toEqual([]);
  });
});
