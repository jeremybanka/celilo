import { describe, expect, test } from 'bun:test';
import { parseLine } from '../src/parse-line';
import type { DisplaySink } from '../src/parse-line';

// ─── Helpers ────────────────────────────────────────────────────────

function makeSink() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const sink: DisplaySink = {
    startStep: (...args) => calls.push({ method: 'startStep', args }),
    pushStep: (...args) => calls.push({ method: 'pushStep', args }),
    doneStep: (...args) => calls.push({ method: 'doneStep', args }),
    failStep: (...args) => calls.push({ method: 'failStep', args }),
    instantEvent: (...args) => calls.push({ method: 'instantEvent', args }),
    subEvent: (...args) => calls.push({ method: 'subEvent', args }),
  };
  return { sink, calls };
}

// Strip ANSI codes so assertions aren't brittle. Built from String.fromCharCode
// so the test file source doesn't contain a literal control character (biome's
// noControlCharactersInRegex would otherwise flag the inline regex).
const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
function stripAnsi(s: string): string {
  return s.replace(ANSI_PATTERN, '');
}

// ─── Progress protocol ──────────────────────────────────────────────

describe('progress protocol', () => {
  test('[progress:start] calls startStep with doing and done', () => {
    const { sink, calls } = makeSink();
    parseLine('[progress:start] deploying caddy | caddy deployed', sink);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({ method: 'startStep', args: ['deploying caddy', 'caddy deployed'] });
  });

  test('[progress:push] calls pushStep with doing and done', () => {
    const { sink, calls } = makeSink();
    parseLine('[progress:push] dns_internal.registerRecord | done', sink);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      method: 'pushStep',
      args: ['dns_internal.registerRecord', 'done'],
    });
  });

  test('[progress:done] calls doneStep with no message', () => {
    const { sink, calls } = makeSink();
    parseLine('[progress:done]', sink);
    expect(calls[0]).toEqual({ method: 'doneStep', args: [undefined] });
  });

  test('[progress:done] calls doneStep with override message', () => {
    const { sink, calls } = makeSink();
    parseLine('[progress:done] caddy ready', sink);
    expect(calls[0]).toEqual({ method: 'doneStep', args: ['caddy ready'] });
  });

  test('[progress:fail] calls failStep', () => {
    const { sink, calls } = makeSink();
    parseLine('[progress:fail] something went wrong', sink);
    expect(calls[0]).toEqual({ method: 'failStep', args: ['something went wrong'] });
  });

  test('[progress] legacy calls instantEvent', () => {
    const { sink, calls } = makeSink();
    parseLine('[progress] caddy imported', sink);
    expect(calls[0]).toEqual({ method: 'instantEvent', args: ['caddy imported'] });
  });
});

// ─── Ansible progress markers ───────────────────────────────────────

describe('ansible progress markers', () => {
  test('[ansible:play] emits subEvent with ▶ prefix', () => {
    const { sink, calls } = makeSink();
    parseLine('[ansible:play] Install caddy', sink);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('subEvent');
    expect(stripAnsi(calls[0].args[0] as string)).toBe('▶ Install caddy');
  });

  test('[ansible:task] emits subEvent with bullet indent', () => {
    const { sink, calls } = makeSink();
    parseLine('[ansible:task] Copy binary to /usr/bin', sink);
    expect(calls[0].method).toBe('subEvent');
    expect(stripAnsi(calls[0].args[0] as string)).toBe('  • Copy binary to /usr/bin');
  });

  test('[ansible:handler] emits subEvent with ↺ prefix', () => {
    const { sink, calls } = makeSink();
    parseLine('[ansible:handler] Restart caddy', sink);
    expect(calls[0].method).toBe('subEvent');
    expect(stripAnsi(calls[0].args[0] as string)).toBe('  ↺ Restart caddy');
  });

  test('[ansible:recap] with failed=0 shows green checkmark', () => {
    const { sink, calls } = makeSink();
    parseLine('[ansible:recap] myhost : ok=5 changed=2 unreachable=0 failed=0', sink);
    expect(calls[0].method).toBe('subEvent');
    const msg = calls[0].args[0] as string;
    expect(stripAnsi(msg)).toContain('myhost : ok=5');
    // Should use green ✔
    expect(msg).toContain('\x1b[32m✔');
  });

  test('[ansible:recap] with failed=1 shows red ✗', () => {
    const { sink, calls } = makeSink();
    parseLine('[ansible:recap] myhost : ok=3 changed=0 unreachable=0 failed=1', sink);
    expect(calls[0].method).toBe('subEvent');
    const msg = calls[0].args[0] as string;
    expect(msg).toContain('\x1b[31m✗');
  });
});

// ─── Celilo CLI signals ─────────────────────────────────────────────

describe('celilo CLI signals', () => {
  test('module deployed successfully shows subEvent', () => {
    const { sink, calls } = makeSink();
    parseLine("Module 'caddy' deployed successfully", sink);
    expect(calls[0].method).toBe('subEvent');
    expect(stripAnsi(calls[0].args[0] as string)).toContain('caddy deployed');
  });

  test('module imported shows subEvent', () => {
    const { sink, calls } = makeSink();
    parseLine('Successfully imported module: caddy', sink);
    expect(calls[0].method).toBe('subEvent');
    expect(stripAnsi(calls[0].args[0] as string)).toContain('caddy imported');
  });

  test('Deploying software shows running Ansible', () => {
    const { sink, calls } = makeSink();
    parseLine('Deploying software...', sink);
    expect(calls[0]).toEqual({ method: 'subEvent', args: ['running Ansible'] });
  });

  test('Software deployed shows Ansible done', () => {
    const { sink, calls } = makeSink();
    parseLine('Software deployed', sink);
    expect(calls[0].method).toBe('subEvent');
    expect(stripAnsi(calls[0].args[0] as string)).toContain('Ansible done');
  });

  test('on_install hook shows running on_install hook', () => {
    const { sink, calls } = makeSink();
    parseLine('Running on_install hook for caddy', sink);
    expect(calls[0]).toEqual({ method: 'subEvent', args: ['running on_install hook'] });
  });

  test('Infrastructure selected shows subEvent', () => {
    const { sink, calls } = makeSink();
    parseLine('Infrastructure selected: machine iot', sink);
    expect(calls[0]).toEqual({ method: 'subEvent', args: ['infrastructure selected'] });
  });

  test('Terraform skipped shows subEvent', () => {
    const { sink, calls } = makeSink();
    parseLine('Terraform skipped (existing machine)', sink);
    expect(calls[0]).toEqual({
      method: 'subEvent',
      args: ['terraform skipped (existing machine)'],
    });
  });

  test('RETRYING shows retries left', () => {
    const { sink, calls } = makeSink();
    parseLine('RETRYING: wait for port (3 retries left)', sink);
    expect(calls[0]).toEqual({ method: 'subEvent', args: ['health check (3 retries left)'] });
  });
});

// ─── Hook log output ────────────────────────────────────────────────

describe('hook log output', () => {
  test('[moduleId:hookName] is shown as hook: message when verbose', () => {
    const { sink, calls } = makeSink();
    parseLine('[caddy:on_install] Registering route /api', sink, { verbose: true });
    expect(calls[0].method).toBe('subEvent');
    expect(stripAnsi(calls[0].args[0] as string)).toBe('hook: Registering route /api');
  });

  test('[moduleId:hookName] is suppressed by default', () => {
    const { sink, calls } = makeSink();
    parseLine('[caddy:on_install] Registering route /api', sink);
    expect(calls).toHaveLength(0);
  });

  test('[module-with-dashes:hook_name] matches correctly when verbose', () => {
    const { sink, calls } = makeSink();
    parseLine('[lunacycle-web:on_update] Uploading assets', sink, { verbose: true });
    expect(calls[0].method).toBe('subEvent');
    expect(stripAnsi(calls[0].args[0] as string)).toBe('hook: Uploading assets');
  });

  test('[ansible:play] is NOT matched as hook log (ansible markers take priority)', () => {
    const { sink, calls } = makeSink();
    parseLine('[ansible:play] Deploy app', sink);
    expect(calls[0].method).toBe('subEvent');
    // Should be the ▶ ansible play format, not hook:
    expect(stripAnsi(calls[0].args[0] as string)).toBe('▶ Deploy app');
  });
});

// ─── Error lines ────────────────────────────────────────────────────

describe('error lines', () => {
  test('lines with Error: show red ✗ subEvent', () => {
    const { sink, calls } = makeSink();
    parseLine('CeliloCommandError: module not found', sink);
    expect(calls[0].method).toBe('subEvent');
    expect(stripAnsi(calls[0].args[0] as string)).toContain('module not found');
  });

  test('bun test errors are suppressed', () => {
    const { sink, calls } = makeSink();
    parseLine('bun test Error: something', sink);
    expect(calls).toHaveLength(0);
  });

  test('ipv4 address in use errors are suppressed', () => {
    const { sink, calls } = makeSink();
    parseLine('Error: bind: ipv4: Address already in use', sink);
    expect(calls).toHaveLength(0);
  });

  test('camelCase variable names containing "Error:" are NOT matched as errors', () => {
    // bun prints source context for failing tests; lines like
    //   let stageError: string | null = null;
    // should not be mistaken for an "Error:" message.
    const { sink, calls } = makeSink();
    parseLine('  let stageError: string | null = null;', sink);
    expect(calls).toHaveLength(0);
  });

  test('standalone "Error:" at start of line is matched', () => {
    const { sink, calls } = makeSink();
    parseLine('Error: something went wrong', sink);
    expect(calls[0].method).toBe('subEvent');
    expect(stripAnsi(calls[0].args[0] as string)).toContain('something went wrong');
  });
});

// ─── No-op lines ────────────────────────────────────────────────────

describe('no-op lines', () => {
  test('unrecognized lines produce no calls', () => {
    const { sink, calls } = makeSink();
    parseLine('Some random log line from bun test output', sink);
    expect(calls).toHaveLength(0);
  });

  test('empty string produces no calls', () => {
    const { sink, calls } = makeSink();
    parseLine('', sink);
    expect(calls).toHaveLength(0);
  });
});
