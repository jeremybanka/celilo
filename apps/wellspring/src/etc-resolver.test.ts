/**
 * `/etc/resolver` — the per-domain overrides, and whether they actually work.
 *
 * The motivating worry was not "is this configured right", it was "I will
 * forget these six files exist". So the listing matters, and so does the
 * second half: a file existing is not evidence macOS is using it, and a
 * malformed or displaced override sits there looking authoritative while
 * changing nothing.
 */

import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Finding } from './findings';
import type { Resolver } from './parsers';
import { etcResolverFindings } from './rungs/resolver';
import { type EtcResolver, type SystemState, parseResolverFile, readEtcResolverDir } from './state';

describe('parsing a resolver file', () => {
  test('the nameserver lines, in order', () => {
    expect(parseResolverFile('nameserver 10.0.10.13\nnameserver 10.0.10.14\n')).toEqual([
      '10.0.10.13',
      '10.0.10.14',
    ]);
  });

  test('comments, blanks and other directives are ignored', () => {
    const contents = ['# written by hand', '', 'port 5353', 'nameserver 10.0.10.13', 'timeout 2'];
    expect(parseResolverFile(contents.join('\n'))).toEqual(['10.0.10.13']);
  });

  test('a file that declares no nameserver yields none, not a crash', () => {
    expect(parseResolverFile('search_order 200\n')).toEqual([]);
  });
});

describe('reading the directory', () => {
  test('an absent directory is empty, not an error', () => {
    // The overwhelmingly common case. It must not read as a fault.
    expect(readEtcResolverDir(join(tmpdir(), 'wellspring-no-such-dir-ever'))).toEqual([]);
  });

  test('each file is a domain, sorted, with its nameservers', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ws-resolver-'));
    try {
      writeFileSync(join(dir, 'lunacycle.net'), 'nameserver 10.0.10.13\n');
      writeFileSync(join(dir, 'celilo.computer'), 'nameserver 10.0.10.13\n');
      const entries = readEtcResolverDir(dir);
      expect(entries.map((e) => e.domain)).toEqual(['celilo.computer', 'lunacycle.net']);
      expect(entries[0]?.nameservers).toEqual(['10.0.10.13']);
      expect(entries[0]?.unreadable).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * A whole SystemState, not a cast of a partial one.
 *
 * `{ dns, etcResolver } as SystemState` does not typecheck without going via
 * `unknown`, and a cast through `unknown` would keep compiling if the finding
 * later started reading a field this builder does not set — the test would
 * then be exercising `undefined` and passing.
 */
function stateWith(etcResolver: EtcResolver[], scoped: Partial<Resolver>[] = []): SystemState {
  const resolvers: Resolver[] = scoped.map((r, index) => ({
    index,
    nameservers: [],
    searchDomains: [],
    flags: [],
    ...r,
  }));
  return {
    connections: [],
    dns: { resolvers, scoped: [] },
    routes: [],
    services: [],
    configuredDns: new Map(),
    dhcp: new Map(),
    wg: [],
    wgAccess: 'ok',
    wgNames: new Map(),
    wgQuickTunnels: [],
    wgConfigured: [],
    etcResolver,
    helperStatus: 'absent',
    wgHelperSkipped: false,
    interfaces: new Map(),
  };
}

const keys = (findings: Finding[]): string[] => findings.map((f) => f.key);

describe('reporting the overrides', () => {
  test('no overrides means silence, not a finding', () => {
    // Most Macs have none. A finding on every run would be pure noise.
    expect(etcResolverFindings(stateWith([]))).toEqual([]);
  });

  test('the overrides are listed, so they cannot be forgotten', () => {
    const findings = etcResolverFindings(
      stateWith(
        [{ domain: 'lunacycle.net', nameservers: ['10.0.10.13'], unreadable: false }],
        [{ domain: 'lunacycle.net', nameservers: ['10.0.10.13'] }],
      ),
    );
    const declared = findings.find((f) => f.key.endsWith('/check:declared'));
    expect(declared?.severity).toBe('info');
    expect(declared?.detail).toContain('lunacycle.net');
    expect(declared?.detail).toContain('10.0.10.13');
  });

  test('a working override raises nothing beyond the listing', () => {
    const findings = etcResolverFindings(
      stateWith(
        [{ domain: 'lunacycle.net', nameservers: ['10.0.10.13'], unreadable: false }],
        [{ domain: 'lunacycle.net', nameservers: ['10.0.10.13'] }],
      ),
    );
    expect(findings.filter((f) => f.severity === 'warn')).toEqual([]);
  });
});

describe('an override that is not doing what it looks like it is doing', () => {
  test('a file scutil knows nothing about is inert', () => {
    const findings = etcResolverFindings(
      stateWith([{ domain: 'lunacycle.net', nameservers: ['10.0.10.13'], unreadable: false }]),
    );
    const inert = findings.find((f) => f.key.endsWith('/check:override-inert'));
    expect(inert?.severity).toBe('warn');
    expect(inert?.title).toContain('not in effect');
  });

  test('a domain served by somebody else is displaced, not inert', () => {
    // A different fault with a different fix: the file loaded and LOST, so the
    // thing to change is whatever outranked it, not the file.
    const findings = etcResolverFindings(
      stateWith(
        [{ domain: 'lunacycle.net', nameservers: ['10.0.10.13'], unreadable: false }],
        [{ domain: 'lunacycle.net', nameservers: ['192.168.0.151'] }],
      ),
    );
    expect(keys(findings)).toContain('resolver:lunacycle.net/check:override-displaced');
    expect(keys(findings)).not.toContain('resolver:lunacycle.net/check:override-inert');
  });

  test('a file declaring no nameserver is called out', () => {
    const findings = etcResolverFindings(
      stateWith([{ domain: 'lunacycle.net', nameservers: [], unreadable: false }]),
    );
    expect(keys(findings)).toContain('resolver:lunacycle.net/check:override-empty');
  });

  test('an unreadable file is judged not at all', () => {
    // "We could not look" and "we looked and it is broken" are different
    // claims. Reporting the first as the second accuses a working override.
    const findings = etcResolverFindings(
      stateWith([{ domain: 'lunacycle.net', nameservers: [], unreadable: true }]),
    );
    expect(findings.filter((f) => f.severity === 'warn')).toEqual([]);
  });

  test('the domain is matched by scutil search domains too, not just `domain :`', () => {
    // macOS spells the scoping two ways and an override can land under either.
    const findings = etcResolverFindings(
      stateWith(
        [{ domain: 'lunacycle.net', nameservers: ['10.0.10.13'], unreadable: false }],
        [{ searchDomains: ['lunacycle.net'], nameservers: ['10.0.10.13'] }],
      ),
    );
    expect(findings.filter((f) => f.severity === 'warn')).toEqual([]);
  });
});
