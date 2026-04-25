import { describe, expect, test } from 'bun:test';
import { createMockRunner, createSilentLogger } from '@celilo/capabilities';
import { createKnotDnsInternal } from './dns-internal-functions';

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
