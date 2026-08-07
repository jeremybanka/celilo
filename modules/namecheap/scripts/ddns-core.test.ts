import { describe, expect, test } from 'bun:test';
import type { Fetcher } from '@celilo/capabilities';
import { sendDdnsUpdate } from './ddns-core';

/**
 * A fetch that never answers, and only settles when its AbortSignal fires —
 * the real-world case celilo#622 came from (one slow Namecheap response).
 * Rejects with `signal.reason`, which is what a real `fetch` does.
 */
const hangingFetch: Fetcher = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  });

const base = {
  endpoint: 'https://ddns.example/update',
  host: 'www',
  domain: 'example.net',
  password: 'secret',
};

describe('sendDdnsUpdate', () => {
  test('bounds a hung request and reports it as a normal failure', async () => {
    // Without the AbortSignal this never settles: the hook stays silent
    // until something else kills it, which used to be the executor's 30s
    // idle heuristic rather than the subscription's declared 120s.
    const result = await sendDdnsUpdate({ ...base, fetchImpl: hangingFetch, timeoutMs: 50 });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('unreachable');
    expect(result.error).toMatch(/timed out after 50ms/);
    // Not thrown — a caller looping over many names keeps the other results.
    expect(result.isRecordNotFound).toBe(false);
  });

  test('a transport error is returned, not thrown', async () => {
    const brokenFetch: Fetcher = () => Promise.reject(new Error('ECONNREFUSED'));
    const result = await sendDdnsUpdate({ ...base, fetchImpl: brokenFetch });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('unreachable');
    expect(result.error).toBe('ECONNREFUSED');
  });
});
