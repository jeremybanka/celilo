import { describe, expect, test } from 'bun:test';
import { startRefreshLoop } from '../src/server';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('startRefreshLoop — connections must not accumulate (celilo#921)', () => {
  // The outage: a poll that outran the 60s interval got a second ssh connection
  // stacked on it every minute, each holding an api-serve on celilo-mgr, until
  // sshd hit MaxStartups and locked the control plane out. 656 orphaned clients
  // were counted. The property is "one poll in flight, always".
  test('a poll slower than the interval never starts a second one', async () => {
    let started = 0;
    let finish: () => void = () => {};
    const timer = startRefreshLoop(() => {
      started++;
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    }, 5);

    await sleep(80); // ~16 intervals: unguarded this stacks ~16 connections
    expect(started).toBe(1);

    finish();
    await sleep(40);
    expect(started).toBeGreaterThan(1); // and it resumes once the poll returns

    clearInterval(timer);
  });

  test('a failing poll does not wedge the loop', async () => {
    let started = 0;
    const timer = startRefreshLoop(() => {
      started++;
      return Promise.reject(new Error('server unreachable'));
    }, 5);

    await sleep(40);
    expect(started).toBeGreaterThan(2);

    clearInterval(timer);
  });
});
