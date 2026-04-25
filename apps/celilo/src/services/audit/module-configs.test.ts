import { describe, expect, test } from 'bun:test';
import type { ModuleManifest, VariableDeclare } from '../../manifest/schema';
import { type InstalledModuleConfig, auditModuleConfigs } from './module-configs';

function makeVariable(overrides: Partial<VariableDeclare>): VariableDeclare {
  return {
    name: 'foo',
    type: 'string',
    required: false,
    source: 'user',
    ...overrides,
  } as VariableDeclare;
}

function makeModule(
  id: string,
  variables: VariableDeclare[],
  configs: Record<string, unknown> = {},
): InstalledModuleConfig {
  const manifest = {
    id,
    name: id,
    version: '1.0.0',
    celilo_contract: '1.0',
    variables: { owns: variables, imports: [] },
  } as unknown as ModuleManifest;
  return { id, manifest, configs };
}

describe('auditModuleConfigs', () => {
  test('no findings when every required variable has a value', async () => {
    const result = await auditModuleConfigs({
      modules: [
        makeModule('caddy', [makeVariable({ name: 'hostname', required: true })], {
          hostname: 'www',
        }),
      ],
    });
    expect(result).toEqual([]);
  });

  test('blocked finding when required variable has no value and no default', async () => {
    const result = await auditModuleConfigs({
      modules: [makeModule('caddy', [makeVariable({ name: 'acme_email', required: true })], {})],
    });

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      severity: 'blocked',
      code: 'module_config_required_unset',
      subject: 'caddy',
    });
    expect(result[0].message).toContain('acme_email');
  });

  test('drift (not blocked) when required variable has a default', async () => {
    const result = await auditModuleConfigs({
      modules: [
        makeModule(
          'caddy',
          [makeVariable({ name: 'hostname', required: true, default: 'www' })],
          {},
        ),
      ],
    });

    expect(result).toHaveLength(1);
    expect(result[0].severity).toBe('drift');
    expect(result[0].code).toBe('module_config_unset');
    expect(result[0].message).toContain('default:');
  });

  test('drift when optional variable is unset', async () => {
    const result = await auditModuleConfigs({
      modules: [makeModule('caddy', [makeVariable({ name: 'acme_ca', required: false })], {})],
    });

    expect(result).toHaveLength(1);
    expect(result[0].severity).toBe('drift');
  });

  test('skips non-user-sourced variables (infrastructure/capability/system)', async () => {
    const result = await auditModuleConfigs({
      modules: [
        makeModule(
          'caddy',
          [
            makeVariable({ name: 'target_node', required: true, source: 'infrastructure' }),
            makeVariable({ name: 'primary_domain', required: true, source: 'capability' }),
            makeVariable({ name: 'dns_primary', required: true, source: 'system' }),
          ],
          {},
        ),
      ],
    });
    expect(result).toEqual([]);
  });

  test('treats empty string as unset', async () => {
    const result = await auditModuleConfigs({
      modules: [
        makeModule('caddy', [makeVariable({ name: 'acme_email', required: true })], {
          acme_email: '',
        }),
      ],
    });
    expect(result).toHaveLength(1);
    expect(result[0].severity).toBe('blocked');
  });

  test('reports across multiple modules', async () => {
    const result = await auditModuleConfigs({
      modules: [
        makeModule('caddy', [makeVariable({ name: 'a', required: true })], {}),
        makeModule('iptables', [makeVariable({ name: 'b', required: true, default: 'x' })], {}),
      ],
    });

    expect(result).toHaveLength(2);
    expect(result.map((f) => f.subject).sort()).toEqual(['caddy', 'iptables']);
  });
});
