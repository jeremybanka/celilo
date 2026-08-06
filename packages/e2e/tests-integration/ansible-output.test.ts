/**
 * Ansible Output Streaming Test
 *
 * Verifies that ansible task-level output streams through to the e2e runner
 * in real time. The test module runs 25 tasks each sleeping 1 second (~25s).
 *
 * The test FAILS if no [ansible:task] or [ansible:play] marker is seen
 * within 3 seconds of the deploy starting — which would mean output is
 * buffered and arriving all at once at the end rather than streaming.
 *
 * Run: cele2e run ansible-output
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const MODULE_PATH = '/celilo/modules/test-ansible-output';
const STREAMING_DEADLINE_MS = 3_000;

describe('ansible output streaming', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('start network', async () => {
    progress('starting network', 'network started');
    net = await network().app({ 'test-target': '10.226.20.10' }).start();
    progress.done();
  }, 120_000);

  test('add machine and import module', async () => {
    progress('adding machine', 'machine added');
    // --zone app: the target sits in the app network (10.226.20.0/24) but the
    // app-zone subnet isn't configured in this minimal test, so zone inference
    // can't place it. The explicit override pins it to 'app', matching the
    // test-ansible-output module's `requires.system.zone: app`.
    await net.celilo('machine add 10.226.20.10 --ssh-user root --zone app');

    progress('importing test module', 'module imported');
    await net.celilo(`module import ${MODULE_PATH} --skip-verify`);

    progress.done();
  }, 60_000);

  test('ansible output streams in real time', async () => {
    progress('deploying test-ansible-output (25 x sleep 1)', 'deploy complete');

    const deployStart = Date.now();
    let firstMarkerMs: number | null = null;
    const seenTasks: string[] = [];

    // Intercept process.stdout.write — streamingExec in container-manager
    // calls process.stdout.write() for each chunk as it arrives from Docker exec.
    // If output is streaming, we should see [ansible:task] markers well before
    // the 25-second deploy finishes.
    const originalWrite = process.stdout.write.bind(process.stdout);
    (process.stdout as NodeJS.WriteStream).write = ((
      chunk: string | Buffer | Uint8Array,
      encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
      cb?: (err?: Error | null) => void,
    ): boolean => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString();
      for (const line of text.split('\n')) {
        const trimmed = line.trim();
        if (trimmed.startsWith('[ansible:task] ') || trimmed.startsWith('[ansible:play] ')) {
          if (firstMarkerMs === null) {
            firstMarkerMs = Date.now() - deployStart;
          }
          seenTasks.push(trimmed);
        }
      }
      // biome-ignore lint/suspicious/noExplicitAny: forwarding overloaded signature
      return (originalWrite as any)(chunk, encodingOrCb as any, cb as any);
    }) as typeof process.stdout.write;

    try {
      await net.celilo('module deploy test-ansible-output', 90_000);
    } finally {
      (process.stdout as NodeJS.WriteStream).write = originalWrite as typeof process.stdout.write;
    }

    progress.done(`saw ${seenTasks.length} ansible markers`);

    // Must have seen at least one marker
    expect(seenTasks.length).toBeGreaterThan(0);

    // First marker must arrive well before deploy finishes (streaming, not buffered)
    if (firstMarkerMs === null) throw new Error('no ansible marker was ever seen');
    expect(firstMarkerMs).toBeLessThan(STREAMING_DEADLINE_MS);

    // Should have seen most of the 25 tasks
    const taskMarkers = seenTasks.filter((l) => l.startsWith('[ansible:task]'));
    expect(taskMarkers.length).toBeGreaterThan(10);
  }, 120_000);
});
