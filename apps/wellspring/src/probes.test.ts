/**
 * §2.4 — the L7 protocol probes, and the parsing of what they report.
 *
 * The DNS probe is the one that matters most: it is the only thing in the tool
 * that would have caught the founding observation, and it catches it by
 * refusing to treat `NOERROR` as success on its own.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Deadline } from './exec';
import { dnsProbe, httpProbe, icmpProbe, parseCurl, parseDig, tcpProbe } from './probes';
import { fakeRunner } from './test-support';

const FIXTURES = join(import.meta.dir, '..', 'test-fixtures');
const fixture = (name: string): string => readFileSync(join(FIXTURES, name), 'utf-8');

describe('parseDig', () => {
  test('an answer', () => {
    const dig = parseDig(fixture('dig-answer.txt'));
    expect(dig).toMatchObject({
      rcode: 'NOERROR',
      answerCount: 1,
      truncated: false,
      queryTimeMs: 11,
      noResponse: false,
    });
  });

  test('THE FOUNDING OBSERVATION — NOERROR with zero answers', () => {
    const dig = parseDig(fixture('dig-empty-noerror.txt'));
    expect(dig.rcode).toBe('NOERROR');
    expect(dig.answerCount).toBe(0);
    expect(dig.noResponse).toBe(false);
  });

  test('SERVFAIL, and the truncation flag', () => {
    const dig = parseDig(fixture('dig-servfail.txt'));
    expect(dig.rcode).toBe('SERVFAIL');
    expect(dig.truncated).toBe(true);
  });

  test('no reply at all is distinguished from an error reply', () => {
    expect(parseDig(fixture('dig-no-reply.txt')).noResponse).toBe(true);
  });
});

describe('dnsProbe', () => {
  const deadline = Deadline.in(10_000);

  test('an empty NOERROR is a FAILURE, not a success', () => {
    // The whole tool exists because two shallower depths call this healthy.
    return dnsProbe(
      fakeRunner({ dig: { stdout: fixture('dig-empty-noerror.txt') } }),
      { server: '203.0.113.13', name: 'host.overlay.example' },
      deadline.clamp(2000),
    ).then((result) => {
      expect(result.outcome).toBe('fail');
      expect(result.detail).toContain('empty NOERROR');
    });
  });

  test('an answer is a success, with the server-reported latency', async () => {
    const result = await dnsProbe(
      fakeRunner({ dig: { stdout: fixture('dig-answer.txt') } }),
      { server: '192.0.2.151', name: 'host.overlay.example' },
      2000,
    );
    expect(result.outcome).toBe('ok');
    expect(result.latencyMs).toBe(11);
  });

  test('response codes are reported by name, because they imply different faults', async () => {
    const result = await dnsProbe(
      fakeRunner({ dig: { stdout: fixture('dig-servfail.txt') } }),
      { server: '203.0.113.13', name: 'host.overlay.example' },
      2000,
    );
    expect(result.detail).toContain('SERVFAIL');
  });

  test('no reply is reported as no reply, not as an error rcode', async () => {
    const result = await dnsProbe(
      fakeRunner({ dig: { stdout: fixture('dig-no-reply.txt'), code: 9 } }),
      { server: '203.0.113.13', name: 'host.overlay.example' },
      2000,
    );
    expect(result.outcome).toBe('fail');
    expect(result.detail).toContain('no DNS reply');
  });

  test('transport selection reaches dig as +tcp / +notcp', async () => {
    const runner = fakeRunner({ dig: { stdout: fixture('dig-answer.txt') } });
    await dnsProbe(runner, { server: '192.0.2.151', name: 'a.example', transport: 'tcp' }, 2000);
    await dnsProbe(runner, { server: '192.0.2.151', name: 'a.example', transport: 'udp' }, 2000);
    expect(runner.calls[0]).toContain('+tcp');
    expect(runner.calls[1]).toContain('+notcp');
  });
});

describe('icmpProbe', () => {
  test('a reply carries the round-trip time', async () => {
    const runner = fakeRunner({
      ping: { stdout: '64 bytes from 192.0.2.1: icmp_seq=0 ttl=64 time=1.234 ms\n' },
    });
    const result = await icmpProbe(runner, '192.0.2.1', 1500);
    expect(result).toMatchObject({ depth: 'l3', outcome: 'ok', latencyMs: 1.234 });
  });

  test('no reply is a depth result, never a verdict', async () => {
    const result = await icmpProbe(fakeRunner({ ping: { code: 2 } }), '192.0.2.1', 1500);
    expect(result).toMatchObject({ depth: 'l3', outcome: 'fail' });
  });
});

describe('tcpProbe', () => {
  test('a connection is a success', async () => {
    const result = await tcpProbe(fakeRunner({ nc: { code: 0 } }), '192.0.2.151', 53, 2000);
    expect(result.outcome).toBe('ok');
  });

  test('a refusal is distinguished from silence — a refusal means the host is up', async () => {
    const refused = await tcpProbe(
      fakeRunner({
        nc: {
          code: 1,
          stderr: 'nc: connectx to 192.0.2.151 port 53 (tcp) failed: Connection refused',
        },
      }),
      '192.0.2.151',
      53,
      2000,
    );
    const silent = await tcpProbe(
      fakeRunner({ nc: { code: 1, timedOut: true } }),
      '192.0.2.151',
      53,
      2000,
    );
    expect(refused.detail).toContain('refused');
    expect(silent.detail).toContain('no transport answer');
  });
});

describe('parseCurl and httpProbe', () => {
  const body = 'Success';
  const ok = { stdout: `<HTML>${body}</HTML>\n__ws__:200 0 198.51.100.7` };

  test('parseCurl splits the body from the write-out trailer', () => {
    const parsed = parseCurl(ok.stdout);
    expect(parsed).toMatchObject({ status: 200, sslVerifyResult: 0, remoteIp: '198.51.100.7' });
    expect(parsed?.body).toContain(body);
  });

  test('a body assertion holds where a status check would not', async () => {
    // An intercepting portal returns a success STATUS. Asserting on the status
    // would call this healthy; asserting on the body catches it, and calls it
    // `unexpected` rather than `fail` because the exchange did succeed.
    const portal = await httpProbe(
      fakeRunner({
        curl: { stdout: '<HTML>Sign in to continue</HTML>\n__ws__:200 0 198.51.100.9' },
      }),
      { url: 'http://captive.example/hotspot-detect.html', expectBody: body },
      5000,
    );
    expect(portal.outcome).toBe('unexpected');

    const clean = await httpProbe(
      fakeRunner({ curl: ok }),
      { url: 'http://captive.example/hotspot-detect.html', expectBody: body },
      5000,
    );
    expect(clean.outcome).toBe('ok');
  });

  test('a chain that does not verify is unexpected, not merely a failure', async () => {
    const result = await httpProbe(
      fakeRunner({ curl: { stdout: '\n__ws__:200 60 198.51.100.9' } }),
      { url: 'https://example.com' },
      5000,
    );
    expect(result.outcome).toBe('unexpected');
    expect(result.detail).toContain('TLS chain');
  });

  test('no response at all is a failure', async () => {
    const result = await httpProbe(
      fakeRunner({
        curl: { stdout: '\n__ws__:000 0 ', code: 6, stderr: 'could not resolve host' },
      }),
      { url: 'https://example.com' },
      5000,
    );
    expect(result.outcome).toBe('fail');
  });

  test('an interface binding reaches curl', async () => {
    const runner = fakeRunner({ curl: ok });
    await httpProbe(runner, { url: 'https://example.com', boundTo: 'en0' }, 5000);
    expect(runner.calls[0]).toContain('--interface en0');
  });
});

describe('Deadline', () => {
  test('clamps a probe timeout to what is left of the run budget', () => {
    expect(Deadline.in(1000).clamp(5000)).toBeLessThanOrEqual(1000);
    expect(Deadline.in(0).expired()).toBe(true);
  });
});
