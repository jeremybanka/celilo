import { describe, expect, test } from 'bun:test';
import {
  applyRenderedConfig,
  fetchFile,
  grepLog,
  probe,
  pushFile,
  remoteExec,
  runAppCommand,
  runAppCommandWithSecret,
  serviceCtl,
  streamBackup,
  streamRestore,
  tailLog,
  waitFor,
} from './remote';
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

  test('renders user, port, and identity file for an off-fleet target', () => {
    const mock = createMockRunner([
      { match: /^ssh /, result: { ok: true, stdout: '', stderr: '' } },
    ]);
    remoteExec(
      { ipv4_address: 'host.example.com', user: 'theglo18', port: 7822, identityFile: '/k/id_ed' },
      'whoami',
      {},
      mock.run,
    );
    expect(mock.calls[0].cmd).toBe(
      "ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=5 -p 7822 -i '/k/id_ed' theglo18@host.example.com 'whoami'",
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

describe('streaming primitives', () => {
  test('streamBackup redirects the producer stdout to a local file (shell-level)', () => {
    const mock = createMockRunner([
      { match: /^ssh /, result: { ok: true, stdout: '', stderr: '' } },
    ]);
    streamBackup(
      system,
      'tar -cf - -C /var/lib/forgejo repositories',
      '/backup/repos.tar',
      mock.run,
    );
    const cmd = mock.calls[0].cmd;
    expect(cmd).toContain('tar -cf - -C /var/lib/forgejo repositories');
    // local-shell redirect, OUTSIDE the ssh-quoted command, to the escaped path
    expect(cmd).toContain("> '/backup/repos.tar'");
    expect(cmd.indexOf('root@')).toBeLessThan(cmd.indexOf('>')); // redirect is appended after the ssh invocation
  });

  test('streamRestore pipes a local file into the consumer stdin (shell-level)', () => {
    const mock = createMockRunner([
      { match: /^cat /, result: { ok: true, stdout: '', stderr: '' } },
    ]);
    streamRestore(system, '/restore/repos.tar', 'tar -xf - -C /var/lib/forgejo', mock.run);
    const cmd = mock.calls[0].cmd;
    expect(cmd).toStartWith("cat '/restore/repos.tar' | ssh ");
    expect(cmd).toContain('tar -xf - -C /var/lib/forgejo');
  });

  test('fetchFile is cat-sugar over streamBackup', () => {
    const mock = createMockRunner([
      { match: /^ssh /, result: { ok: true, stdout: '', stderr: '' } },
    ]);
    fetchFile(system, '/etc/forgejo/app.ini', '/backup/app.ini', mock.run);
    const cmd = mock.calls[0].cmd;
    expect(cmd).toContain('cat '); // remote cat of the source
    expect(cmd).toContain('/etc/forgejo/app.ini');
    expect(cmd).toContain("> '/backup/app.ini'");
  });

  test('pushFile is cat>-sugar over streamRestore', () => {
    const mock = createMockRunner([
      { match: /^cat /, result: { ok: true, stdout: '', stderr: '' } },
    ]);
    pushFile(system, '/restore/forgejo.db', '/var/lib/forgejo/data/forgejo.db', mock.run);
    const cmd = mock.calls[0].cmd;
    expect(cmd).toStartWith("cat '/restore/forgejo.db' | ssh ");
    expect(cmd).toContain('cat > '); // remote write
    expect(cmd).toContain('/var/lib/forgejo/data/forgejo.db');
  });

  test('streaming passes opts (long timeout) through', () => {
    const mock = createMockRunner([
      { match: /ssh|cat/, result: { ok: true, stdout: '', stderr: '' } },
    ]);
    streamBackup(system, 'pg_dump', '/b.sql', mock.run, { timeoutMs: 180_000 });
    expect(mock.calls[0].timeoutMs).toBe(180_000);
  });
});

describe('applyRenderedConfig', () => {
  test('backs up, writes content via stdin, validates, then applies (one round-trip)', () => {
    const mock = createMockRunner([
      { match: /^ssh /, result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' } },
    ]);
    const r = applyRenderedConfig({
      target: system,
      path: '/etc/caddy/Caddyfile',
      content: 'example.com {\n  respond "hi"\n}\n',
      validate: 'caddy validate --config {path} --adapter caddyfile',
      apply: 'caddy reload --config {path} --force',
      runner: mock.run,
    });
    expect(r.ok).toBe(true);
    const cmd = mock.calls[0].cmd;
    // content rides stdin (newline-safe), never the command line
    expect(mock.calls[0].input).toBe('example.com {\n  respond "hi"\n}\n');
    expect(cmd).not.toContain('respond');
    // the on-box script (path bare-substring survives the outer ssh escaping):
    // backup, write, validate (with {path} substituted), apply, rollback markers
    expect(cmd).toContain('cp -a');
    expect(cmd).toContain('/etc/caddy/Caddyfile.celilo-bak');
    expect(cmd).toContain('cat >');
    expect(cmd).toContain('caddy validate --config');
    expect(cmd).toContain('/etc/caddy/Caddyfile');
    expect(cmd).toContain('caddy reload --config');
    expect(cmd).toContain('CELILO_VALIDATE_FAILED');
  });

  test('.celilo-prev is a copy of the render just applied, NOT the file it replaced', () => {
    // The durable "what celilo last rendered" record a whole-file converge needs
    // to tell a removal it authored from one it cannot explain (D6).
    //
    // Retaining the REPLACED file (the old `mv <bak> <prev>`) left this record a
    // generation stale: a rule authored by render N is absent from it at render
    // N+1, so withdrawing that rule reads as foreign state and the converge
    // refuses. Deploy-then-uninstall hit it every time — `unexposeService`
    // swallowed the refusal and the DNAT stayed open. caddy-uninstall stage 2
    // caught it; the previous version of THIS test did not, because it only
    // asserted `.celilo-prev` was mentioned somewhere, which both shapes satisfy.
    const mock = createMockRunner([
      { match: /^ssh /, result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' } },
    ]);
    applyRenderedConfig({
      target: system,
      path: '/etc/iptables/rules.v4',
      content: '*filter\nCOMMIT\n',
      validate: 'iptables-restore --test < {path}',
      apply: 'iptables-restore < {path}',
      runner: mock.run,
    });
    const cmd = mock.calls[0].cmd;
    // prev is produced FROM the target path — i.e. the content just validated
    // and applied — so `persisted` and `previous` agree whenever celilo wrote
    // the file, and diverge exactly when something else did.
    // Paths are shell-escaped inside the ssh argument, so match the line shape
    // rather than the quoting: a `cp -a` from the target path to `.celilo-prev`.
    expect(cmd).toMatch(/cp -a [^\n]*rules\.v4[^\n]*rules\.v4\.celilo-prev/);
    // and never from the backup, which is the stale-by-one shape.
    expect(cmd).not.toMatch(/mv[^\n]*celilo-bak[^\n]*celilo-prev/);
  });

  test('can keep state artifacts outside a daemon include directory', () => {
    const mock = createMockRunner([
      { match: /^ssh /, result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' } },
    ]);
    applyRenderedConfig({
      target: system,
      path: '/etc/dnsmasq.d/celilo-internal.conf',
      statePath: '/var/lib/celilo/config-state/dnsmasq-internal',
      content: 'port=0\n',
      validate: 'dnsmasq --test --conf-file={path}',
      apply: 'systemctl restart dnsmasq',
      runner: mock.run,
    });

    const cmd = mock.calls[0].cmd;
    expect(cmd).toContain('/var/lib/celilo/config-state/dnsmasq-internal.celilo-bak');
    expect(cmd).toContain('/var/lib/celilo/config-state/dnsmasq-internal.celilo-prev');
    expect(cmd).toContain('rm -f');
    expect(cmd).toContain('/etc/dnsmasq.d/celilo-internal.conf.celilo-bak');
    expect(cmd).toContain('/etc/dnsmasq.d/celilo-internal.conf.celilo-prev');
  });

  test('surfaces a validate failure as ok:false (config not activated)', () => {
    const mock = createMockRunner([
      { match: /^ssh /, result: { ok: false, stdout: '', stderr: 'CELILO_VALIDATE_FAILED' } },
    ]);
    const r = applyRenderedConfig({
      target: system,
      path: '/etc/unbound/celilo-views.conf',
      content: 'view: bad',
      validate: 'unbound-checkconf',
      apply: 'systemctl reload unbound',
      runner: mock.run,
    });
    expect(r.ok).toBe(false);
    expect(r.stderr).toContain('CELILO_VALIDATE_FAILED');
  });

  test('knot-style validate needs no {path} (checks the assembled config)', () => {
    const mock = createMockRunner([
      { match: /^ssh /, result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' } },
    ]);
    applyRenderedConfig({
      target: system,
      path: '/etc/unbound/unbound.conf.d/celilo-views.conf',
      content: 'view:\n  name: x\n',
      validate: 'unbound-checkconf',
      apply: 'systemctl reload unbound',
      runner: mock.run,
    });
    expect(mock.calls[0].cmd).toContain('unbound-checkconf');
    expect(mock.calls[0].cmd).toContain('systemctl reload unbound');
  });
});

describe('tailLog / grepLog', () => {
  test('tailLog reads the last N journal lines with an optional grep', () => {
    const mock = createMockRunner([
      { match: /^ssh /, result: { ok: true, stdout: 'ACME error…', stderr: '' } },
    ]);
    tailLog({ target: system, unit: 'caddy', grep: 'ACME', lines: 25, runner: mock.run });
    const cmd = mock.calls[0].cmd;
    expect(cmd).toContain('journalctl -u caddy --no-pager -n 25');
    expect(cmd).toContain('grep -F'); // pattern is escaped; bare token survives
    expect(cmd).toContain('ACME');
  });

  test('tailLog supports a case-insensitive regex grep (caddy ACME diagnose)', () => {
    const mock = createMockRunner([
      { match: /^ssh /, result: { ok: true, stdout: '', stderr: '' } },
    ]);
    tailLog({
      target: system,
      unit: 'caddy',
      grep: 'ACME|tls',
      regex: true,
      ignoreCase: true,
      runner: mock.run,
    });
    expect(mock.calls[0].cmd).toContain('grep -Ei');
  });

  test('grepLog searches the whole journal for a pattern', () => {
    const mock = createMockRunner([
      { match: /^ssh /, result: { ok: true, stdout: '', stderr: '' } },
    ]);
    grepLog({ target: system, unit: 'caddy', grep: 'certificate obtained', runner: mock.run });
    const cmd = mock.calls[0].cmd;
    expect(cmd).toContain('journalctl -u caddy --no-pager');
    expect(cmd).toContain('grep -F');
    expect(cmd).toContain('certificate obtained');
    expect(cmd).not.toContain('-n '); // no tail limit
  });
});

describe('waitFor', () => {
  test('returns true as soon as the predicate passes (no sleep when already ready)', async () => {
    let calls = 0;
    const ok = await waitFor(
      () => {
        calls++;
        return true;
      },
      { attempts: 5, intervalMs: 1 },
    );
    expect(ok).toBe(true);
    expect(calls).toBe(1); // checked once, never slept
  });

  test('polls until the predicate flips, firing onAttempt heartbeats', async () => {
    let n = 0;
    const beats: number[] = [];
    const ok = await waitFor(() => ++n >= 3, {
      attempts: 10,
      intervalMs: 1,
      onAttempt: (a) => beats.push(a),
    });
    expect(ok).toBe(true);
    expect(n).toBe(3);
    expect(beats).toEqual([1, 2]); // heartbeat after each of the two failed polls
  });

  test('gives up after the attempt budget and returns false', async () => {
    let n = 0;
    const ok = await waitFor(
      () => {
        n++;
        return false;
      },
      { attempts: 3, intervalMs: 1 },
    );
    expect(ok).toBe(false);
    expect(n).toBe(3); // exactly `attempts` checks
  });

  test('timeoutMs bounds the wait by wall clock, not by poll count', async () => {
    let n = 0;
    const started = Date.now();
    const ok = await waitFor(
      () => {
        n++;
        return false;
      },
      // No `attempts`: the deadline is the whole budget. Without a wall-clock
      // bound this would poll the default 30 times.
      { intervalMs: 5, timeoutMs: 40 },
    );
    expect(ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(400);
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(30);
  });

  test('a budget already spent still gets one real check', async () => {
    // caddy passes acmeTimeoutMs: 1 in its tests to mean "poll once, then the
    // budget is gone". A deadline checked BEFORE the poll would observe
    // nothing at all and report a timeout it never measured.
    let n = 0;
    const ok = await waitFor(
      () => {
        n++;
        return false;
      },
      // Zero rather than one millisecond so the assertion is about the
      // ordering of the check, not about the clock.
      { intervalMs: 0, timeoutMs: 0 },
    );
    expect(ok).toBe(false);
    expect(n).toBe(1);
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
