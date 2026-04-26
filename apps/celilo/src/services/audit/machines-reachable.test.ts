import { describe, expect, test } from 'bun:test';
import { auditMachinesReachable } from './machines-reachable';

describe('auditMachinesReachable', () => {
  test('no findings when every machine is reachable', async () => {
    const result = await auditMachinesReachable({
      results: [
        { id: 'm1', hostname: 'iot', ipAddress: '10.0.0.10', reachable: true },
        { id: 'm2', hostname: 'dns-ext', ipAddress: '203.0.113.5', reachable: true },
      ],
    });
    expect(result).toEqual([]);
  });

  test('per-machine drift finding for one unreachable host', async () => {
    const result = await auditMachinesReachable({
      results: [
        { id: 'm1', hostname: 'iot', ipAddress: '10.0.0.10', reachable: true },
        {
          id: 'm2',
          hostname: 'dns-ext',
          ipAddress: '203.0.113.5',
          reachable: false,
          message: 'Connection timed out',
        },
      ],
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      category: 'machines_reachable',
      severity: 'drift',
      code: 'machine_unreachable',
      subject: 'm2',
      actionable: false,
    });
    expect(result[0].message).toContain('dns-ext');
    expect(result[0].details).toContain('Connection timed out');
    expect(result[0].remediation).toContain('celilo machine remove dns-ext');
  });

  test('collapses to "all_machines_unreachable" when every machine fails', async () => {
    const result = await auditMachinesReachable({
      results: [
        {
          id: 'm1',
          hostname: 'iot',
          ipAddress: '10.0.0.10',
          reachable: false,
          message: 'host down',
        },
        {
          id: 'm2',
          hostname: 'dns-ext',
          ipAddress: '203.0.113.5',
          reachable: false,
          message: 'host down',
        },
      ],
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      category: 'machines_reachable',
      severity: 'drift',
      code: 'all_machines_unreachable',
      subject: 'system',
      actionable: false,
    });
    expect(result[0].message).toContain('All 2 machines unreachable');
  });

  test('does NOT collapse when only one machine is in the pool', async () => {
    // A single machine failing is per-machine, not a system-wide signal.
    const result = await auditMachinesReachable({
      results: [
        {
          id: 'm1',
          hostname: 'iot',
          ipAddress: '10.0.0.10',
          reachable: false,
          message: 'down',
        },
      ],
    });
    expect(result).toHaveLength(1);
    expect(result[0].code).toBe('machine_unreachable');
  });
});
