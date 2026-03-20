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
  let testPluginDir: string;

  beforeEach(async () => {
    ctx = await setupIntegrationTest();

    // Create temp directory for test plugins
    testPluginDir = join(tmpdir(), `conductor-zone-test-${Date.now()}`);
    mkdirSync(testPluginDir, { recursive: true });
  });

  afterEach(async () => {
    await ctx.cleanup();

    // Clean up test plugin directory
    if (testPluginDir) {
      rmSync(testPluginDir, { recursive: true, force: true });
    }
  });

  test('accepts dns_external capability in external zone', () => {
    // Create plugin with dns_external capability in correct zone
    const pluginDir = join(testPluginDir, 'dns-test-valid');
    mkdirSync(pluginDir);

    const manifest = `
id: dns-test-valid
name: DNS Test Valid
version: 1.0.0
description: Test plugin with correct zone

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

    writeFileSync(join(pluginDir, 'manifest.yml'), manifest);

    // Create dummy playbook
    writeFileSync(join(pluginDir, 'playbook.yml'), '---\n- hosts: all\n  tasks: []\n');

    // Import should succeed
    const output = runCli(ctx.cli, `plugin import ${pluginDir}`);
    expect(output).toContain('Successfully imported');
  });

  test('rejects dns_external capability in wrong zone', () => {
    // Create plugin with dns_external capability in wrong zone
    const pluginDir = join(testPluginDir, 'dns-test-invalid');
    mkdirSync(pluginDir);

    const manifest = `
id: dns-test-invalid
name: DNS Test Invalid
version: 1.0.0
description: Test plugin with wrong zone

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

    writeFileSync(join(pluginDir, 'manifest.yml'), manifest);
    writeFileSync(join(pluginDir, 'playbook.yml'), '---\n- hosts: all\n  tasks: []\n');

    // Import should fail
    expect(() => {
      runCli(ctx.cli, `plugin import ${pluginDir}`);
    }).toThrow(/Zone validation failed/);

    expect(() => {
      runCli(ctx.cli, `plugin import ${pluginDir}`);
    }).toThrow(/dns_external.*requires zone='external'/);
  });

  test('accepts public_web capability in dmz zone', () => {
    const pluginDir = join(testPluginDir, 'web-test-valid');
    mkdirSync(pluginDir);

    const manifest = `
id: web-test-valid
name: Web Test Valid
version: 1.0.0
description: Test plugin with correct zone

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

    writeFileSync(join(pluginDir, 'manifest.yml'), manifest);
    writeFileSync(join(pluginDir, 'playbook.yml'), '---\n- hosts: all\n  tasks: []\n');

    // Import should succeed
    const output = runCli(ctx.cli, `plugin import ${pluginDir}`);
    expect(output).toContain('Successfully imported');
  });

  test('rejects public_web capability in wrong zone', () => {
    const pluginDir = join(testPluginDir, 'web-test-invalid');
    mkdirSync(pluginDir);

    const manifest = `
id: web-test-invalid
name: Web Test Invalid
version: 1.0.0
description: Test plugin with wrong zone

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

    writeFileSync(join(pluginDir, 'manifest.yml'), manifest);
    writeFileSync(join(pluginDir, 'playbook.yml'), '---\n- hosts: all\n  tasks: []\n');

    // Import should fail
    expect(() => {
      runCli(ctx.cli, `plugin import ${pluginDir}`);
    }).toThrow(/Zone validation failed/);

    expect(() => {
      runCli(ctx.cli, `plugin import ${pluginDir}`);
    }).toThrow(/public_web.*requires zone='dmz'/);
  });

  test('accepts non-restricted capability in any zone', () => {
    const pluginDir = join(testPluginDir, 'custom-test');
    mkdirSync(pluginDir);

    const manifest = `
id: custom-test
name: Custom Test
version: 1.0.0
description: Test plugin with non-restricted capability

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

    writeFileSync(join(pluginDir, 'manifest.yml'), manifest);
    writeFileSync(join(pluginDir, 'playbook.yml'), '---\n- hosts: all\n  tasks: []\n');

    // Import should succeed
    const output = runCli(ctx.cli, `plugin import ${pluginDir}`);
    expect(output).toContain('Successfully imported');
  });

  test('requires zone field for plugins with infrastructure', () => {
    const pluginDir = join(testPluginDir, 'no-zone-test');
    mkdirSync(pluginDir);

    const manifest = `
id: no-zone-test
name: No Zone Test
version: 1.0.0
description: Test plugin without zone field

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

    writeFileSync(join(pluginDir, 'manifest.yml'), manifest);
    writeFileSync(join(pluginDir, 'playbook.yml'), '---\n- hosts: all\n  tasks: []\n');

    // Import should fail with error about missing zone field
    // Note: Zod schema catches this before custom validation
    expect(() => {
      runCli(ctx.cli, `plugin import ${pluginDir}`);
    }).toThrow(/Manifest validation failed.*zone.*Required/);
  });

  test('allows missing zone field for plugins without infrastructure', () => {
    const pluginDir = join(testPluginDir, 'no-infra-test');
    mkdirSync(pluginDir);

    const manifest = `
id: no-infra-test
name: No Infrastructure Test
version: 1.0.0
description: VPS-based plugin without infrastructure provisioning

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

    writeFileSync(join(pluginDir, 'manifest.yml'), manifest);
    writeFileSync(join(pluginDir, 'playbook.yml'), '---\n- hosts: all\n  tasks: []\n');

    // Import should succeed (no infrastructure = no zone required)
    const output = runCli(ctx.cli, `plugin import ${pluginDir}`);
    expect(output).toContain('Successfully imported');
  });
});
