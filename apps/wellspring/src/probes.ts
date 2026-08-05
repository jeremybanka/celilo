/**
 * Concrete probes for each depth, and the parsing of what they report.
 *
 * Every probe is a thin wrapper over a base-macOS binary driven through the
 * injected `CommandRunner`, so every one of them is testable against captured
 * output. The parse functions are exported separately from the probe functions
 * for exactly that reason: the parsing is where the bugs live, and it needs no
 * subprocess to test.
 */

import type { DepthResult } from './depth';
import { type CommandRunner, type Deadline, TOOL } from './exec';

/** dig's response codes, kept distinct because they imply different faults. */
export type Rcode = 'NOERROR' | 'NXDOMAIN' | 'SERVFAIL' | 'REFUSED' | 'NOTIMP' | 'UNKNOWN';

export interface DigResult {
  rcode: Rcode;
  /** Number of records in the ANSWER section. `NOERROR` with 0 is a fault. */
  answerCount: number;
  /** The `tc` flag — the answer did not fit in a UDP datagram. */
  truncated: boolean;
  queryTimeMs?: number;
  /** dig failed to talk to the server at all (timeout, connection refused). */
  noResponse: boolean;
}

/**
 * PURE — parse `dig`'s default output.
 *
 * The two lines that matter:
 *   `;; ->>HEADER<<- opcode: QUERY, status: NOERROR, id: 4242`
 *   `;; flags: qr rd ra; QUERY: 1, ANSWER: 0, AUTHORITY: 0, ADDITIONAL: 1`
 *
 * `status: NOERROR` with `ANSWER: 0` is the founding observation's signature:
 * the server answered, and the answer was nothing.
 */
export function parseDig(stdout: string): DigResult {
  const status = /status:\s*([A-Z]+)/.exec(stdout)?.[1];
  const rcodes: Rcode[] = ['NOERROR', 'NXDOMAIN', 'SERVFAIL', 'REFUSED', 'NOTIMP'];
  const rcode = rcodes.find((r) => r === status) ?? 'UNKNOWN';
  const answerCount = Number(/,\s*ANSWER:\s*(\d+)/.exec(stdout)?.[1] ?? '0');
  const flags = /;;\s*flags:\s*([a-z ]*)/.exec(stdout)?.[1] ?? '';
  const queryTime = /;;\s*Query time:\s*(\d+)\s*msec/.exec(stdout)?.[1];
  return {
    rcode,
    answerCount,
    truncated: flags.split(/\s+/).includes('tc'),
    queryTimeMs: queryTime === undefined ? undefined : Number(queryTime),
    // No HEADER at all means dig never got a reply to parse.
    noResponse: status === undefined,
  };
}

export interface DnsProbeSpec {
  /** The resolver to query, by address. */
  server: string;
  /** A name this resolver is expected to be able to answer for. */
  name: string;
  type?: string;
  /** Force TCP (`+tcp`) or forbid it (`+notcp`). Default: dig's own choice. */
  transport?: 'tcp' | 'udp';
}

/** L7 for a resolver: does it *answer*, not does it *respond*. */
export async function dnsProbe(
  run: CommandRunner,
  spec: DnsProbeSpec,
  timeoutMs: number,
): Promise<DepthResult> {
  const timeoutSec = Math.max(1, Math.ceil(timeoutMs / 1000));
  const argv = [
    TOOL.dig,
    `@${spec.server}`,
    spec.name,
    spec.type ?? 'A',
    `+time=${timeoutSec}`,
    '+tries=1',
  ];
  if (spec.transport === 'tcp') argv.push('+tcp');
  if (spec.transport === 'udp') argv.push('+notcp');

  const result = await run(argv, timeoutMs);
  const dig = parseDig(result.stdout);
  const where = `${spec.name} @${spec.server}`;

  if (dig.noResponse) {
    return {
      depth: 'l7',
      outcome: 'fail',
      detail: result.timedOut
        ? `no DNS reply for ${where} (timed out)`
        : `no DNS reply for ${where}`,
      latencyMs: result.durationMs,
    };
  }
  if (dig.rcode !== 'NOERROR') {
    return {
      depth: 'l7',
      outcome: 'fail',
      detail: `${dig.rcode} for ${where}`,
      latencyMs: dig.queryTimeMs ?? result.durationMs,
    };
  }
  if (dig.answerCount === 0) {
    return {
      depth: 'l7',
      outcome: 'fail',
      detail: `empty NOERROR for ${where} — the server answered, the answer was nothing`,
      latencyMs: dig.queryTimeMs ?? result.durationMs,
    };
  }
  const truncated = dig.truncated ? ', truncated (tc)' : '';
  return {
    depth: 'l7',
    outcome: 'ok',
    detail: `NOERROR, ${dig.answerCount} answer(s) for ${where}${truncated}`,
    latencyMs: dig.queryTimeMs ?? result.durationMs,
  };
}

/** L3 — one ICMP echo. Recorded as an input to a verdict, never as a verdict. */
export async function icmpProbe(
  run: CommandRunner,
  host: string,
  timeoutMs: number,
): Promise<DepthResult> {
  const waitMs = Math.max(100, timeoutMs);
  const result = await run(
    [
      TOOL.ping,
      '-c',
      '1',
      '-n',
      '-W',
      String(waitMs),
      '-t',
      String(Math.ceil(waitMs / 1000)),
      host,
    ],
    timeoutMs,
  );
  if (result.code === 0) {
    const rtt = /time=([\d.]+)\s*ms/.exec(result.stdout)?.[1];
    return {
      depth: 'l3',
      outcome: 'ok',
      detail: rtt ? `echo reply in ${rtt} ms` : 'echo reply',
      latencyMs: rtt ? Number(rtt) : result.durationMs,
    };
  }
  return {
    depth: 'l3',
    outcome: 'fail',
    detail: result.timedOut ? 'no echo reply (timed out)' : 'no echo reply',
    latencyMs: result.durationMs,
  };
}

/**
 * L4 — transport connect via `nc -z`.
 *
 * `nc` bounds its own connect, so the process exits rather than hanging and the
 * refused-vs-filtered distinction survives: a refusal is an answer from a live
 * host, a timeout is not.
 */
export async function tcpProbe(
  run: CommandRunner,
  host: string,
  port: number,
  timeoutMs: number,
  /**
   * Local source address to bind. macOS uses *scoped routing* — binding the
   * source to an interface's own address makes the kernel consult that
   * interface's scoped route table (the `ifscope` entries in `netstat -rn`),
   * which is how a probe can bypass an overlay holding the default route.
   * Verified working against an off-net target while a tunnel was up.
   */
  sourceAddress?: string,
): Promise<DepthResult> {
  const timeoutSec = Math.max(1, Math.ceil(timeoutMs / 1000));
  // `-n` disables name resolution, so it can only be passed for a literal. With
  // it on a hostname the probe cannot succeed however healthy the network is,
  // and reports "no transport answer" — a failure it never established.
  const isLiteral = /^[\d.]+$|:/.test(host);
  const argv = [TOOL.nc, '-z', '-G', String(timeoutSec), '-w', String(timeoutSec)];
  if (isLiteral) argv.splice(2, 0, '-n');
  if (sourceAddress) argv.push('-s', sourceAddress);
  argv.push(host, String(port));
  const result = await run(argv, timeoutMs);
  if (result.code === 0) {
    return {
      depth: 'l4',
      outcome: 'ok',
      detail: `connected to ${host}:${port}${sourceAddress ? ` from ${sourceAddress}` : ''}`,
      latencyMs: result.durationMs,
    };
  }
  // A name the prober cannot resolve is a probe that did not RUN. Reporting it
  // as a transport failure is a failure never established — and callers that
  // gate on it then skip work that would have succeeded. ssh, for one,
  // resolves names its own way (ssh_config Host aliases, ProxyJump), so `nc`
  // failing to resolve says nothing about whether ssh can reach it.
  if (/getaddrinfo|nodename nor servname|Name or service not known/i.test(result.stderr)) {
    return {
      depth: 'l4',
      outcome: 'skipped',
      detail: `could not resolve ${host} — the transport probe did not run`,
      latencyMs: result.durationMs,
    };
  }
  const refused = /refused/i.test(result.stderr);
  return {
    depth: 'l4',
    outcome: 'fail',
    detail: refused
      ? `connection refused on ${host}:${port}`
      : `no transport answer on ${host}:${port}`,
    latencyMs: result.durationMs,
  };
}

export interface HttpResult {
  status: number;
  body: string;
  /** curl's `%{ssl_verify_result}` — 0 means the chain verified. */
  sslVerifyResult: number;
  remoteIp: string;
}

/** Marker separating the response body from curl's `-w` trailer. */
const CURL_TRAILER = '\n__ws__:';

/** PURE — split curl's body from the `-w` trailer this module always requests. */
export function parseCurl(stdout: string): HttpResult | null {
  const at = stdout.lastIndexOf(CURL_TRAILER);
  if (at === -1) return null;
  const [status, verify, remoteIp] = stdout
    .slice(at + CURL_TRAILER.length)
    .trim()
    .split(/\s+/);
  return {
    status: Number(status ?? '0'),
    body: stdout.slice(0, at),
    sslVerifyResult: Number(verify ?? '0'),
    remoteIp: remoteIp ?? '',
  };
}

export interface HttpProbeSpec {
  url: string;
  /** The body must contain this. Asserting on status alone misses a portal. */
  expectBody?: string;
  /** Bind the request to a physical interface, bypassing the overlay's route. */
  boundTo?: string;
}

/**
 * Execution half: fetch a URL and hand back the parsed response. Separate from
 * `httpProbe` because the overlay rung needs the *body* (an egress identity),
 * not a depth verdict.
 */
export async function httpFetch(
  run: CommandRunner,
  spec: HttpProbeSpec,
  timeoutMs: number,
): Promise<{ result: Awaited<ReturnType<CommandRunner>>; http: HttpResult | null }> {
  const timeoutSec = Math.max(1, Math.ceil(timeoutMs / 1000));
  const argv = [
    TOOL.curl,
    '--silent',
    '--show-error',
    '--max-time',
    String(timeoutSec),
    '--output',
    '-',
    '--write-out',
    `${CURL_TRAILER}%{http_code} %{ssl_verify_result} %{remote_ip}`,
  ];
  if (spec.boundTo) argv.push('--interface', spec.boundTo);
  argv.push(spec.url);

  const result = await run(argv, timeoutMs);
  return { result, http: parseCurl(result.stdout) };
}

/**
 * L7 for HTTP(S), including TLS chain verification.
 *
 * A response that arrives but says the wrong thing is `unexpected`, not `fail`:
 * that is a captive portal or an interception, and calling it a failure loses
 * the distinction that makes it diagnosable.
 */
export async function httpProbe(
  run: CommandRunner,
  spec: HttpProbeSpec,
  timeoutMs: number,
): Promise<DepthResult> {
  const { result, http } = await httpFetch(run, spec, timeoutMs);
  if (!http || http.status === 0) {
    return {
      depth: 'l7',
      outcome: 'fail',
      detail: result.timedOut
        ? `no HTTP response from ${spec.url} (timed out)`
        : `no HTTP response from ${spec.url}: ${result.stderr.trim() || 'transport failed'}`,
      latencyMs: result.durationMs,
    };
  }
  if (http.sslVerifyResult !== 0) {
    return {
      depth: 'l7',
      outcome: 'unexpected',
      detail: `TLS chain did not verify for ${spec.url} (curl verify result ${http.sslVerifyResult})`,
      latencyMs: result.durationMs,
    };
  }
  if (spec.expectBody !== undefined && !http.body.includes(spec.expectBody)) {
    return {
      depth: 'l7',
      outcome: 'unexpected',
      detail: `${spec.url} answered ${http.status} but the body is not the expected content — something answered on its behalf`,
      latencyMs: result.durationMs,
    };
  }
  return {
    depth: 'l7',
    outcome: 'ok',
    detail: `HTTP ${http.status} from ${spec.url} (peer ${http.remoteIp})`,
    latencyMs: result.durationMs,
  };
}

/** Per-probe timeouts, clamped by the run's `Deadline`. */
export const PROBE_TIMEOUT_MS = {
  icmp: 1500,
  tcp: 2000,
  dns: 2500,
  http: 5000,
} as const;

export function budgeted(deadline: Deadline, want: number): number {
  return deadline.clamp(want);
}
