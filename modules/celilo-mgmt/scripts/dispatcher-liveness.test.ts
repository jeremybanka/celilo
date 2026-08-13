/**
 * `celilo events status` stdout → dispatcher status.
 *
 * This used to regex the field out of decorated text, because the CLI rendered
 * every line through a formatter and the output was not valid JSON. celilo#698
 * made it a JSON document and gated it, so this parses. These tests pin the
 * contract from the consumer's side: the module is deployed independently of
 * the CLI it shells out to, so if that output ever stops being JSON, the
 * failure should name the cause rather than surface as "no dispatcher".
 */

import { describe, expect, test } from 'bun:test';
import { type DispatcherStatus, parseDispatcherStatus } from './dispatcher-liveness';

/** The real shape, as emitted by `bus.health()`. */
const HEALTH = {
  status: 'no_dispatcher',
  lastHeartbeatAgeMs: null,
  stuckRunningCount: 0,
  oldestPendingAgeMs: null,
  dispatcherCount: 0,
};

describe('parseDispatcherStatus', () => {
  test('reads the status out of a real health document', () => {
    expect(parseDispatcherStatus(JSON.stringify(HEALTH, null, 2))).toBe('no_dispatcher');
  });

  test('accepts every status the bus can report', () => {
    const statuses: DispatcherStatus[] = ['healthy', 'recovering', 'stuck', 'no_dispatcher'];
    for (const status of statuses) {
      expect(parseDispatcherStatus(JSON.stringify({ ...HEALTH, status }))).toBe(status);
    }
  });

  test('tolerates trailing whitespace from the shell', () => {
    expect(parseDispatcherStatus(`${JSON.stringify(HEALTH)}\n`)).toBe('no_dispatcher');
  });

  test('names the cause when the output is decorated rather than JSON', () => {
    // What a celilo predating celilo#698 emitted: every line behind a `│  `
    // prefix and wrapped in ANSI. Parsing must fail LOUDLY here — treating an
    // unreadable probe as "no dispatcher" would report a healthy control plane
    // as down, and the remediation text tells the operator to go restart it.
    const decorated = '\x1b[90m│\x1b[39m  {\n\x1b[90m│\x1b[39m    "status": "healthy",\n';
    expect(() => parseDispatcherStatus(decorated)).toThrow(/did not emit JSON/);
    expect(() => parseDispatcherStatus(decorated)).toThrow(/celilo#698/);
  });

  test('rejects a status it does not recognise', () => {
    expect(() => parseDispatcherStatus(JSON.stringify({ status: 'brand_new_state' }))).toThrow(
      /no recognised status/,
    );
  });

  test('rejects a document with no status at all', () => {
    expect(() => parseDispatcherStatus(JSON.stringify({ dispatcherCount: 1 }))).toThrow(
      /no recognised status/,
    );
    expect(() => parseDispatcherStatus('null')).toThrow(/no recognised status/);
  });
});
