/**
 * The scan rules themselves, and the proof that packaging refuses a module that
 * breaks them.
 *
 * `no-hand-built-ssh.test.ts` asserts the CURRENT tree is clean, which is a
 * different claim: it passes both when the rules work and when they match
 * nothing. These tests are the ones that fail if a rule stops catching things.
 */

import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildModule } from '../module/packaging/build';
import { scanModuleDirectory, scanModuleScriptSource } from './module-script-scan';

const rules = (src: string) => scanModuleScriptSource('f.ts', src).map((v) => v.rule);

describe('module script scan — SSH rules', () => {
  it('catches a hand-built ssh string', () => {
    expect(rules("run(`ssh root@${ip} 'systemctl restart x'`);")).toContain(
      'raw ssh invocation (ssh … root@)',
    );
  });

  it('catches StrictHostKeyChecking however it is invoked', () => {
    expect(rules("const c = 'ssh -o StrictHostKeyChecking=no host';")).toContain(
      'raw ssh invocation (StrictHostKeyChecking)',
    );
  });

  it('catches an ssh2 import', () => {
    expect(rules("import { Client } from 'ssh2';")).toContain("'ssh2' import");
  });

  it('does not fire on ordinary module code', () => {
    expect(rules('const x = probe(system, { kind: "systemd", unit: "caddy" }, run);')).toEqual([]);
  });
});

describe('module script scan — raw-exec escape hatch', () => {
  it('flags a runAppCommand call with no justification', () => {
    expect(rules('const r = runAppCommand(system, "rm -f /tmp/x", run);')).toContain(
      'unjustified raw-exec escape hatch',
    );
  });

  it('flags runAppCommandWithSecret too', () => {
    expect(rules('const r = runAppCommandWithSecret(system, cli, secret, run);')).toContain(
      'unjustified raw-exec escape hatch',
    );
  });

  it('accepts a call justified immediately above', () => {
    const src = [
      '// escape-hatch: forgejo admin user create is CLI-only, no HTTP API path.',
      'const r = runAppCommand(system, cmd, run);',
    ].join('\n');
    expect(rules(src)).toEqual([]);
  });

  it('accepts a call wrapped in waitFor, justified above the enclosing statement', () => {
    // The real shape in modules/caddy-internal — the justification sits above
    // `const ready = await waitFor(`, a few lines up from the call itself.
    const src = [
      '// escape-hatch: the command output IS the payload; no API to ask.',
      'const ready = await waitFor(',
      '  () =>',
      '    runAppCommand(target, CMD, run, {',
      '      timeoutMs: 10_000,',
      '    }).ok,',
      ');',
    ].join('\n');
    expect(rules(src)).toEqual([]);
  });

  it('does not let a distant hatch launder a later call', () => {
    const src = [
      '// escape-hatch: justifies the call directly below it, and nothing else.',
      'const a = runAppCommand(system, one, run);',
      ...Array(12).fill('doSomethingElse();'),
      'const b = runAppCommand(system, two, run);',
    ].join('\n');
    // Exactly one violation: the second call, which has no hatch in reach.
    expect(rules(src)).toEqual(['unjustified raw-exec escape hatch']);
  });

  it('does not flag the import of runAppCommand', () => {
    expect(rules("import { runAppCommand, probe } from '@celilo/capabilities';")).toEqual([]);
  });
});

describe('module script scan — what it deliberately does not scan', () => {
  let dir: string;

  function write(rel: string, content: string): void {
    const full = join(dir, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
  }

  it('ignores bundled node_modules and test files', () => {
    dir = mkdtempSync(join(tmpdir(), 'celilo-scan-test-'));
    try {
      write('manifest.yml', 'id: demo\n');
      // @celilo/capabilities legitimately BUILDS the ssh string these rules ban.
      // Scanning the bundled closure would fail every module in the fleet.
      write(
        'scripts/node_modules/@celilo/capabilities/src/remote.ts',
        'const c = `ssh -o StrictHostKeyChecking=no root@${ip} ${cmd}`;',
      );
      write('scripts/setup.test.ts', "run('ssh root@host uptime');");
      write('scripts/setup.ts', 'export const fine = 1;\n');
      expect(scanModuleDirectory(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('packaging refuses a module that breaks the policy', () => {
  let dir: string;

  function write(rel: string, content: string): void {
    const full = join(dir, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
  }

  it('fails the build, naming the file, line and rule', async () => {
    dir = mkdtempSync(join(tmpdir(), 'celilo-package-policy-'));
    try {
      write('manifest.yml', 'id: demo\nversion: 0.1.0\n');
      write(
        'scripts/setup.ts',
        ['export function bad(ip: string) {', '  return `ssh root@${ip} uptime`;', '}'].join('\n'),
      );

      const result = await buildModule({ sourceDir: dir });

      expect(result.success).toBe(false);
      expect(result.error).toContain('scripts/setup.ts:2');
      expect(result.error).toContain('raw ssh invocation');
      expect(result.error).toContain('MODULE_PRIMITIVES.md');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails the build for an unjustified escape hatch', async () => {
    dir = mkdtempSync(join(tmpdir(), 'celilo-package-policy-'));
    try {
      write('manifest.yml', 'id: demo\nversion: 0.1.0\n');
      write('scripts/setup.ts', 'const r = runAppCommand(system, "rm -rf /srv", run);\n');

      const result = await buildModule({ sourceDir: dir });

      expect(result.success).toBe(false);
      expect(result.error).toContain('unjustified raw-exec escape hatch');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
