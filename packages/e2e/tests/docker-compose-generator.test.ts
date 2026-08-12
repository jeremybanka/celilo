import { describe, expect, test } from 'bun:test';
import { parse } from 'yaml';
import { generateSharedInfraYaml } from '../src/docker-compose-generator';

interface SharedInfraYaml {
  services: Record<
    string,
    {
      build?: { context: string; dockerfile: string };
      networks?: Record<string, { ipv4_address: string }>;
      dns?: string[];
    }
  >;
}

// ─── Shared infra composition ───────────────────────────────────────

describe('generateSharedInfraYaml', () => {
  const yaml = generateSharedInfraYaml();
  const compose = parse(yaml) as SharedInfraYaml;

  test('includes the isitup prober simulator', () => {
    expect(compose.services.isitup).toBeDefined();
  });

  test('isitup is on internet-external at 100.64.0.57', () => {
    const netCfg = compose.services.isitup.networks?.['internet-external'];
    expect(netCfg?.ipv4_address).toBe('100.64.0.57');
  });

  test('isitup uses comcast-resolver (203.0.113.1) so it can resolve simulated public zones', () => {
    expect(compose.services.isitup.dns).toEqual(['203.0.113.1']);
  });

  test('isitup builds from Dockerfile.isitup', () => {
    expect(compose.services.isitup.build?.dockerfile).toBe('docker/Dockerfile.isitup');
  });
});
