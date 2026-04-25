import { describe, expect, test } from 'bun:test';
import type { HealthCheckResult } from '../health-runner';
import { auditHealth } from './health';

describe('auditHealth', () => {
  test('no findings when every module is healthy or has no checks', async () => {
    const results: HealthCheckResult[] = [
      { moduleId: 'caddy', status: 'healthy', checks: [] },
      { moduleId: 'iptables', status: 'no-checks', checks: [] },
    ];
    expect(await auditHealth({ results })).toEqual([]);
  });

  test('drift finding for unhealthy module', async () => {
    const results: HealthCheckResult[] = [
      {
        moduleId: 'lunacycle',
        status: 'unhealthy',
        checks: [
          { name: 'service_running', status: 'fail', message: 'Service inactive' },
          { name: 'api_reachable', status: 'pass', message: 'API responded' },
        ],
      },
    ];

    const result = await auditHealth({ results });

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      category: 'health',
      severity: 'drift',
      code: 'health_unhealthy',
      subject: 'lunacycle',
    });
    expect(result[0].details).toContain('service_running');
    expect(result[0].details).not.toContain('api_reachable'); // pass entries excluded
  });

  test('drift finding for degraded module', async () => {
    const results: HealthCheckResult[] = [
      {
        moduleId: 'caddy',
        status: 'degraded',
        checks: [{ name: 'dns_resolution', status: 'warn', message: 'propagation pending' }],
      },
    ];

    const result = await auditHealth({ results });
    expect(result[0].code).toBe('health_degraded');
  });

  test('error status surfaces with the error message', async () => {
    const results: HealthCheckResult[] = [
      {
        moduleId: 'lunacycle',
        status: 'error',
        checks: [],
        error: 'Hook script not found',
      },
    ];

    const result = await auditHealth({ results });
    expect(result[0].message).toContain('Hook script not found');
  });

  test('multiple unhealthy modules each produce a finding', async () => {
    const results: HealthCheckResult[] = [
      {
        moduleId: 'a',
        status: 'unhealthy',
        checks: [{ name: 'x', status: 'fail', message: 'no' }],
      },
      {
        moduleId: 'b',
        status: 'degraded',
        checks: [{ name: 'y', status: 'warn', message: 'meh' }],
      },
    ];

    const result = await auditHealth({ results });
    expect(result).toHaveLength(2);
    expect(result.map((f) => f.subject).sort()).toEqual(['a', 'b']);
  });
});
