import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KNOWN_CAPABILITY_NAMES } from '@celilo/capabilities';
import { capabilityInfo, listCapabilities } from '../src/capabilities';
import { HOOK_CONTRACT } from '../src/hook-contract';
import { handleMessage } from '../src/index';
import { declaredResourceUris, readResource, resourceList } from '../src/resources';
import { scaffoldModule } from '../src/scaffold';
import { repoRoot } from '../src/sources';
import { TOOLS } from '../src/tools';

describe('capabilities', () => {
  test('list_capabilities returns every known capability with a version', () => {
    const caps = listCapabilities();
    // Assert the *property* (full coverage of the live capability list), not a
    // count — a hardcoded number just drifts silently when a capability lands.
    expect(caps.map((c) => c.name)).toEqual([...KNOWN_CAPABILITY_NAMES]);
    // every entry has authored metadata, not the "capability added, META not
    // updated" placeholder
    expect(caps.map((c) => c.summary)).not.toContain('(no summary on file)');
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

  // resourceList() deliberately *omits* what it can't resolve, so a doc that is
  // moved or deleted silently vanishes from the listing with no error anywhere.
  // Running from the checkout every declared resource must resolve — this is the
  // loud failure. (guide://versioning rotted this way for a whole release: its
  // MODULE_VERSIONING.md went to openspec in ec858c63 and nothing complained.)
  test('every declared resource resolves in the monorepo', () => {
    expect(repoRoot()).not.toBeNull();
    const served = new Set(resourceList().map((r) => r.uri));
    const missing = declaredResourceUris().filter((u) => !served.has(u));
    expect(missing).toEqual([]);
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

  test('generates a testable, capability-wired module (unit tests + cele2e stub; no e2e/ dir)', () => {
    const target = join(tmpdir(), `scaffold-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    dirs.push(target);
    const res = scaffoldModule({
      id: 'my-app',
      targetDir: target,
      zone: 'dmz',
      requires: ['public_web', 'firewall'],
    });

    expect(res.written).toContain('manifest.yml');
    // each hook ships with a unit test alongside it
    expect(res.written).toContain('scripts/on_install.ts');
    expect(res.written).toContain('scripts/on_install.test.ts');
    expect(res.written).toContain('scripts/health_check.test.ts');
    // the cele2e e2e stub lives in tests/ (post-#318 Q2 — no e2e/ directory)
    expect(res.written).toContain('tests/my-app.e2e.test.ts');
    expect(existsSync(join(target, 'e2e'))).toBe(false);
    expect(existsSync(join(target, 'tests/.gitkeep'))).toBe(false);

    const manifest = readFileSync(join(target, 'manifest.yml'), 'utf-8');
    expect(manifest).toContain('id: my-app');
    expect(manifest).toContain('name: public_web'); // requires block
    expect(manifest).toContain('zone: dmz');

    // hook is the testable injectable-deps shape: exported fn + thin defineHook wrapper
    const hook = readFileSync(join(target, 'scripts/on_install.ts'), 'utf-8');
    expect(hook).toContain('export async function myAppOnInstall(deps: MyAppOnInstallDeps)');
    expect(hook).toContain("defineHook<MyAppConfig, ['public_web', 'firewall']");
    expect(hook).toContain('if (!capabilities.public_web)'); // guard the first required cap

    // unit test mirrors the celilo-website pattern (createSilentLogger, throws-on-missing-cap)
    const hookTest = readFileSync(join(target, 'scripts/on_install.test.ts'), 'utf-8');
    expect(hookTest).toContain('createSilentLogger');
    expect(hookTest).toContain('throws when public_web is missing');

    // the e2e stub is skipped so `bun test` stays green until it's wired to cele2e
    const e2e = readFileSync(join(target, 'tests/my-app.e2e.test.ts'), 'utf-8');
    expect(e2e).toContain('describe.skip');
    expect(e2e).toContain('cele2e');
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
