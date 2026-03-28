/**
 * Integration tests for zone-based policy enforcement (Phase 6)
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { runCli } from '../../src/test-utils/cli';
import type { IntegrationTestContext } from '../../src/test-utils/integration';
import { setupIntegrationTest } from '../../src/test-utils/integration';

describe('Zone-Based Policy Enforcement', () => {
  let ctx: IntegrationTestContext;
  let testModuleDir: string;

  beforeEach(async () => {
    ctx = await setupIntegrationTest();

    // Create temp directory for test modules
    testModuleDir = join(tmpdir(), `conductor-zone-test-${Date.now()}`);
    mkdirSync(testModuleDir, { recursive: true });
  });

  afterEach(async () => {
    await ctx.cleanup();

    // Clean up test module directory
    if (testModuleDir) {
      rmSync(testModuleDir, { recursive: true, force: true });
    }
  });

  test('accepts dns_external capability in external zone', () => {
    // Create module with dns_external capability in correct zone
    const moduleDir = join(testModuleDir, 'dns-test-valid');
    mkdirSync(moduleDir);

    const manifest = `
id: dns-test-valid
name: DNS Test Valid
version: 1.0.0
description: Test module with correct zone

provides:
  capabilities:
    - name: dns_external
      version: 1.0.0
      data:
        server:
          ip:
            primary: "192.168.1.1"

requires:
  capabilities: []

resources:
  machine:
    zone: external
    cpu: 1
    memory: 512
    disk: 10

  ansible:
    - playbook.yml
`;

    writeFileSync(join(moduleDir, 'manifest.yml'), manifest);

    // Create dummy playbook
    writeFileSync(join(moduleDir, 'playbook.yml'), '---\n- hosts: all\n  tasks: []\n');

    // Import should succeed
    const output = runCli(ctx.cli, `module import ${moduleDir}`);
    expect(output).toContain('Successfully imported');
  });

  test('rejects dns_external capability in wrong zone', () => {
    // Create module with dns_external capability in wrong zone
    const moduleDir = join(testModuleDir, 'dns-test-invalid');
    mkdirSync(moduleDir);

    const manifest = `
id: dns-test-invalid
name: DNS Test Invalid
version: 1.0.0
description: Test module with wrong zone

provides:
  capabilities:
    - name: dns_external
      version: 1.0.0
      data:
        server:
          ip:
            primary: "192.168.1.1"

requires:
  capabilities: []

resources:
  machine:
    zone: internal
    cpu: 1
    memory: 512
    disk: 10

  ansible:
    - playbook.yml
`;

    writeFileSync(join(moduleDir, 'manifest.yml'), manifest);
    writeFileSync(join(moduleDir, 'playbook.yml'), '---\n- hosts: all\n  tasks: []\n');

    // Import should fail
    expect(() => {
      runCli(ctx.cli, `module import ${moduleDir}`);
    }).toThrow(/Zone validation failed/);

    expect(() => {
      runCli(ctx.cli, `module import ${moduleDir}`);
    }).toThrow(/dns_external.*requires zone='external'/);
  });

  test('accepts public_web capability in dmz zone', () => {
    const moduleDir = join(testModuleDir, 'web-test-valid');
    mkdirSync(moduleDir);

    const manifest = `
id: web-test-valid
name: Web Test Valid
version: 1.0.0
description: Test module with correct zone

provides:
  capabilities:
    - name: public_web
      version: 1.0.0
      data:
        url: "https://example.com"

requires:
  capabilities: []

resources:
  machine:
    zone: dmz
    cpu: 2
    memory: 2048
    disk: 20

  ansible:
    - playbook.yml
`;

    writeFileSync(join(moduleDir, 'manifest.yml'), manifest);
    writeFileSync(join(moduleDir, 'playbook.yml'), '---\n- hosts: all\n  tasks: []\n');

    // Import should succeed
    const output = runCli(ctx.cli, `module import ${moduleDir}`);
    expect(output).toContain('Successfully imported');
  });

  test('rejects public_web capability in wrong zone', () => {
    const moduleDir = join(testModuleDir, 'web-test-invalid');
    mkdirSync(moduleDir);

    const manifest = `
id: web-test-invalid
name: Web Test Invalid
version: 1.0.0
description: Test module with wrong zone

provides:
  capabilities:
    - name: public_web
      version: 1.0.0
      data:
        url: "https://example.com"

requires:
  capabilities: []

resources:
  machine:
    zone: app
    cpu: 2
    memory: 2048
    disk: 20

  ansible:
    - playbook.yml
`;

    writeFileSync(join(moduleDir, 'manifest.yml'), manifest);
    writeFileSync(join(moduleDir, 'playbook.yml'), '---\n- hosts: all\n  tasks: []\n');

    // Import should fail
    expect(() => {
      runCli(ctx.cli, `module import ${moduleDir}`);
    }).toThrow(/Zone validation failed/);

    expect(() => {
      runCli(ctx.cli, `module import ${moduleDir}`);
    }).toThrow(/public_web.*requires zone='dmz'/);
  });

  test('accepts non-restricted capability in any zone', () => {
    const moduleDir = join(testModuleDir, 'custom-test');
    mkdirSync(moduleDir);

    const manifest = `
id: custom-test
name: Custom Test
version: 1.0.0
description: Test module with non-restricted capability

provides:
  capabilities:
    - name: my_custom_capability
      version: 1.0.0
      data:
        key: "value"

requires:
  capabilities: []

resources:
  machine:
    zone: app
    cpu: 1
    memory: 512
    disk: 10

  ansible:
    - playbook.yml
`;

    writeFileSync(join(moduleDir, 'manifest.yml'), manifest);
    writeFileSync(join(moduleDir, 'playbook.yml'), '---\n- hosts: all\n  tasks: []\n');

    // Import should succeed
    const output = runCli(ctx.cli, `module import ${moduleDir}`);
    expect(output).toContain('Successfully imported');
  });

  test('requires zone field for modules with infrastructure', () => {
    const moduleDir = join(testModuleDir, 'no-zone-test');
    mkdirSync(moduleDir);

    const manifest = `
id: no-zone-test
name: No Zone Test
version: 1.0.0
description: Test module without zone field

provides:
  capabilities: []

requires:
  capabilities: []

resources:
  machine:
    cpu: 1
    memory: 512
    disk: 10

  ansible:
    - playbook.yml
`;

    writeFileSync(join(moduleDir, 'manifest.yml'), manifest);
    writeFileSync(join(moduleDir, 'playbook.yml'), '---\n- hosts: all\n  tasks: []\n');

    // Import should fail with error about missing zone field
    // Note: Zod schema catches this before custom validation
    expect(() => {
      runCli(ctx.cli, `module import ${moduleDir}`);
    }).toThrow(/Manifest validation failed.*zone.*Required/);
  });

  test('allows missing zone field for modules without infrastructure', () => {
    const moduleDir = join(testModuleDir, 'no-infra-test');
    mkdirSync(moduleDir);

    const manifest = `
id: no-infra-test
name: No Infrastructure Test
version: 1.0.0
description: VPS-based module without infrastructure provisioning

provides:
  capabilities: []

requires:
  capabilities: []

variables:
  declares:
    - name: vps_ip
      type: string
      source: user
      required: true
      description: VPS IP address
  uses: []

resources:
  ansible:
    - playbook.yml
`;

    writeFileSync(join(moduleDir, 'manifest.yml'), manifest);
    writeFileSync(join(moduleDir, 'playbook.yml'), '---\n- hosts: all\n  tasks: []\n');

    // Import should succeed (no infrastructure = no zone required)
    const output = runCli(ctx.cli, `module import ${moduleDir}`);
    expect(output).toContain('Successfully imported');
  });
});
