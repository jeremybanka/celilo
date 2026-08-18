import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ContractHookSignature } from '../manifest/contracts';
import {
  checkRequiredCapabilities,
  executeHookScript,
  invokeHook,
  resolveHookScript,
  resolveHookTimeouts,
  validateHookInputs,
  validateHookOutputs,
} from './executor';
import { createCapturingLogger } from './logger';
import type { HookDefinition } from './types';

const FIXTURES_DIR = join(__dirname, 'test-fixtures');

const EMPTY_SIG: ContractHookSignature = { inputs: {}, outputs: {} };
const VPS_IP_INPUT_SIG: ContractHookSignature = {
  inputs: { vps_ip: { required: true }, hostname: { required: true } },
  outputs: {},
};
const API_KEY_OUTPUT_SIG: ContractHookSignature = {
  inputs: {},
  outputs: { api_key: { required: true } },
};

describe('Hook Executor', () => {
  describe('validateHookInputs', () => {
    test('passes when no inputs required', () => {
      expect(validateHookInputs(EMPTY_SIG, {})).toBeNull();
    });

    test('passes when all inputs provided', () => {
      expect(
        validateHookInputs(VPS_IP_INPUT_SIG, { vps_ip: '1.2.3.4', hostname: 'test' }),
      ).toBeNull();
    });

    test('fails when inputs are missing', () => {
      const result = validateHookInputs(VPS_IP_INPUT_SIG, { vps_ip: '1.2.3.4' });
      expect(result).toBe('Missing required hook inputs: hostname');
    });

    test('fails when multiple inputs are missing', () => {
      const sig: ContractHookSignature = {
        inputs: { a: { required: true }, b: { required: true }, c: { required: true } },
        outputs: {},
      };
      const result = validateHookInputs(sig, {});
      expect(result).toBe('Missing required hook inputs: a, b, c');
    });

    test('ignores optional inputs', () => {
      const sig: ContractHookSignature = {
        inputs: { a: { required: true }, b: { required: false } },
        outputs: {},
      };
      expect(validateHookInputs(sig, { a: '1' })).toBeNull();
    });
  });

  describe('validateHookOutputs', () => {
    test('passes when no outputs required', () => {
      expect(validateHookOutputs(EMPTY_SIG, {})).toBeNull();
    });

    test('passes when all outputs present', () => {
      expect(validateHookOutputs(API_KEY_OUTPUT_SIG, { api_key: 'abc123' })).toBeNull();
    });

    test('fails when outputs are missing', () => {
      const sig: ContractHookSignature = {
        inputs: {},
        outputs: { api_key: { required: true }, token: { required: true } },
      };
      const result = validateHookOutputs(sig, { api_key: 'abc123' });
      expect(result).toBe('Hook did not return required outputs: token');
    });

    test('ignores optional outputs', () => {
      const sig: ContractHookSignature = {
        inputs: {},
        outputs: { api_key: { required: true }, optional: { required: false } },
      };
      expect(validateHookOutputs(sig, { api_key: 'abc123' })).toBeNull();
    });
  });

  describe('resolveHookScript', () => {
    test('resolves relative path within module directory', () => {
      const result = resolveHookScript('/modules/namecheap', './scripts/setup.js');
      expect(result).toBe('/modules/namecheap/scripts/setup.js');
    });

    test('rejects path that escapes module directory', () => {
      expect(() => {
        resolveHookScript('/modules/namecheap', '../../etc/passwd');
      }).toThrow('Hook script path escapes module directory');
    });

    test('resolves nested paths correctly', () => {
      const result = resolveHookScript('/modules/namecheap', './scripts/hooks/setup.ts');
      expect(result).toBe('/modules/namecheap/scripts/hooks/setup.ts');
    });
  });

  describe('executeHookScript', () => {
    test('executes successful hook and returns outputs', async () => {
      const { logger, messages } = createCapturingLogger();
      const scriptPath = join(FIXTURES_DIR, 'success-hook.ts');

      const result = await executeHookScript(scriptPath, {
        config: { username: 'testuser' },
        secrets: { password: 'secret' },
        systems: [],
        logger,
        debug: false,
        screenshotDir: '/tmp',
        capabilities: {},
        vps_ip: '10.0.0.1',
      });

      expect(result).toEqual({ api_key: 'test-key-for-10.0.0.1' });
      expect(messages).toContainEqual({ level: 'info', message: 'Starting test hook' });
      expect(messages).toContainEqual({ level: 'success', message: 'Test hook completed' });
    });

    test('throws when script does not exist', async () => {
      const { logger } = createCapturingLogger();

      await expect(
        executeHookScript('/nonexistent/hook.ts', {
          config: {},
          secrets: {},
          systems: [],
          logger,
          debug: false,
          screenshotDir: '/tmp',
          capabilities: {},
        }),
      ).rejects.toThrow('Hook script not found');
    });

    test('throws when script has no default export', async () => {
      const { logger } = createCapturingLogger();
      const scriptPath = join(FIXTURES_DIR, 'no-default-hook.ts');

      await expect(
        executeHookScript(scriptPath, {
          config: {},
          secrets: {},
          systems: [],
          logger,
          debug: false,
          screenshotDir: '/tmp',
          capabilities: {},
        }),
      ).rejects.toThrow('must export a default function');
    });

    test('throws when default export is not branded by defineHook', async () => {
      // HOOK_API_V2 Phase 8 / D8: the executor only accepts hook scripts
      // wrapped with defineHook, so they carry the CELILO_HOOK_BRAND
      // symbol the executor checks via isCompiledHook. A raw async
      // function default export is rejected with a clear migration hint.
      const { logger } = createCapturingLogger();
      const scriptPath = join(FIXTURES_DIR, 'unbranded-hook.ts');

      await expect(
        executeHookScript(scriptPath, {
          config: {},
          secrets: {},
          systems: [],
          logger,
          debug: false,
          screenshotDir: '/tmp',
          capabilities: {},
        }),
      ).rejects.toThrow('does not use defineHook()');
    });

    test('handles hook that returns nothing', async () => {
      const { logger } = createCapturingLogger();
      const scriptPath = join(FIXTURES_DIR, 'void-hook.ts');

      const result = await executeHookScript(scriptPath, {
        config: {},
        secrets: {},
        systems: [],
        logger,
        debug: false,
        screenshotDir: '/tmp',
        capabilities: {},
      });

      expect(result).toEqual({});
    });

    test('propagates hook errors', async () => {
      const { logger } = createCapturingLogger();
      const scriptPath = join(FIXTURES_DIR, 'failing-hook.ts');

      await expect(
        executeHookScript(scriptPath, {
          config: {},
          secrets: {},
          systems: [],
          logger,
          debug: false,
          screenshotDir: '/tmp',
          capabilities: {},
        }),
      ).rejects.toThrow('Hook execution failed: simulated error');
    });

    // celilo#622: the idle bound must be the caller's to set. The idle timer
    // polls every 5s, so this costs ~6s of wall clock — it is the only
    // assertion here that touches a real clock, which is why the *decision*
    // lives in the pure resolveHookTimeouts below.
    test('honors a caller-supplied idle timeout instead of the 30s default', async () => {
      const { logger } = createCapturingLogger();
      const scriptPath = join(FIXTURES_DIR, 'silent-hook.ts');
      const context = {
        config: { silent_ms: 8000 },
        secrets: {},
        systems: [],
        logger,
        debug: false,
        screenshotDir: '/tmp',
        capabilities: {},
      };

      // 8s of silence against a 1ms idle bound: killed at the first poll.
      // Under the old hardcoded 30s idle this resolved instead.
      await expect(executeHookScript(scriptPath, context, 60_000, 1)).rejects.toThrow(
        'idle timeout exceeded',
      );
    }, 20_000);
  });

  describe('resolveHookTimeouts', () => {
    test('no declaration: 60s total, 30s idle heuristic', () => {
      expect(resolveHookTimeouts(undefined, false)).toEqual({
        timeoutMs: 60_000,
        idleTimeoutMs: 30_000,
      });
    });

    // The bug in one assertion: namecheap declares 120000 and must get 120s,
    // not 60s — and must NOT still be killed at 30s of silence, which would
    // honor the declaration in name only and leave it exactly as broken.
    test('a declared timeout sets the total AND replaces the idle heuristic', () => {
      expect(resolveHookTimeouts(120_000, false)).toEqual({
        timeoutMs: 120_000,
        idleTimeoutMs: 120_000,
      });
    });

    test('a declared timeout shorter than the idle default still wins', () => {
      expect(resolveHookTimeouts(5_000, false)).toEqual({
        timeoutMs: 5_000,
        idleTimeoutMs: 5_000,
      });
    });

    test('debug mode overrides any declaration', () => {
      expect(resolveHookTimeouts(120_000, true)).toEqual({
        timeoutMs: 600_000,
        idleTimeoutMs: 600_000,
      });
    });
  });

  describe('invokeHook artifacts', () => {
    test('collects EVERY file the hook wrote, not just the newest .png', async () => {
      const { logger } = createCapturingLogger();
      const result = await invokeHook(
        __dirname,
        'container_created',
        '1.0',
        { script: './test-fixtures/artifact-writing-hook.ts', timeout: 10000 },
        { vps_ip: '10.0.0.5' },
        {},
        {},
        logger,
      );

      expect(result.success).toBe(true);
      const names = (result.artifactPaths ?? []).map((p) => p.split('/').pop());
      // The old behaviour returned exactly one of these — the .png — and
      // threw away the DOM and the request log, which is the least useful
      // third of a post-mortem on its own.
      expect(names).toEqual(['spa-failure.html', 'spa-failure.png', 'spa-failure.requests.txt']);

      // Per-run, so a consumer writing FIXED filenames cannot overwrite its
      // own previous run — which is what makes retention meaningful.
      const dir = (result.artifactPaths ?? [])[0];
      expect(dir).toContain('/screenshots/container_created-');

      rmSync(join(__dirname, 'screenshots'), { recursive: true, force: true });
    });

    test('a hook that writes nothing leaves no directory behind', async () => {
      // Every hook invocation creates a run directory. If empty ones were
      // kept, a module would accrue one per run forever — ~96 a day for a
      // 15-minute monitor — and nothing would ever reclaim them.
      const { logger } = createCapturingLogger();
      const result = await invokeHook(
        __dirname,
        'container_created',
        '1.0',
        { script: './test-fixtures/success-hook.ts', timeout: 10000 },
        { vps_ip: '10.0.0.5' },
        {},
        {},
        logger,
      );

      expect(result.success).toBe(true);
      expect(result.artifactPaths).toBeUndefined();
      expect(existsSync(join(__dirname, 'screenshots', 'container_created'))).toBe(false);
      const runDirs = existsSync(join(__dirname, 'screenshots'))
        ? readdirSync(join(__dirname, 'screenshots'))
        : [];
      expect(runDirs).toEqual([]);
    });

    test('an early return before execution leaks no directory', async () => {
      // The capability pre-flight returns between "create the directory" and
      // the try/finally that reclaims it. Creating the directory too early
      // therefore leaked one on every such run, and nothing cleans them up.
      const { logger } = createCapturingLogger();
      const result = await invokeHook(
        __dirname,
        'container_created',
        '1.0',
        { script: './test-fixtures/success-hook.ts', timeout: 10000 },
        { vps_ip: '10.0.0.5' },
        {},
        {},
        logger,
        { requiredCapabilities: ['dns_internal'], capabilities: {} },
      );

      expect(result.success).toBe(false);
      const runDirs = existsSync(join(__dirname, 'screenshots'))
        ? readdirSync(join(__dirname, 'screenshots'))
        : [];
      expect(runDirs).toEqual([]);
    });
  });

  describe('invokeHook', () => {
    test('full successful invocation', async () => {
      const { logger, messages } = createCapturingLogger();

      const definition: HookDefinition = {
        script: './test-fixtures/success-hook.ts',
        timeout: 10000,
      };

      const result = await invokeHook(
        __dirname,
        'container_created',
        '1.0',
        definition,
        { vps_ip: '10.0.0.5' },
        { username: 'test' },
        { password: 'secret' },
        logger,
      );

      expect(result.success).toBe(true);
      expect(result.outputs).toEqual({ api_key: 'test-key-for-10.0.0.5' });
      expect(result.duration).toBeGreaterThanOrEqual(0);
      expect(messages.some((m) => m.message.includes('completed successfully'))).toBe(true);
    });

    test('fails when required inputs missing', async () => {
      const { logger } = createCapturingLogger();

      const definition: HookDefinition = {
        script: './test-fixtures/success-hook.ts',
      };

      // on_backup requires backup_dir per V1 contract
      const result = await invokeHook(
        __dirname,
        'on_backup',
        '1.0',
        definition,
        {},
        {},
        {},
        logger,
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain('Missing required hook inputs: backup_dir');
    });

    test('fails when script path escapes module dir', async () => {
      const { logger } = createCapturingLogger();

      const definition: HookDefinition = {
        script: '../../etc/passwd',
      };

      const result = await invokeHook(
        __dirname,
        'container_created',
        '1.0',
        definition,
        {},
        {},
        {},
        logger,
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain('escapes module directory');
    });

    test('fails when required outputs not returned', async () => {
      const { logger } = createCapturingLogger();

      const definition: HookDefinition = {
        script: './test-fixtures/void-hook.ts',
      };

      // on_backup requires artifact_count, size_bytes, schema_version per V1 contract
      const result = await invokeHook(
        __dirname,
        'on_backup',
        '1.0',
        definition,
        { backup_dir: '/tmp/backup' },
        {},
        {},
        logger,
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain('Hook did not return required outputs');
    });

    test('captures error from failing hook', async () => {
      const { logger } = createCapturingLogger();

      const definition: HookDefinition = {
        script: './test-fixtures/failing-hook.ts',
      };

      const result = await invokeHook(
        __dirname,
        'container_created',
        '1.0',
        definition,
        {},
        {},
        {},
        logger,
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain('simulated error');
    });

    test('rejects unknown contract version', async () => {
      const { logger } = createCapturingLogger();
      const definition: HookDefinition = { script: './test-fixtures/success-hook.ts' };

      const result = await invokeHook(
        __dirname,
        'container_created',
        '99.99',
        definition,
        {},
        {},
        {},
        logger,
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain("Unsupported celilo_contract version '99.99'");
    });

    test('rejects unknown hook name within a known contract', async () => {
      const { logger } = createCapturingLogger();
      const definition: HookDefinition = { script: './test-fixtures/success-hook.ts' };

      const result = await invokeHook(__dirname, 'on_poop', '1.0', definition, {}, {}, {}, logger);

      expect(result.success).toBe(false);
      expect(result.error).toContain("Hook 'on_poop' is not part of celilo_contract 1.0");
    });

    test('pre-flight: fails when a required capability is missing', async () => {
      const { logger } = createCapturingLogger();

      const definition: HookDefinition = {
        script: './test-fixtures/success-hook.ts',
      };

      const result = await invokeHook(
        __dirname,
        'container_created',
        '1.0',
        definition,
        { vps_ip: '10.0.0.5' },
        {},
        {},
        logger,
        {
          capabilities: { public_web: {} },
          requiredCapabilities: ['public_web', 'idp'],
        },
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain("requires capability 'idp'");
      expect(result.error).toContain('Install a module that provides idp');
    });

    test('pre-flight: passes when all required capabilities are present', async () => {
      const { logger } = createCapturingLogger();

      const definition: HookDefinition = {
        script: './test-fixtures/success-hook.ts',
      };

      const result = await invokeHook(
        __dirname,
        'container_created',
        '1.0',
        definition,
        { vps_ip: '10.0.0.5' },
        {},
        {},
        logger,
        {
          capabilities: { public_web: {}, idp: {} },
          requiredCapabilities: ['public_web', 'idp'],
        },
      );

      expect(result.success).toBe(true);
    });

    test('pre-flight: skipped when caller does not pass requiredCapabilities', async () => {
      // Backwards compatibility: pre-Phase-3 callers don't pass the field,
      // and the executor must not enforce anything in that case.
      const { logger } = createCapturingLogger();

      const definition: HookDefinition = {
        script: './test-fixtures/success-hook.ts',
      };

      const result = await invokeHook(
        __dirname,
        'container_created',
        '1.0',
        definition,
        { vps_ip: '10.0.0.5' },
        {},
        {},
        logger,
        { capabilities: {} }, // no requiredCapabilities → no check
      );

      expect(result.success).toBe(true);
    });
  });

  describe('checkRequiredCapabilities', () => {
    test('returns null when nothing is required', () => {
      expect(checkRequiredCapabilities('on_install', [], {})).toBeNull();
    });

    test('returns null when all required are present', () => {
      expect(
        checkRequiredCapabilities('on_install', ['public_web', 'idp'], {
          public_web: {},
          idp: {},
        }),
      ).toBeNull();
    });

    test('returns error message listing the single missing name', () => {
      const result = checkRequiredCapabilities('on_install', ['idp'], {});
      expect(result).not.toBeNull();
      expect(result).toContain("Hook 'on_install' requires capability 'idp'");
      expect(result).toContain('Install a module that provides idp');
    });

    test('returns error message listing multiple missing names', () => {
      const result = checkRequiredCapabilities('on_install', ['public_web', 'idp'], {});
      expect(result).not.toBeNull();
      expect(result).toContain("'public_web'");
      expect(result).toContain("'idp'");
      expect(result).toContain('each missing capability');
    });

    test('skips framework-granted privileges (not provider-loaded)', () => {
      // cross_module_read is a privilege granted by the framework to the
      // hooks that use it (backup/restore), not a provider-loaded
      // capability. It must not block other hooks like on_install
      // (regression: celilo-mgmt deploy, openspec/specs/progressive-zone-disclosure/spec.md).
      expect(checkRequiredCapabilities('on_install', ['cross_module_read'], {})).toBeNull();
      // Real missing providers still flagged alongside a privilege.
      const mixed = checkRequiredCapabilities('on_install', ['cross_module_read', 'idp'], {});
      expect(mixed).toContain("'idp'");
      expect(mixed).not.toContain('cross_module_read');
    });
  });
});
