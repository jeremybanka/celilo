import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  executeHookScript,
  invokeHook,
  resolveHookScript,
  validateHookInputs,
  validateHookOutputs,
} from './executor';
import { createCapturingLogger } from './logger';
import type { HookDefinition } from './types';

const FIXTURES_DIR = join(__dirname, 'test-fixtures');

describe('Hook Executor', () => {
  describe('validateHookInputs', () => {
    test('passes when no inputs required', () => {
      const def: HookDefinition = { script: './test.ts' };
      expect(validateHookInputs(def, {})).toBeNull();
    });

    test('passes when all inputs provided', () => {
      const def: HookDefinition = { script: './test.ts', inputs: ['vps_ip', 'hostname'] };
      expect(validateHookInputs(def, { vps_ip: '1.2.3.4', hostname: 'test' })).toBeNull();
    });

    test('fails when inputs are missing', () => {
      const def: HookDefinition = { script: './test.ts', inputs: ['vps_ip', 'hostname'] };
      const result = validateHookInputs(def, { vps_ip: '1.2.3.4' });
      expect(result).toBe('Missing required hook inputs: hostname');
    });

    test('fails when multiple inputs are missing', () => {
      const def: HookDefinition = { script: './test.ts', inputs: ['a', 'b', 'c'] };
      const result = validateHookInputs(def, {});
      expect(result).toBe('Missing required hook inputs: a, b, c');
    });
  });

  describe('validateHookOutputs', () => {
    test('passes when no outputs required', () => {
      const def: HookDefinition = { script: './test.ts' };
      expect(validateHookOutputs(def, {})).toBeNull();
    });

    test('passes when all outputs present', () => {
      const def: HookDefinition = { script: './test.ts', outputs: ['api_key'] };
      expect(validateHookOutputs(def, { api_key: 'abc123' })).toBeNull();
    });

    test('fails when outputs are missing', () => {
      const def: HookDefinition = { script: './test.ts', outputs: ['api_key', 'token'] };
      const result = validateHookOutputs(def, { api_key: 'abc123' });
      expect(result).toBe('Hook did not return required outputs: token');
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
          logger,
          debug: false,
          screenshotDir: '/tmp',
          capabilities: {},
        }),
      ).rejects.toThrow('must export a default function');
    });

    test('handles hook that returns nothing', async () => {
      const { logger } = createCapturingLogger();
      const scriptPath = join(FIXTURES_DIR, 'void-hook.ts');

      const result = await executeHookScript(scriptPath, {
        config: {},
        secrets: {},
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
          logger,
          debug: false,
          screenshotDir: '/tmp',
          capabilities: {},
        }),
      ).rejects.toThrow('Hook execution failed: simulated error');
    });
  });

  describe('invokeHook', () => {
    test('full successful invocation', async () => {
      const { logger, messages } = createCapturingLogger();

      const definition: HookDefinition = {
        script: './test-fixtures/success-hook.ts',
        inputs: ['vps_ip'],
        outputs: ['api_key'],
        timeout: 10000,
      };

      const result = await invokeHook(
        __dirname,
        'container_created',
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
        inputs: ['vps_ip'],
        outputs: ['api_key'],
      };

      const result = await invokeHook(
        __dirname,
        'container_created',
        definition,
        {},
        {},
        {},
        logger,
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain('Missing required hook inputs: vps_ip');
    });

    test('fails when script path escapes module dir', async () => {
      const { logger } = createCapturingLogger();

      const definition: HookDefinition = {
        script: '../../etc/passwd',
      };

      const result = await invokeHook(
        __dirname,
        'container_created',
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
        outputs: ['api_key'],
      };

      const result = await invokeHook(
        __dirname,
        'container_created',
        definition,
        {},
        {},
        {},
        logger,
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain('Hook did not return required outputs: api_key');
    });

    test('captures error from failing hook', async () => {
      const { logger } = createCapturingLogger();

      const definition: HookDefinition = {
        script: './test-fixtures/failing-hook.ts',
      };

      const result = await invokeHook(
        __dirname,
        'container_created',
        definition,
        {},
        {},
        {},
        logger,
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain('simulated error');
    });
  });
});
