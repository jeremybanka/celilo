/**
 * E2E test: `apt install celilo-bootstrap` turns a vanilla box into a
 * celilo management server — the real one-apt-command bootstrap path.
 *
 *   curl ...gpg | apt-key ; apt install celilo-bootstrap
 *
 * This is the production deploy path for celilo-mgr (openspec/specs/apt-package-install/spec.md,
 * openspec/specs/bootstrap-meta-package/spec.md). It validates the bits the
 * celilo-mgmt self-deploy test (modules/celilo-mgmt/e2e) can't reach,
 * because that test runs celilo as root:
 *
 *   1. The celilo .deb postinst creates the unprivileged `celilo` user,
 *      installs @celilo/cli (bun add, from the npm-sim), and inits the DB.
 *   2. The celilo-bootstrap .deb ships /etc/sudoers.d/celilo-mgmt — the
 *      broad sudo grant — and its postinst imports celilo-mgmt, registers
 *      127.0.0.1, and deploys.
 *   3. The deploy runs as the `celilo` user (via the /usr/local/bin/celilo
 *      wrapper's sudo -u celilo) and does a LOCAL Ansible deploy that
 *      `become: root`s — exercising the sudo grant on a real deb box.
 *
 * Topology: 'default' (greenwave fw-isp + fw-main). The box has real
 * internet at the greenwave level (default route → fw-isp → fw-ext Squid),
 * exactly like a real home-LAN box: mise installs from mise.jdx.dev,
 * docker.io/git/gnupg from the Debian archive, and the celilo +
 * celilo-bootstrap debs from the apt-repo-sim (apt.celilo.lab). Internet is
 * a given; only zones progressively disclose.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const REPO_ROOT = `${import.meta.dir}/../..`;
const CELILO_MGMT_MODULE_DIR = `${REPO_ROOT}/modules/celilo-mgmt`;

/** base64 a file body so it survives dockerExec's host-shell wrapping
 * (newlines + quotes would otherwise be mangled). */
function b64(body: string): string {
  return Buffer.from(body).toString('base64');
}

describe('celilo-bootstrap apt install end-to-end', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('vanilla box → apt install celilo-bootstrap → management server (celilo user + sudo grant)', async () => {
    progress('bringing up vanilla management', 'management ready');
    net = await network().topology('default').managementVariant('vanilla').start();

    // celilo-mgmt must be in the registry for the bootstrap postinst's
    // `celilo module import celilo-mgmt`.
    progress('publishing celilo-mgmt to the e2e registry', 'module published');
    await net.publishModule(CELILO_MGMT_MODULE_DIR);

    // Sanity: no celilo yet (vanilla box).
    progress('confirming celilo absent before apt install', 'celilo absent');
    const before = await net.exec('management', 'command -v celilo || echo MISSING');
    expect(before.stdout).toContain('MISSING');

    // --- e2e sim plumbing (faithful redirects, NOT cheats) ---
    // (a) The celilo user's `bun add @celilo/cli` (in the celilo deb
    //     postinst) must hit the npm-sim, not real npm — the deb-path
    //     equivalent of the vanilla image's /root/.bunfig.toml that
    //     install.sh relies on. /var/celilo is the celilo user's HOME; the
    //     deb's `mkdir -p` treats a pre-existing dir as a no-op and chowns it.
    // (b) The registry URL must reach the celilo-user context. The wrapper
    //     sources /etc/celilo/env (its documented override path) AFTER
    //     dropping to the celilo user via sudo -u, so the import resolves
    //     the e2e registry instead of production celilo.computer.
    progress('seeding npm-sim bunfig + registry env', 'sim plumbing seeded');
    const bunfig = b64('[install.scopes]\n"@celilo" = "http://npm-registry.lab"\n');
    await net.exec(
      'management',
      `mkdir -p /var/celilo && echo ${bunfig} | base64 -d > /var/celilo/.bunfig.toml`,
    );
    const celiloEnv = b64('CELILO_REGISTRY_URL=http://e2e-registry.lab\n');
    await net.exec(
      'management',
      `mkdir -p /etc/celilo && echo ${celiloEnv} | base64 -d > /etc/celilo/env`,
    );

    // The box reaches real internet over HTTPS through fw-ext's bumping
    // Squid, which needs the Pebble CA (fetched in the background by
    // management-routes.sh). Poll a real HTTPS GET to mise.jdx.dev until
    // it's ready, or apt's mise-repo fetch races the CA and fails on TLS.
    progress('waiting for real-internet readiness (mise over HTTPS)', 'internet ready');
    let netReady = false;
    for (let i = 0; i < 40; i++) {
      const probe = await net.exec(
        'management',
        'curl -fsSL --max-time 3 https://mise.jdx.dev/gpg-key.pub -o /dev/null 2>&1',
      );
      if (probe.exitCode === 0) {
        netReady = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (!netReady) {
      throw new Error(
        'Timed out (40s) waiting for https://mise.jdx.dev — Pebble CA fetch likely stalled or greenwave→fw-ext egress is down',
      );
    }

    // Add the two apt sources: the celilo-bootstrap repo (sim, unsigned →
    // [trusted=yes]) and the real mise repo. arch resolved in JS — never use
    // $(...) in a net.exec command, it'd be expanded by the host shell.
    progress('adding apt sources (apt.celilo.lab + mise)', 'apt sources added');
    const arch = (await net.exec('management', 'dpkg --print-architecture')).stdout.trim();
    const addSources = await net.exec(
      'management',
      // gnupg isn't on a minimal box (the celilo deb pulls it, but we need
      // gpg BEFORE installing celilo to dearmor the mise repo key) — a real
      // bare-box user installs it first too. The box has Debian-archive
      // access via greenwave.
      `apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq gnupg ca-certificates >/dev/null && echo "deb [trusted=yes] http://apt.celilo.lab/ stable main" > /etc/apt/sources.list.d/celilo.list && install -dm755 /etc/apt/keyrings && curl -fsSL https://mise.jdx.dev/gpg-key.pub | gpg --dearmor -o /etc/apt/keyrings/mise.gpg && echo "deb [signed-by=/etc/apt/keyrings/mise.gpg arch=${arch}] https://mise.jdx.dev/deb stable main" > /etc/apt/sources.list.d/mise.list && apt-get update -qq`,
      90_000,
    );
    if (addSources.exitCode !== 0) {
      throw new Error(
        `adding apt sources failed (${addSources.exitCode}):\n${addSources.stdout}\n${addSources.stderr}`,
      );
    }

    // The real one-step install. Pulls celilo + celilo-bootstrap (sim), mise
    // (real), docker.io/git/gnupg (Debian); runs the celilo postinst (creates
    // the celilo user, bun add @celilo/cli from sim, system init) and the
    // bootstrap postinst (import celilo-mgmt, machine add 127.0.0.1, deploy
    // celilo-mgmt over the local connection — `become: root` via the sudo
    // grant). install_docker/install_terraform default true, so the deploy
    // also runs those Ansible steps: the real, unconfigured bootstrap path.
    progress('apt install celilo-bootstrap (the whole ceremony)', 'celilo-bootstrap installed');
    const install = await net.exec(
      'management',
      'DEBIAN_FRONTEND=noninteractive apt-get install -y celilo-bootstrap 2>&1',
      270_000,
    );
    if (install.exitCode !== 0) {
      throw new Error(
        `apt install celilo-bootstrap exited ${install.exitCode}\n--- output (tail):\n${install.stdout.slice(-4000)}`,
      );
    }

    // --- assertions: the genuinely-untested bits ---
    // 1. The celilo deb created the unprivileged celilo user.
    progress('verifying celilo user + sudo grant', 'user + grant OK');
    const user = await net.exec('management', 'getent passwd celilo || echo NO_USER');
    expect(user.stdout).toContain('celilo');
    expect(user.stdout).not.toContain('NO_USER');

    // 2. The broad sudo grant is installed and syntactically valid.
    const sudoers = await net.exec(
      'management',
      'test -f /etc/sudoers.d/celilo-mgmt && visudo -cf /etc/sudoers.d/celilo-mgmt >/dev/null && echo SUDOERS_OK',
    );
    expect(sudoers.stdout).toContain('SUDOERS_OK');

    // 3. The deploy is DEFERRED out of the postinst (a maintainer script
    //    must not invoke apt/dpkg, and the deploy's Ansible does). This
    //    container has no systemd, so the postinst detaches deploy-once.sh,
    //    which waits for the apt lock to clear then deploys. apt install
    //    returned once that was launched; poll for the deploy to finish.
    //    The completion signal is celilo-mgmt's on_install writing
    //    network.internal — never seeded by the harness, so its presence
    //    proves the background deploy ran on this box (celilo user → local
    //    Ansible → become root via the sudo grant).
    progress('waiting for the deferred deploy to complete', 'deploy completed');
    let deployed = false;
    for (let i = 0; i < 70; i++) {
      const cfg = await net.exec(
        'management',
        'celilo system config get network.internal.subnet 2>&1',
      );
      if (cfg.stdout.includes('10.226.1.0/24')) {
        deployed = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
    if (!deployed) {
      const log = await net.exec(
        'management',
        'tail -50 /var/log/celilo-bootstrap-deploy.log 2>&1',
      );
      throw new Error(
        `deferred deploy did not complete in 210s.\n--- /var/log/celilo-bootstrap-deploy.log (tail):\n${log.stdout}`,
      );
    }

    // 4. celilo-mgmt is deployed and the fleet key was generated.
    progress('verifying celilo-mgmt deployed + fleet key', 'deploy verified');
    const modules = await net.exec('management', 'celilo module list 2>&1');
    expect(modules.stdout).toContain('celilo-mgmt');
    const sshKey = await net.exec('management', 'celilo system config get ssh.public_key 2>&1');
    expect(sshKey.stdout).toContain('ssh-ed25519');

    progress.done(
      'apt install celilo-bootstrap → working management server (celilo user + sudo grant)',
    );
  }, 300_000);

  // Reuses the box provisioned by the test above (same `net`). Exercises the
  // remote API end-to-end over real SSH: `celilo --remote` → sshd forced command
  // → api-serve → authz (allow + deny) → streamed result. This is the one seam
  // the unit/integration tests can't reach (a real ssh handshake + forced
  // command), and it runs entirely non-root: the client is the `celilo` user;
  // the sshd landing account is `celilo-api`; api-serve runs as `celilo` via the
  // wrapper's sudo-drop (celilo-api ∈ celilo group).
  test('remote API over SSH: celilo --remote drives api-serve with authz (allow + deny)', async () => {
    // 1. celilo-bootstrap provisioned the celilo-api landing account.
    progress('verifying celilo-api landing account', 'celilo-api present');
    const acct = await net.exec('management', 'getent passwd celilo-api || echo NO_USER');
    expect(acct.stdout).toContain('celilo-api');
    expect(acct.stdout).not.toContain('NO_USER');

    // Ensure sshd is up. openssh-server is a celilo-bootstrap dependency and the
    // postinst starts it, but on a no-systemd container that start can need a
    // nudge — idempotent.
    await net.exec(
      'management',
      'service ssh start >/dev/null 2>&1 || /usr/sbin/sshd 2>/dev/null || true',
    );
    const sshd = await net.exec('management', 'pgrep -x sshd >/dev/null && echo UP || echo DOWN');
    expect(sshd.stdout).toContain('UP');

    // 2. Client-side SSH identity for the loopback client (the `celilo` user).
    //    In prod this is the operator's laptop key + known_hosts; here the celilo
    //    user presents the shared sim key and skips host-key checking (the whole
    //    sim runs StrictHostKeyChecking no).
    progress('seeding celilo-user client SSH identity', 'client identity seeded');
    await net.exec(
      'management',
      'install -d -o celilo -g celilo -m 700 /var/celilo/.ssh && ' +
        // Copy BOTH halves to celilo-owned paths: the private key is the client
        // identity; the public key is what `api grant` (run as celilo) enrolls —
        // reading it from a celilo-owned path avoids /ssh-keys perms questions.
        'cp /ssh-keys/id_ed25519 /var/celilo/.ssh/id_ed25519 && ' +
        'cp /ssh-keys/id_ed25519.pub /var/celilo/.ssh/id_ed25519.pub && ' +
        'chown celilo:celilo /var/celilo/.ssh/id_ed25519 /var/celilo/.ssh/id_ed25519.pub && ' +
        'chmod 600 /var/celilo/.ssh/id_ed25519 && chmod 644 /var/celilo/.ssh/id_ed25519.pub && ' +
        'printf "Host *\\n  StrictHostKeyChecking no\\n  UserKnownHostsFile /dev/null\\n" > /var/celilo/.ssh/config && ' +
        'chown celilo:celilo /var/celilo/.ssh/config && chmod 600 /var/celilo/.ssh/config',
    );

    // 3. Enroll a principal with a deliberately narrow grant (module:list only),
    //    on the shared sim pubkey, and install the forced-command authorized_keys
    //    into the celilo-api account (the currently-documented operator step).
    progress('granting tester + installing authorized_keys', 'principal enrolled');
    const grant = await net.exec(
      'management',
      'celilo api grant tester --key /var/celilo/.ssh/id_ed25519.pub --can module:list',
    );
    if (grant.exitCode !== 0) {
      throw new Error(
        `celilo api grant failed (${grant.exitCode}):\n${grant.stdout}\n${grant.stderr}`,
      );
    }
    const install = await net.exec(
      'management',
      'celilo api authorized-keys > /var/celilo-api/.ssh/authorized_keys && ' +
        'chown celilo-api:celilo /var/celilo-api/.ssh/authorized_keys && ' +
        'chmod 600 /var/celilo-api/.ssh/authorized_keys',
    );
    if (install.exitCode !== 0) {
      throw new Error(
        `installing authorized_keys failed (${install.exitCode}):\n${install.stdout}\n${install.stderr}`,
      );
    }

    // 4. Authorized command over the wire → exit 0, streamed output present.
    progress('celilo --remote (authorized: module list)', 'authorized command ran');
    const allow = await net.exec(
      'management',
      'celilo --remote celilo-api@localhost module list',
      60_000,
    );
    // exit 0 proves the command was authorized AND ran server-side; non-empty
    // stdout proves its output streamed back over the wire. (We don't assert a
    // specific module — that couples test 2 to test 1's deploy; this test owns
    // the remote-API mechanism, not module content.)
    expect(allow.exitCode).toBe(0);
    expect(allow.stdout.trim().length).toBeGreaterThan(0);

    // 5. Unauthorized command → denied (never runs), exit 126.
    progress('celilo --remote (denied: machine list)', 'denied command rejected');
    const deny = await net.exec(
      'management',
      'celilo --remote celilo-api@localhost machine list',
      60_000,
    );
    expect(deny.exitCode).toBe(126);

    progress.done('remote API over SSH: authz allow + deny verified end-to-end');
  }, 180_000);

  // The claim celilo#609 rests on, over the ONE transport that can disprove it:
  // a command parked on a question its client cannot decide outlives the ssh
  // session that started it. A pipe-based test cannot reach this — closing a
  // subprocess's stdin is not an sshd session teardown, which brings SIGHUP and
  // process-group cleanup with it. If a parked child dies with its session, this
  // stage is where that shows up.
  //
  // `storage add local` is used because it asks THREE questions with no setup at
  // all. One question would prove a single park; a multi-question flow proves the
  // harder thing — that the session re-parks on each successive question while
  // nobody is attached, so `list-unanswered` keeps naming what is actually being
  // waited on and the TTL reaper stays aimed at it.
  test('remote API over SSH: a command parks, outlives its ssh session, and resumes when answered', async () => {
    progress('granting storage + events to the tester principal', 'grants widened');
    const grant = await net.exec(
      'management',
      'sudo -u celilo celilo api grant tester --key /var/celilo/.ssh/id_ed25519.pub ' +
        '--can module:list,storage:*,events:*',
    );
    if (grant.exitCode !== 0) {
      throw new Error(`api grant failed (${grant.exitCode}):\n${grant.stdout}\n${grant.stderr}`);
    }

    // 1. Drive it into a park over real SSH. EX_TEMPFAIL (75) is "blocked" — not
    //    a failure, not a decline: nothing was decided.
    progress('celilo --remote storage add local (parks)', 'command parked');
    const parked = await net.exec(
      'management',
      'sudo -u celilo celilo --remote celilo-api@localhost storage add local',
      90_000,
    );
    expect(parked.exitCode).toBe(75);
    expect(parked.stderr).toContain('parked on an unanswered question');

    const eventId = parked.stderr.match(/celilo events reply (\d+)/)?.[1];
    const sessionId = parked.stderr.match(/under session ([0-9a-f-]{36})/)?.[1];
    if (!eventId || !sessionId) {
      throw new Error(`could not read event/session id from:\n${parked.stderr}`);
    }

    // 2. The question was NOT consumed, and the instrument can see it — named
    //    against the session that is parked on it.
    progress('events list-unanswered sees the parked question', 'question observable');
    const listed = await net.exec('management', 'sudo -u celilo celilo events list-unanswered');
    expect(listed.stdout).toContain('storage-add:local.name');
    expect(listed.stdout).toContain(sessionId);

    // 3. Answer it from a completely different process. The ssh session that
    //    asked is gone — this is `celilo events reply` as an operator would run
    //    it. Values are JSON-encoded.
    progress('answering out-of-band by event id', 'answer emitted');
    const reply = await net.exec(
      'management',
      `sudo -u celilo celilo events reply ${eventId} "\\"e2e-parked-store\\""`,
    );
    expect(reply.exitCode).toBe(0);

    // 4. THE assertion: it resumed. A child that died with its ssh session could
    //    never ask the next question. Poll the condition rather than sleeping.
    progress('waiting for the parked command to resume', 'command resumed');
    // Poll for the correlation, not merely for the question. The question hits
    // the bus a beat before the session parks on it (child emits → responder
    // watch fires → ask → park), so asserting the instant it appears reads a
    // real mechanism through a race.
    let resumed = '';
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const now = await net.exec('management', 'sudo -u celilo celilo events list-unanswered');
      if (now.stdout.includes('storage-add:local.path') && now.stdout.includes(sessionId)) {
        resumed = now.stdout;
        break;
      }
      await new Promise((r) => setTimeout(r, 1_000));
    }

    // 4. THE assertion: it resumed. A child that died with its ssh session could
    //    never ask the next question.
    expect(resumed).toContain('storage-add:local.path');

    // 5. And the session followed it onto the new question, so the record names
    //    what is actually being waited on and the TTL reaper stays aimed at it.
    expect(resumed).toContain(sessionId);

    progress.done('parked command outlived its ssh session and resumed on an out-of-band answer');
  }, 300_000);
});
