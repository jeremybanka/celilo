/**
 * E2E test: the acknowledgement RETURN LEG, end to end over a real transport.
 *
 * celilo pages someone; they reply on their phone; the alert is acknowledged
 * and everyone else who was woken is told who has it. Everything before the
 * reply has had e2e coverage for a while. Everything after it has had none —
 * and three bugs reached production through that gap in a single week
 * (#460 note-to-self replies dropped, #517 `ack <TOKEN>` rejected, #528 an
 * acknowledgement reported that never happened).
 *
 * ── WHY THIS COULD NOT BE WRITTEN BEFORE ───────────────────────────────────
 *
 * celilo can only receive through a transport it can address, and the signal
 * module's daemon address came from `systems[]`, which only a real deploy
 * writes. `signal-sim` is a bare bun container with no sshd and no systemd, so
 * it can never be a deploy target — which is why `_control/inbound` had no
 * test driving it. Not an oversight: there was no path.
 *
 * `rpc_endpoint` (eafb0dd2) is the path. It points celilo at a signal-cli
 * daemon it did not provision — a capability an operator wants in its own
 * right, and one that happens to make this seam reachable. So this test
 * IMPORTS the signal module and configures it; it never deploys it.
 *
 * ── WHAT THIS PROVES THAT THE UNIT TESTS CANNOT ────────────────────────────
 *
 *   1. A reply typed on a phone travels the whole way: signal-cli's `receive`
 *      → envelope extraction → token resolution → the alerts table → the
 *      broadcast that tells the other paged human to go back to bed.
 *   2. It works in the receive-mode celilo actually DEPLOYS the daemon in.
 *      The simulator refuses `receive` unless started `--receive-mode=manual`,
 *      exactly as the real daemon does, so a green run is proof the read path
 *      is not being exercised against a permissive fake. (That the deployed
 *      unit passes that flag is asserted in `scripts/systemd-unit.test.ts`.)
 *   3. A note-to-self — the operator replying to their own number, which IS
 *      the default single-operator setup — arrives as `syncMessage.sentMessage`
 *      and never as `dataMessage`. That shape is the whole of #460.
 *   4. Every refusal is a DISTINCT, reported answer. "Nothing happened" is the
 *      failure mode that made these bugs take a week to find, so each rejection
 *      asserts the reason celilo printed, not merely that no ack occurred.
 *
 * Cannot prove: that a message reaches a phone. That needs a LINKED account,
 * and CDSI/SVR2 attestation makes a local Signal substitute impossible (design
 * D16). Everything short of the phone is real.
 *
 * ── CASES DELIBERATELY NOT COVERED HERE, AND WHY ───────────────────────────
 *
 *   - An EXPIRED token. Alert tokens live 24h (`notify-deps.ts`), and no
 *     celilo command can age one. Covered in `tokens.test.ts` / `inbound.test.ts`.
 *   - A token whose ALERT ROW NO LONGER EXISTS (#528). Reaching it needs an
 *     alert row deleted out from under a live token, and no celilo command
 *     deletes one: `deleteMonitor` would cascade, but it has no caller outside
 *     its own unit test. Covered at the seam in `inbound-poller.test.ts`.
 *
 * Both are named here rather than faked with a direct write to the database.
 *
 * (Answering a deploy question used to be listed here too: an earlier cut
 * minted interview deliveries to force a token collision and all six answers
 * came back `unrecognised`, because `parseInbound` rejected `<TOKEN> <value>`
 * as a sentence before the poller could see it was a question. That was #533,
 * now fixed — and stage 9 is its recurrence gate.)
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress } from '@celilo/e2e';
import type { ExecResult, NetworkHandle } from '@celilo/e2e/types';

/** The operator's own number — the account the transport is linked to. */
const ACCOUNT = '+15551234567';
/** Primary on-call, replying from a phone that is NOT the linked account. */
const PETER = '+15550001';
/** A second known human — proves a stolen token is useless from another number. */
const WIFE = '+15550002';
/** Nobody celilo knows. A reply from here must be ignored in silence. */
const STRANGER = '+15559999';

/**
 * The simulator, addressed by NAME rather than by its compose IP: the internal
 * resolver serves `signal-sim.lab`, so celilo reaching the daemon exercises the
 * same name resolution a real endpoint would.
 */
const SIGNAL_SIM = 'signal-sim.lab';
const RPC_ENDPOINT = `http://${SIGNAL_SIM}:8080/api/v1/rpc`;
const CONTROL = `http://${SIGNAL_SIM}:8080/_control`;

/**
 * Three machines, two of which we break.
 *
 * Three and not two: `auditMachinesReachable` collapses "every machine is
 * down" into ONE finding about the celilo host, so a healthy third box is what
 * keeps the two failures reporting as two separate alerts — and two
 * simultaneously-outstanding alerts is what the ambiguity cases need.
 */
const MACHINES = { 'box-a': '10.226.1.20', 'box-b': '10.226.1.21', 'box-c': '10.226.1.22' };
const BROKEN = ['box-b', 'box-c'];

/** An alert page: the body ends with a bare `reply <TOKEN>` and nothing else. */
const ALERT_PAGE = /\breply ([0-9A-Z]{6})$/;

/**
 * Characters that are also an ack VERB, so cannot be used as an abbreviated
 * token: `k` is a synonym for `ack`, and the parser strips verbs before it
 * looks for a token. A one-character abbreviation beginning `K` is therefore a
 * bare ack, which happens to reach the same answer for the wrong reason — so
 * this test steps around it rather than quietly proving nothing.
 */
const ACK_VERB = /^(ack|ok|k)$/i;

interface SentMessage {
  recipient: string;
  message: string;
  timestamp: number;
}

interface Page {
  recipient: string;
  /** The alert key this page is about. */
  subject: string;
  token: string;
}

interface AlertJson {
  key: string;
  state: string;
  ackedBy: string | null;
}

describe('acknowledging an alert from a phone', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;
  /** The two alert keys the broken machines produce. Set in stage 3. */
  let alertKeys: string[] = [];

  /** Tokens this test has spent. A consumed token must never act twice. */
  const consumed = new Set<string>();

  function stage<T>(label: string, body: () => Promise<T>): Promise<T> {
    if (stageError) {
      return Promise.reject(new Error(`Skipped ${label} — prior stage failed (${stageError})`));
    }
    return body().catch((error) => {
      stageError = label;
      throw error;
    });
  }

  // ── driving the simulator ────────────────────────────────────────────────
  //
  // Every control call goes through the management container, which is where
  // celilo itself runs. base64 rather than quoting: `dockerExec` wraps the
  // command in an outer HOST shell, so `$`, backticks and quotes in a payload
  // are mangled before the container ever sees them.

  async function queueInbound(from: string, body: string): Promise<void> {
    const payload = Buffer.from(JSON.stringify({ from, body })).toString('base64');
    const result = await net.exec(
      'management',
      `echo ${payload} | base64 -d | curl -sS -X POST -H content-type:application/json ` +
        `--data-binary @- ${CONTROL}/inbound`,
    );
    if (result.exitCode !== 0) {
      throw new Error(`could not queue an inbound reply: ${result.stderr || result.stdout}`);
    }
  }

  async function sentMessages(): Promise<SentMessage[]> {
    const result = await net.exec('management', `curl -sS ${CONTROL}/sent`);
    const parsed = JSON.parse(result.stdout.trim() || '{"sent":[]}') as { sent: SentMessage[] };
    return parsed.sent;
  }

  /** Every alert page the simulator has carried, with the token it offered. */
  async function allPages(): Promise<Page[]> {
    const pages: Page[] = [];
    for (const message of await sentMessages()) {
      const alert = ALERT_PAGE.exec(message.message);
      if (!alert) continue;
      const firstLine = message.message.split('\n')[0];
      // Strip the leading marker emoji; what follows is the alert key.
      pages.push({
        recipient: message.recipient,
        subject: firstLine.slice(firstLine.indexOf(' ') + 1),
        token: alert[1],
      });
    }
    return pages;
  }

  /**
   * Pages whose token has not been spent.
   *
   * Recomputed from the simulator rather than tracked in a local list, so a
   * token minted by something this test did not expect — an escalation step
   * firing again, a page re-sent — cannot silently make an "unambiguous
   * prefix" ambiguous and turn a real assertion into a confusing failure.
   */
  async function liveTokens(): Promise<Page[]> {
    return (await allPages()).filter((p) => !consumed.has(p.token));
  }

  async function liveFor(recipient: string): Promise<Page[]> {
    return (await liveTokens()).filter((p) => p.recipient === recipient);
  }

  async function takeToken(recipient: string): Promise<Page> {
    const live = await liveFor(recipient);
    if (live.length === 0) throw new Error(`no live alert token outstanding for ${recipient}`);
    return live[0];
  }

  /** Queue a reply and run one inbound poll. Returns what celilo said about it. */
  async function replyWith(from: string, body: string): Promise<ExecResult> {
    await queueInbound(from, body);
    return net.celilo('alerts poll', 120_000);
  }

  /** A reply that must acknowledge: asserts the count, and marks the token spent. */
  async function ack(from: string, body: string, token: string): Promise<ExecResult> {
    const poll = await replyWith(from, body);
    expect(poll.stdout).toContain('1 message(s)');
    expect(poll.stdout).toContain('1 acked');
    expect(poll.stdout).not.toContain('NOT HEARD');
    // A read that was REFUSED reports here rather than as silence. Its absence
    // is what proves the daemon is being driven in the mode celilo deploys it
    // in — `receive` is rejected outright in signal-cli's default on-start.
    expect(poll.stdout).not.toContain('COULD NOT BE READ');
    consumed.add(token);
    return poll;
  }

  /** A reply that must NOT acknowledge, for the stated reason. */
  async function refused(from: string, body: string, reason: string): Promise<ExecResult> {
    const poll = await replyWith(from, body);
    expect(poll.stdout).toContain('0 acked');
    expect(poll.stdout).toContain(`not heard from ${from}: ${reason}`);
    expect(poll.stdout).not.toContain('COULD NOT BE READ');
    return poll;
  }

  async function listAlerts(): Promise<AlertJson[]> {
    const result = await net.celilo('alerts list --json');
    return JSON.parse(result.stdout.trim() || '[]') as AlertJson[];
  }

  async function alertFor(key: string): Promise<AlertJson> {
    const found = (await listAlerts()).find((a) => a.key === key);
    if (!found) throw new Error(`no live alert with key ${key}`);
    return found;
  }

  afterAll(async () => {
    await net?.stop();
  });

  // ── Stage 1: a transport celilo never deployed ────────────────────────────
  test('stage 1: celilo drives a signal-cli daemon it did not deploy', async () => {
    await stage('stage 1', async () => {
      net = await network().internal(MACHINES).withSignalSim().start();

      progress('importing and pointing signal at an existing daemon', 'signal configured');
      await net.celilo('module import signal');
      // The whole reason this suite can exist. There is no `module deploy
      // signal` anywhere below — the transport is an address, not an install.
      await net.celilo(`module config set signal rpc_endpoint ${RPC_ENDPOINT}`);
      await net.celilo(`module secret set signal account_number ${ACCOUNT}`);

      progress('health-checking the un-deployed transport', 'transport healthy');
      // `signal` is never deployed here (the transport is an address, not an
      // install), so nothing has created its monitor row — `monitor add` still
      // does that. The CADENCE is per-module policy and irrelevant to an
      // on-demand `monitor run`, so it is not set at all.
      await net.celilo('monitor add signal');
      const health = await net.celilo('monitor run signal', 120_000);
      // Reaching a daemon on a box celilo has never touched, and finding the
      // account linked. Without `rpc_endpoint` the hook throws before it makes
      // a single call, because `systems[]` is empty.
      expect(health.stdout).toContain('0 failing');
      expect(await listAlerts()).toEqual([]);

      progress.done('signal reachable at an operator-supplied endpoint, undeployed');
    });
  }, 300_000);

  // ── Stage 2: who celilo can reach ─────────────────────────────────────────
  test('stage 2: three humans, one of them the linked account itself', async () => {
    await stage('stage 2', async () => {
      progress('adding the machine pool', 'machines added');
      for (const ip of Object.values(MACHINES)) {
        await net.celilo(`machine add ${ip} --ssh-user root`);
      }

      progress('adding people and routes', 'routes added');
      await net.celilo('person add peter --timezone UTC');
      await net.celilo(`route add peter signal --address ${PETER} --can-ack`);
      // The operator replying to their OWN number. Not an exotic setup — it is
      // what a solo operator gets by default, because the transport enrols as
      // a secondary device of their own account, so both the page and the
      // reply are notes-to-self (#460).
      await net.celilo('person add self --timezone UTC');
      await net.celilo(`route add self signal --address ${ACCOUNT} --can-ack`);
      // Known to celilo, never paged. Exists so that replaying someone else's
      // token from her phone is `wrong_sender` and not `unknown_sender` — two
      // different refusals that must not be conflated.
      await net.celilo('person add wife --timezone UTC');
      await net.celilo(`route add wife signal --address ${WIFE} --can-ack`);

      const routes = await net.celilo('route list');
      for (const address of [PETER, ACCOUNT, WIFE]) {
        expect(routes.stdout).toContain(address);
      }

      progress('building the escalation chain', 'policy assigned');
      // Four steps, all due immediately: three to peter and one to the
      // operator's own number. Every sweep takes ONE more step per alert, so
      // this is how a controlled number of real pages — each carrying its own
      // per-delivery token — is minted before anything is acknowledged.
      await net.celilo('escalation-policy add oncall');
      for (const who of ['peter', 'self', 'peter', 'peter']) {
        await net.celilo(`escalation-policy step oncall ${who} signal --after 0m`);
      }
      await net.celilo('monitor add machines_reachable --interval 15m');
      await net.celilo('escalation-policy assign oncall machines_reachable');

      const monitors = await net.celilo('monitor list');
      expect(monitors.stdout).toContain('machines_reachable');
      expect(monitors.stdout).toContain('oncall');

      progress.done('peter, self (the linked account) and wife are reachable');
    });
  }, 300_000);

  // ── Stage 3: real alerts, real pages, real tokens ─────────────────────────
  test('stage 3: breaking two machines pages a human with a reply token', async () => {
    await stage('stage 3', async () => {
      progress('stopping sshd on two machines', 'machines unreachable');
      // Fault injection, not a cheat: this is what a powered-off Pi looks like
      // from celilo's side, and the check discovers it the way it would in
      // production. box-a stays up so the two failures stay two findings.
      for (const box of BROKEN) {
        await net.exec(box, 'systemctl stop ssh || systemctl stop sshd');
      }

      progress('running the reachability check', 'alerts fired');
      await net.celilo('monitor run machines_reachable', 120_000);
      alertKeys = (await listAlerts()).map((a) => a.key).sort();
      expect(alertKeys.length).toBe(2);
      for (const key of alertKeys) expect(key).toContain('builtin:machines_reachable/machine:');

      progress('sweeping until the pages go out', 'pages delivered');
      // A newly-fired alert is held for a grace window before it may page, so
      // poll the real condition rather than sleeping through it. Each further
      // sweep takes one more escalation step per alert.
      let lastSweep = '';
      await net.waitFor(
        async () => {
          lastSweep = (await net.celilo('alerts sweep', 120_000)).stdout;
          return (await liveTokens()).length >= 8;
        },
        240_000,
        'four escalation steps paged for both alerts',
        async () => `last sweep:\n${lastSweep}\npages so far: ${(await allPages()).length}`,
      );

      // Stage 4 needs two outstanding tokens that SHARE a leading character,
      // so that an abbreviated reply is genuinely ambiguous. Tokens are random
      // and six characters from a 32-character alphabet, so a collision among
      // the first eight is likely but not certain — and "likely" is how a
      // suite becomes flaky. Page more by lengthening the chain: an alert that
      // has run out of steps resumes the moment another is added, so each
      // extra step is two more real pages carrying two more real tokens.
      for (let extra = 0; extra < 12 && !sharedPrefix(await liveTokens()); extra++) {
        progress('lengthening the chain to force a token prefix collision', 'paged again');
        await net.celilo('escalation-policy step oncall peter signal --after 0m');
        await net.celilo('alerts sweep', 120_000);
      }
      // 33 live tokens would guarantee it by pigeonhole; 12 extra steps allows
      // up to 32, at which point a run without a collision is a ~1-in-10^13
      // event rather than a coin flip.
      expect(sharedPrefix(await liveTokens())).not.toBeNull();

      const pages = await liveTokens();
      // Two pages went to the operator's own number — one per alert, from the
      // single `self` step. The rest went to peter's phone.
      expect(pages.filter((p) => p.recipient === ACCOUNT).length).toBe(2);
      expect(pages.filter((p) => p.recipient === PETER).length).toBeGreaterThanOrEqual(6);
      // Every page names the alert it is about and carries its OWN token: the
      // token identifies who was paged, not just what about.
      expect(new Set(pages.map((p) => p.token)).size).toBe(pages.length);
      for (const page of pages) expect(alertKeys).toContain(page.subject);

      progress.done(`${pages.length} pages delivered, each with a distinct token`);
    });
  }, 300_000);

  // ── Stage 4: everything that must NOT acknowledge ─────────────────────────
  //
  // Before any real ack, while both alerts are still plainly FIRING — so
  // "nothing was acknowledged" is a statement about the alert row and not just
  // about a counter.
  test('stage 4: every refusal is a distinct, reported answer', async () => {
    await stage('stage 4', async () => {
      const mine = await takeToken(PETER);

      // The worst outcome in this file. `resolve` is not a verb celilo
      // implements; silently reading it as an ack would tell an operator they
      // had cleared an alert they meant to ESCALATE.
      progress('replying "<TOKEN> resolve"', 'not acknowledged');
      await refused(PETER, `${mine.token} resolve`, 'unrecognised');
      const afterResolve = await alertFor(mine.subject);
      expect(afterResolve.state).toBe('firing');
      expect(afterResolve.ackedBy).toBeNull();
      // The token survives to be used properly later — refusing a message is
      // not the same as burning the token in it.
      expect((await liveFor(PETER)).some((p) => p.token === mine.token)).toBe(true);

      progress('replying with a token that was never issued', 'not acknowledged');
      await refused(PETER, 'ZZZZZZ', 'unknown_token');

      // Factor two of the authentication. A token read over someone's shoulder
      // — or forwarded — is useless from another number.
      progress("replaying peter's token from another phone", 'not acknowledged');
      await refused(WIFE, mine.token, 'wrong_sender');
      expect((await alertFor(mine.subject)).state).toBe('firing');

      progress('replying from a number celilo does not know', 'ignored in silence');
      const before = (await sentMessages()).length;
      const stranger = await replyWith(STRANGER, mine.token);
      expect(stranger.stdout).toContain('0 acked');
      expect(stranger.stdout).toContain(`not heard from ${STRANGER}: unknown_sender`);
      // Nothing goes back. A reply would confirm the number is live and that
      // this is a celilo instance — free reconnaissance for anyone probing.
      expect((await sentMessages()).length).toBe(before);

      // An abbreviation short enough to match two outstanding pages. Stage 3
      // guaranteed one exists.
      const ambiguous = sharedPrefix(await liveTokens());
      if (!ambiguous) throw new Error('stage 3 was supposed to leave a colliding prefix');
      const matching = (await liveTokens()).filter((p) => p.token.startsWith(ambiguous));
      expect(matching.length).toBeGreaterThan(1);

      progress(`replying with the ambiguous prefix "${ambiguous}"`, 'refused as ambiguous');
      await refused(PETER, ambiguous, 'ambiguous');
      // The load-bearing half: taking the first match would have acknowledged
      // an alert the operator never named. Nothing was consumed at all.
      const stillLive = new Set((await liveTokens()).map((p) => p.token));
      for (const page of matching) expect(stillLive.has(page.token)).toBe(true);

      // Every alert is exactly as it was. Five messages, five refusals, no
      // state anywhere.
      for (const key of alertKeys) expect((await alertFor(key)).state).toBe('firing');

      progress.done('five refusals, five distinct reasons, nothing acknowledged');
    });
  }, 300_000);

  // ── Stage 5: the round trip that should always have existed ───────────────
  test('stage 5: a bare token acknowledges, and the others are told who has it', async () => {
    await stage('stage 5', async () => {
      const page = await takeToken(PETER);

      progress('replying with the bare token', 'acknowledged');
      const poll = await ack(PETER, page.token, page.token);

      const alert = await alertFor(page.subject);
      expect(alert.state).toBe('acked');
      expect(alert.ackedBy).not.toBeNull();

      // The other human woken by this alert is told, BY NAME. "Acknowledged"
      // would not answer the question a woken secondary actually has, which is
      // whether they still need to get up.
      expect(poll.stdout).toContain('1 told someone has it');
      const broadcast = (await sentMessages()).filter((m) => m.message.includes('peter has'));
      expect(broadcast.length).toBe(1);
      expect(broadcast[0].recipient).toBe(ACCOUNT);
      expect(broadcast[0].message).toContain(page.subject);

      progress.done(`acked ${page.subject}; the other paged route was told`);
    });
  }, 300_000);

  // ── Stage 6: the grammar people actually type ─────────────────────────────
  test('stage 6: the ack verb may come before the token, after it, or in any case', async () => {
    await stage('stage 6', async () => {
      // THE bug seen on the live fleet (#517): the operator read "reply
      // BPRJEH", typed the natural "ack BPRJEH", and was refused — the parser
      // took the verb as the token. Verb-first is what a human writes first.
      const verbFirst = await takeToken(PETER);
      progress('replying "ack <TOKEN>" — verb first', 'accepted');
      await ack(PETER, `ack ${verbFirst.token}`, verbFirst.token);
      expect((await alertFor(verbFirst.subject)).state).toBe('acked');

      const verbLast = await takeToken(PETER);
      progress('replying "<TOKEN> ack" — verb last', 'accepted');
      await ack(PETER, `${verbLast.token} ack`, verbLast.token);

      const lower = await takeToken(PETER);
      progress('replying in lower case', 'accepted');
      await ack(PETER, lower.token.toLowerCase(), lower.token);

      progress.done('verb-first, verb-last and lower case all acknowledge');
    });
  }, 300_000);

  // ── Stage 7: a bare ack, and how short a token may be ─────────────────────
  test('stage 7: a bare ack resolves against what is actually outstanding', async () => {
    await stage('stage 7', async () => {
      // Drain down to two. Stage 3 lengthened the chain by however many steps
      // it took to force a prefix collision, so how many of peter's pages are
      // still outstanding is not fixed — and the assertions below are about
      // what "ack" means when exactly two remain.
      let outstanding = await liveFor(PETER);
      while (outstanding.length > 2) {
        progress(`spending a surplus page (${outstanding.length} outstanding)`, 'spent');
        await ack(PETER, outstanding[0].token, outstanding[0].token);
        outstanding = await liveFor(PETER);
      }

      // Two of peter's pages are still outstanding, so "ack" on its own could
      // mean either. It must ask again rather than pick one.
      expect(outstanding.length).toBe(2);

      progress('replying a bare "ack" with two pages outstanding', 'refused as ambiguous');
      await refused(PETER, 'ack', 'ambiguous');

      const thumbsUp = outstanding[0];
      progress('replying with a thumbs-up and the token', 'accepted');
      await ack(PETER, `👍 ${thumbsUp.token}`, thumbsUp.token);

      progress('replying a bare "ack" with exactly one page outstanding', 'accepted');
      const last = await liveFor(PETER);
      expect(last.length).toBe(1);
      // A token adds nothing when there is no ambiguity, so it may be left out
      // entirely — the shortest thing a half-awake operator can type.
      await ack(PETER, 'ack', last[0].token);
      expect((await alertFor(last[0].subject)).state).toBe('acked');

      progress('replaying a token that has already been spent', 'refused');
      // Single use. A replayed token must do nothing the second time, even
      // though it was perfectly valid the first.
      await refused(PETER, last[0].token, 'unknown_token');

      progress.done('bare ack disambiguates against what is actually outstanding');
    });
  }, 300_000);

  // ── Stage 8: the note-to-self shape ───────────────────────────────────────
  test('stage 8: a reply from the linked account itself acknowledges', async () => {
    await stage('stage 8', async () => {
      const page = await takeToken(ACCOUNT);

      progress("replying from the operator's own number", 'acknowledged');
      // The exact shape of #460. A reply from the linked account is a
      // NOTE-TO-SELF, and the real daemon delivers it as
      // `syncMessage.sentMessage` — never as a `dataMessage`. celilo dropped
      // those, so acks could never work for the person who set the transport
      // up, which is the default single-operator install.
      const poll = await ack(ACCOUNT, page.token, page.token);

      const alert = await alertFor(page.subject);
      expect(alert.state).toBe('acked');
      expect(alert.ackedBy).not.toBeNull();
      expect(poll.stdout).toContain('1 acked');

      // Acknowledged by a DIFFERENT person than the one who acked in stage 5,
      // which is the point of minting a token per delivery rather than per
      // alert: the reply identifies who answered, not only what they answered.
      const byOther = (await listAlerts()).find(
        (a) => a.ackedBy !== null && a.ackedBy !== alert.ackedBy,
      );
      expect(byOther).toBeDefined();

      progress('shortening the last outstanding token to one character', 'accepted');
      const live = await liveTokens();
      // Exactly one delivery left alive anywhere, so ONE character identifies
      // it. How much of a token an operator must type depends on what is
      // outstanding right now, not on how long a token is.
      expect(live.length).toBe(1);
      const abbreviated = abbreviate(live[0].token);
      expect(abbreviated.length).toBe(ACK_VERB.test(live[0].token[0]) ? 2 : 1);
      await ack(ACCOUNT, abbreviated, live[0].token);

      expect(await liveTokens()).toEqual([]);
      progress.done(`note-to-self replies acknowledge; "${abbreviated}" was enough`);
    });
  }, 300_000);

  // ── Stage 9: answering a deploy question over the same transport ──────────
  //
  // The recurrence gate for #533. A deploy question and an alert page share the
  // token table and the sender check, and differ ONLY in what the body means —
  // which is exactly the seam where the answer path was dead for months while
  // both halves stayed green in isolation. An answer sent the way the page
  // literally instructs was refused as `unrecognised`, so every deploy blocked
  // on a phoned-out question stayed blocked.
  test('stage 9: a deploy question is answered from the same phone', async () => {
    await stage('stage 9', async () => {
      progress('raising a config question on the bus', 'question raised');
      // Raised through the CLI so it lands in the bus database the way a real
      // deploy's question does — a different process from the responder that
      // picks it up.
      await net.celilo(
        'events emit config.required.demo.admin_email ' +
          `'{"module":"demo","key":"admin_email","type":"string","required":true,` +
          `"description":"Address for ACME"}'`,
      );

      progress('delivering it to the phone', 'question delivered');
      // `--ask-after 0` skips the grace that exists so an attached responder
      // gets first refusal; that behaviour has its own coverage in
      // interview-over-transport.
      const asked = await net.celilo('alerts poll --ask-after 0', 120_000);
      expect(asked.stdout).toContain('1 question(s) asked');
      expect(asked.stdout).not.toContain('COULD NOT BE DELIVERED');

      // The question arrives as its own page, with its own token, and tells the
      // operator to reply `<TOKEN> <value>`.
      const question = (await sentMessages()).at(-1);
      expect(question?.recipient).toBe(PETER);
      expect(question?.message).toContain('admin_email');
      const token = /\breply ([0-9A-Z]{6}) <value>$/.exec(question?.message ?? '')?.[1];
      expect(token).toBeTruthy();

      progress('answering it exactly as the page instructs', 'answered');
      // An address contains an `@` and a `.`, and is a second word — which is
      // precisely the shape the alert grammar called a sentence and threw away.
      const answered = await replyWith(PETER, `${token} admin@iamtheinternet.org`);
      expect(answered.stdout).toContain('1 deploy question(s) answered');
      expect(answered.stdout).not.toContain('NOT HEARD');
      // An answer is not an acknowledgement — nothing about an alert moved.
      expect(answered.stdout).toContain('0 acked');

      progress('checking the answer reached the bus', 'answer published');
      await net.waitFor(
        async () => {
          const tail = await net.celilo('events tail --limit 30');
          return tail.stdout.includes('admin@iamtheinternet.org');
        },
        60_000,
        'the answer was published against the waiting question',
      );

      progress('replaying the answered token', 'refused');
      // Single use, exactly like an alert token. The counter line is omitted
      // entirely when nothing was answered, so its ABSENCE is the assertion.
      const replay = await replyWith(PETER, `${token} someone.else@example.org`);
      expect(replay.stdout).not.toContain('deploy question(s) answered');
      expect(replay.stdout).toContain('NOT HEARD');

      progress.done('a deploy question answered over a real transport');
    });
  }, 300_000);
});

/**
 * The shortest prefix shared by two or more of these tokens, or null.
 *
 * Drives stage 3's decision to keep paging until a genuinely ambiguous reply
 * exists, rather than assuming random tokens will collide — with a
 * 32-character alphabet they usually do, and "usually" is how a suite becomes
 * flaky. Prefixes that are themselves an ack verb are skipped: those parse as
 * a bare ack, which reaches `ambiguous` by a different route and would prove
 * nothing about prefix matching.
 */
function sharedPrefix(pages: { token: string }[]): string | null {
  for (let length = 1; length <= 5; length++) {
    const counts = new Map<string, number>();
    for (const page of pages) {
      const prefix = page.token.slice(0, length);
      counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
    }
    for (const [prefix, count] of counts) {
      if (count > 1 && !ACK_VERB.test(prefix)) return prefix;
    }
  }
  return null;
}

/** The shortest abbreviation of a token that is not also an ack verb. */
function abbreviate(token: string): string {
  return ACK_VERB.test(token.slice(0, 1)) ? token.slice(0, 2) : token.slice(0, 1);
}
