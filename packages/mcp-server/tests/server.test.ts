import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Bus, defineEvents, openBus } from '@celilo/event-bus';
import { handleMessage } from '../src/index';
import { type ToolContext, envCheck, runResult, runStatus } from '../src/tools';

const NO_SCHEMAS = defineEvents({});

let tmp: string;
let ctx: ToolContext;

function bus(): Bus {
  return openBus({ dbPath: ctx.busPath, events: NO_SCHEMAS });
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'mcp-test-'));
  ctx = { busPath: join(tmp, 'events.db'), e2ePkgDir: join(tmp, 'e2e'), defaultCwd: tmp };
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe('MCP protocol', () => {
  test('initialize echoes protocol version and advertises tools', () => {
    const res = handleMessage(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      ctx,
    );
    expect(res?.result).toMatchObject({
      protocolVersion: '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'celilo-e2e' },
    });
  });

  test('notifications/initialized gets no reply', () => {
    expect(handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, ctx)).toBeNull();
  });

  test('tools/list returns the five tools', () => {
    const res = handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, ctx);
    const names = (res?.result as { tools: { name: string }[] }).tools.map((t) => t.name).sort();
    expect(names).toEqual(['env_check', 'run_result', 'run_status', 'start_run', 'stop_run']);
  });

  test('unknown method returns -32601', () => {
    const res = handleMessage({ jsonrpc: '2.0', id: 3, method: 'nope' }, ctx);
    expect(res?.error).toMatchObject({ code: -32601 });
  });

  test('tools/call unknown tool returns -32602', () => {
    const res = handleMessage(
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'ghost', arguments: {} } },
      ctx,
    );
    expect(res?.error).toMatchObject({ code: -32602 });
  });
});

describe('run status/result off the bus', () => {
  test('unknown runId before any event', () => {
    expect(runStatus(ctx, 'abc')).toMatchObject({ status: 'unknown' });
    expect(runResult(ctx, 'abc')).toMatchObject({ status: 'unknown' });
  });

  test('completed run surfaces pass/fail counts', () => {
    const runId = 'r1';
    const b = bus();
    b.emitRaw(`e2e.run.started.${runId}`, {
      scenario: 'single-test',
      testNames: ['caddy'],
      startedAt: 1,
    });
    b.emitRaw(`e2e.run.completed.${runId}`, {
      total: 1,
      passed: 1,
      failed: 0,
      durationMs: 123,
      resultsDir: '/r',
    });
    b.close();

    expect(runStatus(ctx, runId)).toMatchObject({ status: 'completed', passed: 1 });
    expect(runResult(ctx, runId)).toMatchObject({
      status: 'passed',
      total: 1,
      resultsDir: '/r',
      failingTests: [],
    });
  });

  test('failed run reports the failing stage', () => {
    const runId = 'r2';
    const b = bus();
    b.emitRaw(`e2e.run.started.${runId}`, {
      scenario: 'single-test',
      testNames: ['caddy'],
      startedAt: 1,
    });
    b.emitRaw(`e2e.test.completed.${runId}`, {
      name: 'caddy-deploy',
      status: 'fail',
      durationMs: 50,
      error: 'boom',
      logDir: '/logs/caddy',
    });
    b.emitRaw(`e2e.run.failed.${runId}`, { error: 'suite aborted', durationMs: 60 });
    b.close();

    const result = runResult(ctx, runId) as {
      status: string;
      failingStage: { name: string; logDir: string };
    };
    expect(result.status).toBe('failed');
    expect(result.failingStage).toMatchObject({ name: 'caddy-deploy', logDir: '/logs/caddy' });
  });

  test('running run reports per-test progress', () => {
    const runId = 'r3';
    const b = bus();
    b.emitRaw(`e2e.run.started.${runId}`, {
      scenario: 'multi-test',
      testNames: ['a', 'b'],
      startedAt: 1,
    });
    b.emitRaw(`e2e.test.completed.${runId}`, {
      name: 'a',
      status: 'pass',
      durationMs: 10,
      logDir: '/l/a',
    });
    b.emitRaw(`e2e.test.started.${runId}`, { name: 'b' });
    b.close();

    expect(runStatus(ctx, runId)).toMatchObject({
      status: 'running',
      testsTotal: 2,
      testsCompleted: 1,
      passed: 1,
      currentTest: 'b',
    });
  });
});

describe('env_check', () => {
  test('returns a structured report without throwing (sections degrade gracefully)', () => {
    const report = envCheck(ctx, { skipDeep: true }) as Record<string, unknown>;
    expect(report).toHaveProperty('runLock');
    expect(report).toHaveProperty('docker');
    expect(report).toHaveProperty('sharedInfra');
    expect(report).toHaveProperty('netapps');
    expect(report).toHaveProperty('npmConsumerStaging');
    expect(report.busPath).toBe(ctx.busPath);
  });
});
