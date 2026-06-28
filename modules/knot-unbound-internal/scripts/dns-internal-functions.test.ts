import { describe, expect, test } from 'bun:test';
import { createMockRunner, createSilentLogger } from '@celilo/capabilities';
import { createKnotDnsInternal, deriveZone } from './dns-internal-functions';

describe('deriveZone', () => {
  const zones = ['example.net', 'celilo.computer'];

  test('subdomain matches its parent zone', () => {
    expect(deriveZone('www.celilo.computer', zones)).toBe('celilo.computer');
    expect(deriveZone('app.example.net', zones)).toBe('example.net');
  });

  test('trailing-dot FQDN is handled', () => {
    expect(deriveZone('www.celilo.computer.', zones)).toBe('celilo.computer');
  });

  test('apex host matches its own zone', () => {
    expect(deriveZone('celilo.computer', zones)).toBe('celilo.computer');
  });

  test('picks the LONGEST matching suffix', () => {
    expect(deriveZone('a.celilo.computer', ['computer', 'celilo.computer'])).toBe('celilo.computer');
  });

  test('no match returns undefined', () => {
    expect(deriveZone('host.example.org', zones)).toBeUndefined();
  });

  test('a host ending in the zone string but not on a dot boundary does not match', () => {
    expect(deriveZone('notexample.net', ['example.net'])).toBeUndefined();
  });
});

describe('createKnotDnsInternal.reconcileViews', () => {
  const zoneSubnets = [
    { zone: 'dmz', subnet: '10.0.10.0/24' },
    { zone: 'app', subnet: '10.0.20.0/24' },
  ];

  function makeViewCap(responses: Parameters<typeof createMockRunner>[0]) {
    const runner = createMockRunner(responses);
    const cap = createKnotDnsInternal({
      run: runner.run,
      serverIp: '10.0.10.5',
      zone: 'celilo.computer',
      zoneSubnets,
      tsigKey: 'SEKRET==',
      logger: createSilentLogger(),
    });
    return { cap, runner };
  }

  test('SSHes the reconcile script to the resolver and embeds the full override set', async () => {
    const { cap, runner } = makeViewCap([
      { match: 'ssh', result: { ok: true, stdout: 'RECONCILE_OK', stderr: '' } },
    ]);

    await cap.reconcileViews?.([
      { host: 'git.celilo.computer', ip: '10.0.10.10' },
      { host: 'auth.celilo.computer', ip: '10.0.10.10' },
    ]);

    expect(runner.calls).toHaveLength(1);
    const cmd = runner.calls[0].cmd;
    expect(cmd).toContain('ssh -o StrictHostKeyChecking=no');
    expect(cmd).toContain('root@10.0.10.5');
    // Decode the embedded config and assert it carries both hosts + both zones.
    const b64 = (cmd.match(/printf %s '([^']+)'/) as RegExpMatchArray)[1];
    const config = Buffer.from(b64, 'base64').toString('utf-8');
    expect(config).toContain('access-control-view: 10.0.10.0/24 dmz-view');
    expect(config).toContain('access-control-view: 10.0.20.0/24 app-view');
    expect(config).toContain('"git.celilo.computer. 300 IN A 10.0.10.10"');
    expect(config).toContain('"auth.celilo.computer. 300 IN A 10.0.10.10"');
  });

  test('throws when the resolver does not report RECONCILE_OK', async () => {
    const { cap } = makeViewCap([
      { match: 'ssh', result: { ok: false, stdout: '', stderr: 'unbound-checkconf failed' } },
    ]);
    await expect(cap.reconcileViews?.([{ host: 'git.celilo.computer', ip: '10.0.10.10' }])).rejects.toThrow(
      /reconcile failed on 10\.0\.10\.5/,
    );
  });

  test('empty override set still reconciles (clears views to baseline)', async () => {
    const { cap, runner } = makeViewCap([
      { match: 'ssh', result: { ok: true, stdout: 'RECONCILE_OK', stderr: '' } },
    ]);
    await cap.reconcileViews?.([]);
    const b64 = (runner.calls[0].cmd.match(/printf %s '([^']+)'/) as RegExpMatchArray)[1];
    const config = Buffer.from(b64, 'base64').toString('utf-8');
    expect(config).toContain('name: "dmz-view"');
    expect(config).not.toContain('300 IN A');
  });
});

function makeDeps(responses: Parameters<typeof createMockRunner>[0]) {
  const runner = createMockRunner(responses);
  const logger = createSilentLogger();
  const cap = createKnotDnsInternal({
    run: runner.run,
    serverIp: '10.0.10.5',
    zone: 'example.org',
    tsigKey: 'SEKRET==',
    logger,
  });
  return { cap, runner, logger };
}

describe('createKnotDnsInternal.registerRecord', () => {
  test('invokes nsupdate with the expected TSIG command', async () => {
    const { cap, runner } = makeDeps([
      { match: 'nsupdate', result: { ok: true, stdout: '', stderr: '' } },
    ]);

    await cap.registerRecord({ host: 'www.example.org', type: 'A', value: '1.2.3.4' });

    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0].cmd).toBe('nsupdate -y hmac-sha256:celilo-key:SEKRET==');
  });

  test('sends a well-formed add-update script over stdin', async () => {
    const { cap, runner } = makeDeps([
      { match: 'nsupdate', result: { ok: true, stdout: '', stderr: '' } },
    ]);

    await cap.registerRecord({ host: 'www.example.org', type: 'A', value: '1.2.3.4' });

    expect(runner.calls[0].input).toBe(
      [
        'server 10.0.10.5 5353',
        'zone example.org.',
        'update add www.example.org. 300 A 1.2.3.4',
        'send',
        '',
      ].join('\n'),
    );
  });

  test('throws with stderr when nsupdate fails', async () => {
    const { cap } = makeDeps([
      { match: 'nsupdate', result: { ok: false, stdout: '', stderr: 'update failed: NOTAUTH' } },
    ]);

    await expect(
      cap.registerRecord({ host: 'www.example.org', type: 'A', value: '1.2.3.4' }),
    ).rejects.toThrow(/nsupdate failed: update failed: NOTAUTH/);
  });
});

describe('createKnotDnsInternal multi-zone routing', () => {
  function makeMultiZoneDeps(responses: Parameters<typeof createMockRunner>[0]) {
    const runner = createMockRunner(responses);
    const cap = createKnotDnsInternal({
      run: runner.run,
      serverIp: '10.0.10.5',
      zone: 'iamtheinternet.org',
      zones: ['example.net', 'celilo.computer'],
      tsigKey: 'SEKRET==',
      logger: createSilentLogger(),
    });
    return { cap, runner };
  }

  test('nsupdate script targets the suffix-derived zone, not the primary', async () => {
    const { cap, runner } = makeMultiZoneDeps([
      { match: 'nsupdate', result: { ok: true, stdout: '', stderr: '' } },
    ]);

    await cap.registerRecord({ host: 'www.celilo.computer', type: 'A', value: '10.0.0.9' });

    // The `zone` line must be the matched zone — a wrong zone => NOTAUTH.
    expect(runner.calls[0].input).toContain('zone celilo.computer.');
    expect(runner.calls[0].input).toContain('update add www.celilo.computer. 300 A 10.0.0.9');
  });

  test('explicit request.zone overrides suffix derivation', async () => {
    const { cap, runner } = makeMultiZoneDeps([
      { match: 'nsupdate', result: { ok: true, stdout: '', stderr: '' } },
    ]);

    await cap.registerRecord({
      host: 'www.celilo.computer',
      type: 'A',
      value: '10.0.0.9',
      zone: 'example.net',
    });

    expect(runner.calls[0].input).toContain('zone example.net.');
  });

  test('a host matching no authoritative zone throws (no nsupdate sent)', async () => {
    const { cap, runner } = makeMultiZoneDeps([
      { match: 'nsupdate', result: { ok: true, stdout: '', stderr: '' } },
    ]);

    await expect(
      cap.registerRecord({ host: 'host.example.org', type: 'A', value: '1.1.1.1' }),
    ).rejects.toThrow(/No internal zone matches host/);
    expect(runner.calls).toHaveLength(0);
  });

  test('single-zone deployment (no zones) still routes to the primary zone', async () => {
    const runner = createMockRunner([
      { match: 'nsupdate', result: { ok: true, stdout: '', stderr: '' } },
    ]);
    const cap = createKnotDnsInternal({
      run: runner.run,
      serverIp: '10.0.10.5',
      zone: 'example.org',
      // no zones
      tsigKey: 'SEKRET==',
      logger: createSilentLogger(),
    });

    await cap.registerRecord({ host: 'anything.example.org', type: 'A', value: '1.1.1.1' });
    expect(runner.calls[0].input).toContain('zone example.org.');
  });
});

describe('createKnotDnsInternal.deleteRecord', () => {
  test('emits a delete-update line', async () => {
    const { cap, runner } = makeDeps([
      { match: 'nsupdate', result: { ok: true, stdout: '', stderr: '' } },
    ]);

    await cap.deleteRecord({ host: 'www.example.org', type: 'A', value: '1.2.3.4' });

    expect(runner.calls[0].input).toContain('update delete www.example.org. A 1.2.3.4');
  });

  test('logs the deletion', async () => {
    const { cap, logger } = makeDeps([
      { match: 'nsupdate', result: { ok: true, stdout: '', stderr: '' } },
    ]);

    await cap.deleteRecord({ host: 'api.example.org', type: 'A', value: '10.0.0.1' });

    expect(logger.messages.some((m) => m.message.includes('Deleting A api.example.org.'))).toBe(
      true,
    );
  });
});
