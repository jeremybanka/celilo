#!/usr/bin/env bun
/**
 * Test fixture: a subprocess handler that uses the event-bus CLI to ack
 * the delivery. Exercises the unlinked-handler path end-to-end.
 */

import { spawnSync } from 'node:child_process';

const eventId = process.argv[2];
const dbPath = process.env.EVENT_BUS_DB;
if (!eventId || !dbPath) {
  console.error('echo-handler: EVENT_ID and EVENT_BUS_DB required');
  process.exit(2);
}

const cliPath = new URL('../../bin/event-bus', import.meta.url).pathname;

const get = spawnSync('bun', [cliPath, '--db', dbPath, 'get', eventId], {
  encoding: 'utf-8',
});
if (get.status !== 0) {
  console.error('echo-handler: get failed:', get.stderr);
  process.exit(1);
}
const event = JSON.parse(get.stdout);

// Write the event payload to a sentinel file the test can inspect.
const sentinel = process.env.ECHO_SENTINEL;
if (sentinel) {
  await Bun.write(sentinel, JSON.stringify(event));
}

const subscriberId = process.env.SUBSCRIBER_ID;
if (!subscriberId) {
  console.error('echo-handler: SUBSCRIBER_ID is not set');
  process.exit(1);
}
const ack = spawnSync(
  'bun',
  [cliPath, '--db', dbPath, 'ack', eventId, '--subscriber', subscriberId],
  { encoding: 'utf-8' },
);
if (ack.status !== 0) {
  console.error('echo-handler: ack failed:', ack.stderr);
  process.exit(1);
}
process.exit(0);
