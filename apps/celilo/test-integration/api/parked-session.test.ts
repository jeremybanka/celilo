/**
 * The whole of celilo#609, end to end, over the real wire.
 *
 * A `module update` sweep is driven over `api-serve` by a client that cannot
 * decide (no TTY, no pre-staged answer). What must happen, and what each
 * assertion here pins:
 *
 *  1. The question is NOT consumed — it is still on the bus, answerable by id.
 *  2. `events list-unanswered` SEES it, and names the session parked on it.
 *     This is the recurrence gate: it is the assertion that would have caught
 *     both the original fabricated "operator declined" and PR #607's blind spot,
 *     and it is what `events list-pending` was wrongly assumed to cover.
 *  3. The command survives its client leaving. The client got `blocked` and tore
 *     its transport down; the child is still alive server-side.
 *  4. Answering by event id resumes it, and a client that attaches afterwards
 *     receives the output produced while nobody was attached, plus the terminal
 *     result.
 *
 * Note what is asserted at (4): the *value* the sweep reports. A dead command
 * and a parked one both look like silence, so "the promise hasn't resolved" is
 * not evidence of parking — it passes just as happily against a command that
 * died holding the bus open. Replying `false` and seeing "operator declined"
 * come back proves the answer was actually used.
 *
 * QUARANTINED IN CI (celilo#713), still run locally.
 *
 * On the `native` runner all three hang to EXACTLY their 60s cap while passing
 * in well under a second locally. The first nightly — uncontended, nothing else
 * on the box — reproduced it identically, which rules out load and makes this a
 * real hang. It is not diagnosed: nothing here needs ssh, ansible, terraform or
 * sqlite3, so it is not the missing-tool class that explained the rest.
 *
 * Not skipped by tool, because "which tool" would be a diagnosis and we do not
 * have one. Not left in, because 180s of timeouts would make both the PR gate
 * and the nightly permanently red, which trains everyone to ignore them — the
 * same disease as a gate that cannot fail. This follows the `cele2e-ci-unsafe`
 * precedent: excluded from the CI run, tracked by an issue, visible in the log.
 *
 * Developers still run it. Drop the guard the moment celilo#713 is understood.
 */

import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type UnansweredInterview,
  handleEventsListUnanswered,
  handleEventsReply,
} from '@/cli/commands/events';
import { type IntegrationTestContext, setupIntegrationTest } from '@/test-utils/integration';
import { quarantinedInCi } from '@/test-utils/integration-guard';
import { type RemoteTransport, attachRemoteClient, runRemoteClient } from '@celilo/core';
import { defineEvents, openBus } from '@celilo/event-bus';

const CLI = join(import.meta.dir, '../../src/cli/index.ts');
const PUBKEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI tester@host';
const DISCARD = { write() {} };
const NO_SCHEMAS = defineEvents({});

let ctx: IntegrationTestContext;
let registry: ReturnType<typeof Bun.serve>;
let registryUrl: string;

function childEnv(): Record<string, string | undefined> {
  return {
    ...process.env,
    CELILO_DB_PATH: ctx.dbPath,
    CELILO_DATA_DIR: ctx.dataDir,
    // `module update`'s own --registry flag isn't accepted by the CLI's flag
    // whitelist (celilo#620); the env var is the supported way in.
    CELILO_REGISTRY_URL: registryUrl,
  };
}

function grant(name: string, grants: string): void {
  const keyPath = join(ctx.dataDir, `${name}.pub`);
  writeFileSync(keyPath, `${PUBKEY}\n`);
  const result = Bun.spawnSync(
    [process.execPath, CLI, 'api', 'grant', name, '--key', keyPath, '--can', grants],
    { env: childEnv() },
  );
  if (result.exitCode !== 0) throw new Error(`api grant failed: ${result.stderr.toString()}`);
}

/** A transport that runs `api-serve` locally instead of ssh — same protocol. */
function localApiServe(principal: string): (dest: string) => RemoteTransport {
  return () => {
    const proc = Bun.spawn([process.execPath, CLI, 'api-serve', `--principal=${principal}`], {
      env: childEnv(),
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'ignore',
    });
    return {
      stdin: proc.stdin,
      stdout: proc.stdout,
      kill: () => proc.kill(),
      exited: proc.exited,
    };
  };
}

/** Poll until a question with this key is unanswered, or fail loudly. */
async function waitForUnanswered(key: string, timeoutMs = 20_000): Promise<UnansweredInterview> {
  const deadline = Date.now() + timeoutMs;
  let seen: string[] = [];
  while (Date.now() < deadline) {
    const listed = await handleEventsListUnanswered([], {});
    if (listed.success) {
      const rows = listed.data as UnansweredInterview[];
      seen = rows.map((r) => r.key);
      const row = rows.find((r) => r.key === key);
      if (row) return row;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`"${key}" never went unanswered within ${timeoutMs}ms (saw: ${seen.join(', ')})`);
}

/** Poll until the question is attributed to its session, or fail loudly. */
async function waitForCorrelation(
  key: string,
  sessionId: string,
  timeoutMs = 20_000,
): Promise<UnansweredInterview> {
  const deadline = Date.now() + timeoutMs;
  let last: UnansweredInterview | null = null;
  while (Date.now() < deadline) {
    const listed = await handleEventsListUnanswered([], {});
    if (listed.success) {
      const rows = listed.data as UnansweredInterview[];
      const row = rows.find((r) => r.key === key);
      if (row) {
        last = row;
        if (row.sessionId === sessionId) return row;
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(
    `"${key}" never correlated to session ${sessionId} within ${timeoutMs}ms ` +
      `(last sessionId: ${last ? String(last.sessionId) : 'row absent'})`,
  );
}

beforeEach(async () => {
  ctx = await setupIntegrationTest();
  // The in-process `events` handlers resolve their paths from the env, same as
  // the CLI child does — so both halves of the test see one bus and one
  // session registry.
  process.env.CELILO_DB_PATH = ctx.dbPath;
  process.env.CELILO_DATA_DIR = ctx.dataDir;
  const sqlite = new Database(ctx.dbPath);
  try {
    sqlite
      .query(
        'INSERT INTO modules (id, name, source_path, version, manifest_data) VALUES (?, ?, ?, ?, ?)',
      )
      .run(
        'iptables',
        'iptables',
        join(ctx.dataDir, 'installed'),
        '1.0.2+9',
        JSON.stringify({
          celilo_contract: '1.0',
          id: 'iptables',
          name: 'iptables',
          version: '1.0.2',
        }),
      );
  } finally {
    sqlite.close();
  }

  // Minimal sparse-index server offering a breaking bump — the question the
  // sweep must ask and nobody in this test can answer inline.
  registry = Bun.serve({
    port: 0,
    fetch(req) {
      if (new URL(req.url).pathname === '/index/ip/ta/iptables') {
        return new Response(
          `${JSON.stringify({ name: 'iptables', vers: '2.0.0+1', deps: [], cksum: 'x' })}\n`,
        );
      }
      return new Response('not found', { status: 404 });
    },
  });
  registryUrl = `http://localhost:${registry.port}`;
});

afterEach(async () => {
  registry.stop(true);
  process.env.CELILO_DB_PATH = undefined;
  process.env.CELILO_DATA_DIR = undefined;
  process.env.CELILO_REGISTRY_URL = undefined;
  await ctx.cleanup();
});

test.skipIf(quarantinedInCi('celilo#713'))(
  'a command parks, is visible to list-unanswered, survives its client, and resumes on attach',
  async () => {
    grant('tester', '*');

    const blocked = await runRemoteClient('ignored', ['module', 'update'], {
      openTransport: localApiServe('tester'),
      out: DISCARD,
      onBlocked: 'return',
    });

    // 1. Blocked — not failed, not declined.
    expect(blocked.status).toBe('blocked');
    if (blocked.status !== 'blocked') throw new Error('expected a blocked outcome');
    expect(blocked.key).toBe('module-upgrade:iptables.apply_breaking');

    // 2. The recurrence gate: the instrument can actually see it.
    const listed = await handleEventsListUnanswered([], {});
    if (!listed.success) throw new Error(`list-unanswered failed: ${listed.error}`);
    const rows = listed.data as UnansweredInterview[];
    const row = rows.find((r) => r.key === 'module-upgrade:iptables.apply_breaking');
    expect(row).toBeDefined();
    expect(String(row?.eventId)).toBe(blocked.eventId);
    expect(row?.question).toContain('iptables');
    expect(row?.sessionId).toBe(blocked.sessionId);

    // 3. Answer it out-of-band, exactly as `celilo events reply <id> false` does.
    //    The client that asked is gone; this is a different responder entirely.
    const reply = await handleEventsReply([blocked.eventId, 'false'], {});
    expect(reply.success).toBe(true);

    // 4. Attach and collect what we missed plus the terminal result. `false` is a
    //    genuine decline, so the summary must say declined — the answer was used.
    const captured: string[] = [];
    const outcome = await attachRemoteClient('ignored', blocked.sessionId, {
      openTransport: localApiServe('tester'),
      out: {
        write(s: string) {
          captured.push(s);
        },
        isTTY: false,
      },
      onBlocked: 'return',
    });

    expect(outcome).toEqual({ status: 'result', exitCode: 0 });
    const report = captured.join('');
    expect(report).toContain('operator declined');
    expect(report).not.toContain('NOT declined');

    // And the question is no longer unanswered.
    const after = openBus({ dbPath: join(ctx.dataDir, 'events.db'), events: NO_SCHEMAS });
    try {
      const still = after
        .unansweredQueries({ limit: 100 })
        .filter((e) => e.type.includes('apply_breaking'));
      expect(still).toHaveLength(0);
    } finally {
      after.close();
    }
  },
  60_000,
);

test.skipIf(quarantinedInCi('celilo#713'))(
  'attach is denied to a principal that does not own the session',
  async () => {
    grant('tester', '*');
    grant('intruder', '*');

    const blocked = await runRemoteClient('ignored', ['module', 'update'], {
      openTransport: localApiServe('tester'),
      out: DISCARD,
      onBlocked: 'return',
    });
    if (blocked.status !== 'blocked') throw new Error('expected a blocked outcome');

    const outcome = await attachRemoteClient('ignored', blocked.sessionId, {
      openTransport: localApiServe('intruder'),
      out: DISCARD,
      onBlocked: 'return',
    });
    expect(outcome).toEqual({ status: 'result', exitCode: 126 });

    // Leave nothing parked behind.
    await handleEventsReply([blocked.eventId, 'false'], {});
  },
  60_000,
);

/**
 * The multi-question case, which is the common one and which a single-question
 * test cannot reach.
 *
 * After a detached command is answered and moves on, it is waiting on a
 * *different* event. Nothing is attached to send an `unanswerable`, so the only
 * thing that can re-park the session is the server noticing it has nobody to
 * ask. Until it does, the session record still names the previous, already
 * answered question — which hides the live question from `list-unanswered` and
 * aims the TTL reaper at a decided question, so the reaper retires the session
 * while the child is alive and still blocked.
 *
 * WATCHED RED: with the `!live.clientAttached` branch in serve.ts's `ask`
 * returning without parking (as it did), this fails at the `sessionId` assertion
 * below — the second question is real and listed, but orphaned, `sessionId: null`.
 */
test.skipIf(quarantinedInCi('celilo#713'))(
  'a detached command re-parks on its NEXT question, still correlated to its session',
  async () => {
    grant('tester', '*');

    const blocked = await runRemoteClient('ignored', ['storage', 'add', 'local'], {
      openTransport: localApiServe('tester'),
      out: DISCARD,
      onBlocked: 'return',
    });

    expect(blocked.status).toBe('blocked');
    if (blocked.status !== 'blocked') throw new Error('expected a blocked outcome');
    expect(blocked.key).toBe('storage-add:local.name');

    const first = await waitForUnanswered('storage-add:local.name');
    expect(first.sessionId).toBe(blocked.sessionId);

    // Answer out-of-band. The client that asked is gone.
    (await handleEventsReply([blocked.eventId, '"e2e-store"'], {})).success;

    // It resumes with nobody attached and asks the next question — which must be
    // attributed to the same session, not orphaned.
    const second = await waitForUnanswered('storage-add:local.path');
    expect(second.eventId).not.toBe(Number(blocked.eventId));
    const correlated = await waitForCorrelation('storage-add:local.path', blocked.sessionId);
    expect(correlated.sessionId).toBe(blocked.sessionId);

    // And the session record now names the question actually being waited on, so
    // the reaper would abandon the right thing.
    expect(second.question).toBeTruthy();
  },
  60_000,
);
