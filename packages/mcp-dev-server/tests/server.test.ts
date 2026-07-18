import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capabilityInfo, listCapabilities } from '../src/capabilities';
import { HOOK_CONTRACT } from '../src/hook-contract';
import { handleMessage } from '../src/index';
import { readResource, resourceList } from '../src/resources';
import { scaffoldModule } from '../src/scaffold';
import { TOOLS } from '../src/tools';

describe('capabilities', () => {
  test('list_capabilities returns every known capability with a version', () => {
    const caps = listCapabilities();
    expect(caps.length).toBe(9);
    const fw = caps.find((c) => c.name === 'firewall');
    expect(fw?.version).toBe('1.0.0');
    expect(fw?.providers).toContain('iptables');
    // every entry has a real (non-'unknown') contract version
    expect(caps.every((c) => c.version !== 'unknown')).toBe(true);
  });

  test('capabilityInfo rejects an unknown name', () => {
    expect(capabilityInfo('not_a_capability')).toBeNull();
  });
});

describe('hooks', () => {
  test('the contract carries on_install and the output-bearing on_backup', () => {
    expect(HOOK_CONTRACT.on_install).toBeTruthy();
    expect(HOOK_CONTRACT.on_backup?.inputs.backup_dir?.required).toBe(true);
    expect(HOOK_CONTRACT.on_backup?.outputs.artifact_count?.required).toBe(true);
  });
});

describe('resources', () => {
  test('lists the hook contract + a capability contract, and reads them back', () => {
    const uris = resourceList().map((r) => r.uri);
    expect(uris).toContain('hooks://contract');
    expect(uris).toContain('capability://firewall');

    const hookDoc = readResource('hooks://contract');
    expect(hookDoc[0]?.mimeType).toBe('application/json');
    expect(JSON.parse(hookDoc[0]?.text ?? '{}').hooks.on_install).toBeTruthy();

    const fw = readResource('capability://firewall');
    expect(fw[0]?.text).toContain('FirewallCapability');
  });

  test('reading an unknown resource throws with a hint', () => {
    expect(() => readResource('capability://nope')).toThrow(/unknown capability/);
    expect(() => readResource('bogus://x')).toThrow(/unknown resource/);
  });
});

describe('scaffold_module', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  test('generates a capability-wired module (no e2e/ dir; tests/ instead)', () => {
    const target = join(tmpdir(), `scaffold-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    dirs.push(target);
    const res = scaffoldModule({
      id: 'my-app',
      targetDir: target,
      zone: 'dmz',
      requires: ['public_web', 'firewall'],
    });

    expect(res.written).toContain('manifest.yml');
    expect(res.written).toContain('scripts/on_install.ts');
    expect(res.written).toContain('tests/.gitkeep');
    // #318 Q2: no e2e/ directory
    expect(existsSync(join(target, 'e2e'))).toBe(false);

    const manifest = readFileSync(join(target, 'manifest.yml'), 'utf-8');
    expect(manifest).toContain('id: my-app');
    expect(manifest).toContain('name: public_web'); // requires block
    expect(manifest).toContain('zone: dmz');

    const hook = readFileSync(join(target, 'scripts/on_install.ts'), 'utf-8');
    expect(hook).toContain("defineHook<MyAppConfig, ['public_web', 'firewall']");
    expect(hook).toContain("from '@celilo/capabilities'");
  });

  test('rejects a non-kebab id, an unknown capability, and an output-bearing hook', () => {
    expect(() => scaffoldModule({ id: 'My_App' })).toThrow(/kebab/);
    expect(() => scaffoldModule({ id: 'x', requires: ['bogus'] })).toThrow(/unknown capability/);
    expect(() => scaffoldModule({ id: 'x', hooks: ['on_backup'] })).toThrow(/void-return/);
  });
});

describe('validate_manifest error path', () => {
  const prev = process.env.CELILO_BIN;
  afterEach(() => {
    if (prev === undefined) Reflect.deleteProperty(process.env, 'CELILO_BIN');
    else process.env.CELILO_BIN = prev;
  });

  test('returns a structured error (with a hint) when the celilo CLI is absent', async () => {
    process.env.CELILO_BIN = '/nonexistent/celilo-binary-xyz';
    const tool = TOOLS.find((t) => t.name === 'validate_manifest');
    const out = (await tool?.handler({ path: '.' })) as { ok: boolean; hint?: string };
    expect(out.ok).toBe(false);
    expect(out.hint).toMatch(/celilo/i);
  });
});

describe('transport (handleMessage)', () => {
  test('initialize advertises tools + resources', async () => {
    const r = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    const result = r?.result as {
      capabilities: Record<string, unknown>;
      serverInfo: { name: string };
    };
    expect(result.serverInfo.name).toBe('celilo-dev');
    expect(result.capabilities).toHaveProperty('tools');
    expect(result.capabilities).toHaveProperty('resources');
  });

  test('tools/list exposes the authoring tools', async () => {
    const r = await handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const names = (r?.result as { tools: { name: string }[] }).tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'list_capabilities',
        'describe_capability',
        'list_hooks',
        'describe_hook',
        'validate_manifest',
        'scaffold_module',
      ]),
    );
  });

  test('tools/call runs a tool and wraps the result as text content', async () => {
    const r = await handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'list_capabilities', arguments: {} },
    });
    const content = (r?.result as { content: { type: string; text: string }[] }).content;
    expect(content[0]?.type).toBe('text');
    expect(content[0]?.text).toContain('firewall');
  });

  test('an unknown notification gets no reply', async () => {
    const r = await handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(r).toBeNull();
  });
});
