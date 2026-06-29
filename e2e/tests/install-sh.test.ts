/**
 * E2E test: the published install.sh actually installs celilo.
 *
 * This is the regression test for the "first-touch" path users follow:
 *
 *   curl -fsSL https://celilo.computer/install.sh | bash
 *
 * The simulated celilo.computer (celilo-website-sim) and the simulated npm
 * registry (npm-registry-sim) live in shared infra. We bring up a vanilla
 * management container — bun + unzip, no celilo — and exercise the script
 * end-to-end. If install.sh regresses (typo, missing flag, wrong package
 * name), this test fails before any user runs into it.
 *
 * The simulators are required: trying to run install.sh against the real
 * internet from inside the e2e harness would fail because the management
 * container's egress is firewalled to the simulated public space.
 *
 * Topology: 'default' (fw-isp + fw-main). The celilo-website-sim is on
 * internet-external (100.64.0.58); reaching it from management exercises
 * the full DNS-resolve → ISP-firewall → upstream-firewall hop chain, just
 * like a real curl from a home network.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const REPO_ROOT = join(import.meta.dir, '..', '..');
const CLI_PACKAGE_JSON = join(REPO_ROOT, 'apps', 'celilo', 'package.json');

function workspaceCliVersion(): string {
  const json = JSON.parse(readFileSync(CLI_PACKAGE_JSON, 'utf-8')) as { version: string };
  return json.version;
}

describe('install.sh end-to-end', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('vanilla management → curl install.sh → celilo on PATH', async () => {
    const expectedVersion = workspaceCliVersion();

    progress('bringing up vanilla management', 'management ready');
    net = await network()
      .topology('default')
      .managementVariant('vanilla')
      .start();

    // Sanity: confirm celilo is NOT on PATH yet.
    progress('confirming celilo absent before install.sh', 'celilo absent');
    const before = await net.exec('management', 'command -v celilo || echo MISSING');
    expect(before.stdout).toContain('MISSING');

    // The script. install.sh (post-commit 1d5f2c1) is non-interactive
    // by default — no flags needed, doesn't run `celilo system init`
    // (that's left as a manual user step). Steps:
    //   1. apt precheck (curl + unzip)
    //   2. bun installer (skipped — bun is in the base image)
    //   3. bun add -g @celilo/cli @celilo/event-bus @celilo/e2e
    //   4. PATH advisory
    // Wait for the management container's Pebble CA fetch to complete
    // before running install.sh. The fetch is backgrounded by
    // management-routes.sh; if we race it, curl fails on TLS and
    // (without pipefail) the curl-pipe-bash exits 0 silently — install
    // "succeeds" in 0s without doing anything. Poll a real HTTPS GET.
    progress('waiting for pebble CA + celilo.computer', 'celilo.computer reachable');
    // Wait UNTIL a real HTTPS GET succeeds (poll-on-condition via net.waitFor,
    // not a fixed sleep): the Pebble CA fetch is backgrounded by
    // management-routes.sh and celilo.computer must resolve + serve. If we race
    // it, curl fails on DNS/TLS and (without pipefail below) the curl-pipe-bash
    // exits 0 silently.
    try {
      await net.waitFor(
        async () => {
          const probe = await net.exec(
            'management',
            'curl -fsSL --max-time 3 https://celilo.computer/install.sh -o /dev/null 2>&1',
          );
          return probe.exitCode === 0;
        },
        30_000,
        'celilo.computer to serve install.sh over HTTPS',
      );
    } catch {
      // Self-diagnosing failure: this is an in-suite flake (passes solo), so a
      // --keep repro doesn't show the failing state. Dump the management
      // container's DNS + reachability so a CI failure pinpoints the layer.
      // install-sh resolves celilo.computer via the internal resolver
      // (192.168.0.10) first, the public resolver (100.100.0.1) as fallback;
      // curl -v separates DNS-resolve vs TCP-connect vs TLS vs HTTP failures.
      const diag = async (label: string, cmd: string): Promise<string> =>
        `--- ${label} ---\n${(await net.exec('management', cmd)).stdout.trim() || '(no output)'}`;
      const report = [
        await diag('resolv.conf', 'cat /etc/resolv.conf'),
        await diag(
          'dig @192.168.0.10 (internal resolver)',
          'dig +time=2 +tries=1 @192.168.0.10 celilo.computer',
        ),
        await diag(
          'dig @100.100.0.1 (public fallback)',
          'dig +time=2 +tries=1 @100.100.0.1 celilo.computer',
        ),
        await diag(
          'dig celilo.computer (default resolver path)',
          'dig +time=2 +tries=1 celilo.computer',
        ),
        await diag(
          'curl -v (DNS/connect/TLS/HTTP stages)',
          'curl -v --max-time 5 https://celilo.computer/install.sh -o /dev/null 2>&1 | tail -20',
        ),
      ].join('\n');
      throw new Error(
        `Timed out (30s) waiting for celilo.computer to serve install.sh over HTTPS.\n${report}`,
      );
    }

    progress('running install.sh', 'install.sh succeeded');
    // pipefail makes curl-fail propagate as a non-zero exit. Without
    // it, curl failures masquerade as install success because bash
    // exits 0 on empty stdin.
    const install = await net.exec(
      'management',
      'set -o pipefail; curl -fsSL https://celilo.computer/install.sh | bash 2>&1',
      180_000,
    );
    if (install.exitCode !== 0) {
      throw new Error(
        `install.sh exited ${install.exitCode}\n` +
          `--- stdout (tail):\n${install.stdout.slice(-2000)}\n` +
          `--- stderr (tail):\n${install.stderr.slice(-2000)}\n`,
      );
    }

    // install.sh sets BUN_INSTALL=$HOME/.bun and `bun add -g` puts the
    // binary at $BUN_INSTALL/bin/celilo (so /root/.bun/bin/celilo for our
    // root-running container). install.sh's PATH advisory tells the user
    // to add $HOME/.bun/bin to their shell rc; the management container's
    // /root/.bashrc and /root/.zshrc already do. We invoke through
    // `bash -lc` to source those rc files — exactly what a real user
    // would experience after install in a new shell.
    //
    // If celilo doesn't resolve, the catch path dumps PATH + locations
    // of any celilo binary on disk so we can see where it ended up.
    // Note: we use single-quote on the inner command and rely on docker
    // exec's bash -c, so $PATH is expanded INSIDE the container, not by
    // the host shell — earlier diagnostic versions of this test had a
    // host-side $PATH expansion bug that made the diagnostic misleading.
    progress('verifying celilo --version', 'celilo --version OK');
    const version = await net.exec('management', 'bash -lc "celilo --version" 2>&1');
    if (version.exitCode !== 0) {
      const diag = await net.exec(
        'management',
        // The whole command is delivered as a single string to docker's
        // `bash -c`; we escape `$PATH` as `\$PATH` so the host shell that
        // runs `docker compose exec` doesn't expand it before docker
        // sees it. The container's bash unescapes and expands.
        'echo "container PATH=\\$PATH"; echo ---; bash -lc "command -v celilo || echo \\"(no celilo on login PATH)\\""; echo ---; find / -maxdepth 6 -type f -name celilo 2>/dev/null | head -5',
      );
      throw new Error(
        `bash -lc "celilo --version" exited ${version.exitCode}\n` +
          `--- celilo --version output:\n${version.stdout}\n${version.stderr}\n` +
          `--- diagnostic:\n${diag.stdout}`,
      );
    }
    // celilo's --version output is decorated (clack/prompts banner with
    // unicode borders), so an exact-string match is wrong. We just need
    // the version number to appear somewhere in stdout.
    expect(version.stdout).toContain(expectedVersion);

    progress('verifying celilo system init', 'celilo system init OK');
    const init = await net.exec(
      'management',
      'bash -lc "celilo system init --accept-defaults" 2>&1',
      60_000,
    );
    expect(init.exitCode).toBe(0);

    progress.done('install.sh provisioned a working celilo');
  }, 300_000);
});
