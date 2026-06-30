import { describe, expect, test } from 'bun:test';
import { probe, remoteExec, runAppCommand, runAppCommandWithSecret, serviceCtl } from './remote';
import { createMockRunner } from './testing';
import type { DeployedSystem } from './types';

const system: DeployedSystem = {
  name: 'cache',
  hostname: 'cache',
  ipv4_address: '10.0.0.5',
  zone: 'internal',
  infrastructure: { type: 'container_service' },
};

describe('remoteExec', () => {
  test('builds an ssh invocation to root@<ip> with the escaped command', () => {
    const mock = createMockRunner([
      { match: /^ssh /, result: { ok: true, stdout: 'hi', stderr: '' } },
    ]);
    const r = remoteExec(system, 'echo hi', {}, mock.run);
    expect(r.stdout).toBe('hi');
    expect(mock.calls[0].cmd).toBe(
      "ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=5 root@10.0.0.5 'echo hi'",
    );
  });

  test('passes RunOptions through to the runner', () => {
    const mock = createMockRunner([{ match: 'ssh', result: { ok: true, stdout: '', stderr: '' } }]);
    remoteExec(system, 'cat', { input: 'payload', timeoutMs: 99 }, mock.run);
    expect(mock.calls[0].input).toBe('payload');
    expect(mock.calls[0].timeoutMs).toBe(99);
  });
});

describe('serviceCtl', () => {
  test('builds `systemctl <action> <unit>` over ssh and returns the result', () => {
    const mock = createMockRunner([
      { match: 'systemctl restart caddy', result: { ok: true, stdout: '', stderr: '' } },
    ]);
    const r = serviceCtl(system, 'caddy', 'restart', mock.run);
    expect(r.ok).toBe(true);
    expect(mock.calls[0].cmd).toContain('systemctl restart caddy');
  });

  test('non-zero exit surfaces as ok:false (caller decides if fatal)', () => {
    const mock = createMockRunner([
      { match: 'systemctl', result: { ok: false, stdout: '', stderr: 'Unit not found' } },
    ]);
    expect(serviceCtl(system, 'nope', 'stop', mock.run).ok).toBe(false);
  });

  test('passes opts (timeout) through', () => {
    const mock = createMockRunner([
      { match: 'systemctl', result: { ok: true, stdout: '', stderr: '' } },
    ]);
    serviceCtl(system, 'caddy', 'disable', mock.run, { timeoutMs: 15_000 });
    expect(mock.calls[0].timeoutMs).toBe(15_000);
  });
});

describe('runAppCommand', () => {
  test('runs the command on the box and returns stdout', () => {
    const mock = createMockRunner([
      { match: 'rm -rf /etc/caddy', result: { ok: true, stdout: '', stderr: '' } },
    ]);
    const r = runAppCommand(system, 'rm -rf /etc/caddy/Caddyfile', mock.run);
    expect(r.ok).toBe(true);
    expect(mock.calls[0].cmd).toContain('rm -rf /etc/caddy/Caddyfile');
  });
});

describe('runAppCommandWithSecret', () => {
  test('keeps the secret OFF the ssh string and delivers it on stdin', () => {
    const mock = createMockRunner([
      { match: /^ssh /, result: { ok: true, stdout: 'ok', stderr: '' } },
    ]);
    const secret = 'super-secret-token-123';
    const r = runAppCommandWithSecret(system, 'app register --token "$SECRET"', secret, mock.run);
    expect(r.ok).toBe(true);
    // the plaintext must NOT appear in the ssh invocation
    expect(mock.calls[0].cmd).not.toContain(secret);
    // ...but it IS delivered on stdin (with a trailing newline for `read`)
    expect(mock.calls[0].input).toBe(`${secret}\n`);
    // the command reads it into $SECRET before running
    expect(mock.calls[0].cmd).toContain('IFS= read -r SECRET');
    expect(mock.calls[0].cmd).toContain('--token "$SECRET"');
  });
});

describe('probe', () => {
  test('systemd: active unit is healthy', () => {
    const mock = createMockRunner([
      {
        match: 'systemctl is-active',
        result: { ok: true, stdout: 'active\n', stderr: '' },
      },
    ]);
    const r = probe(system, { kind: 'systemd', unit: 'caddy.service' }, mock.run);
    expect(r.healthy).toBe(true);
    expect(r.detail).toContain('active');
    expect(mock.calls[0].cmd).toContain('systemctl is-active caddy.service');
  });

  test('systemd: inactive unit is unhealthy with state in detail', () => {
    const mock = createMockRunner([
      {
        match: 'systemctl is-active',
        result: { ok: false, stdout: 'inactive', stderr: '' },
      },
    ]);
    const r = probe(system, { kind: 'systemd', unit: 'caddy.service' }, mock.run);
    expect(r.healthy).toBe(false);
    expect(r.detail).toContain('inactive');
  });

  test('http: matching status is healthy', () => {
    const mock = createMockRunner([
      { match: 'curl', result: { ok: true, stdout: '200', stderr: '' } },
    ]);
    const r = probe(system, { kind: 'http', url: 'http://localhost:3000/-/ping' }, mock.run);
    expect(r.healthy).toBe(true);
    expect(r.detail).toContain('200');
  });

  test('http: accepts a status list and sends Host header', () => {
    const mock = createMockRunner([
      { match: 'curl', result: { ok: true, stdout: '308', stderr: '' } },
    ]);
    const r = probe(
      system,
      {
        kind: 'http',
        url: 'http://localhost',
        headers: { Host: 'app.example.com' },
        expectStatus: [200, 308],
      },
      mock.run,
    );
    expect(r.healthy).toBe(true);
    expect(mock.calls[0].cmd).toContain("-H '\\''Host: app.example.com'\\''");
  });

  test('http: wrong status is unhealthy and reports wanted', () => {
    const mock = createMockRunner([
      { match: 'curl', result: { ok: true, stdout: '503', stderr: '' } },
    ]);
    const r = probe(
      system,
      { kind: 'http', url: 'http://localhost:3000/-/ping', expectStatus: 200 },
      mock.run,
    );
    expect(r.healthy).toBe(false);
    expect(r.detail).toContain('wanted 200');
  });

  test('command: expectStdoutIncludes gates health', () => {
    const mock = createMockRunner([
      {
        match: 'iptables',
        result: { ok: true, stdout: 'Chain PREROUTING', stderr: '' },
      },
    ]);
    expect(
      probe(
        system,
        {
          kind: 'command',
          command: 'iptables -L',
          expectStdoutIncludes: 'PREROUTING',
        },
        mock.run,
      ).healthy,
    ).toBe(true);
    const mock2 = createMockRunner([
      {
        match: 'iptables',
        result: { ok: true, stdout: 'nothing', stderr: '' },
      },
    ]);
    expect(
      probe(
        system,
        {
          kind: 'command',
          command: 'iptables -L',
          expectStdoutIncludes: 'PREROUTING',
        },
        mock2.run,
      ).healthy,
    ).toBe(false);
  });
});
