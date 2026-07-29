/**
 * E2E: publish a static site to an OFF-FLEET host via `external_web`.
 *
 * The host (`cpanel-host`, serving `tangohost.com`) is a third party out on
 * the simulated internet: a public peer of namecheap-dns and pebble, NOT
 * behind the customer firewall, running its own Apache with its own
 * pre-installed TLS certificate, and offering only an unprivileged SSH
 * account. celilo governs none of it — it can place files there and nothing
 * else. Public DNS therefore resolves tangohost.com to the host's OWN public
 * address rather than the customer firewall, which is what a real third-party
 * host looks like.
 *
 * One deploy exercises the whole chain:
 *   - SSH egress from celilo out to a public host
 *   - MissingProviderInputError → `add_account` interview → redeploy_self
 *   - password bootstrap: ssh-copy-id under the account password, then the
 *     password is discarded
 *   - key-based tar publish into a docroot read from the host's cPanel userdata
 *   - the host's stock-WordPress .htaccess passing a real subdirectory through
 *     to disk instead of to its CMS front controller
 *   - the authoritative post-publish HTTPS check
 *
 * The decisive assertion is the PAIR: `/nexus/` serves OUR marker while
 * `/anything-else` serves the CMS marker. Either alone proves nothing —
 * together they prove the subfolder wins over the front controller.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const PROVIDER_DIR = join(import.meta.dir, '..');
const FIXTURE_DIR = join(import.meta.dir, '..', '..', 'hello-external-web');

const HOST_DOMAIN = 'tangohost.com';
const ROUTE = '/nexus';
const ACCOUNT = 'theglo18@tangohost.com:7822';
const ACCOUNT_PASSWORD = 'tango-e2e-password';

const SITE_MARKER = 'CELILO_E2E_EXTERNAL_WEB_MARKER';
const CMS_MARKER = 'CELILO_E2E_CMS_MARKER';

/**
 * Probe from `management`: it's the vantage the provider's own authoritative
 * check uses, it resolves tangohost.com through public DNS, and it trusts the
 * host sim's CA (baked into Dockerfile.management) — so TLS is verified for
 * real rather than waved through with -k.
 */
function curl(net: NetworkHandle, path: string) {
  return net.exec('management', `curl -si --max-time 10 https://${HOST_DOMAIN}${path}`);
}

describe('external_web publish to an off-fleet cPanel host', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(_label: string) {
    if (stageError) throw new Error(`Skipped — prior stage failed (${stageError})`);
  }

  afterAll(async () => {
    await net?.stop();
  });

  test('stage 1: onboard the account and publish', async () => {
    try {
      net = await network().topology('direct-internet').start();

      progress('publishing modules to e2e registry', 'modules published');
      await net.publishModule(PROVIDER_DIR);
      await net.publishModule(FIXTURE_DIR);

      progress('importing modules', 'modules imported');
      await net.celilo('module import generic-cpanel-hosting-provider');
      await net.celilo('module import hello-external-web');

      // The provider starts with NO accounts. Publishing to an unknown
      // hostname throws MissingProviderInputError, the framework runs this
      // ensure, redeploys the provider (bootstrapping the key), and retries.
      progress('staging interview answers', 'responder attached');
      await net.respondWith({
        config: {
          'hello-external-web.domain': HOST_DOMAIN,
          'hello-external-web.route': ROUTE,
        },
        ensures: {
          'generic-cpanel-hosting-provider.add_account': {
            secretValues: {
              'secret.accounts': ACCOUNT,
              'secret.bootstrap_passwords': ACCOUNT_PASSWORD,
            },
          },
        },
      });

      progress('deploying the external_web provider', 'provider deployed');
      await net.celilo('module deploy generic-cpanel-hosting-provider', 120_000);

      progress('deploying the site (triggers onboarding + publish)', 'site published');
      await net.celilo('module deploy hello-external-web', 180_000);

      progress.done('published to the off-fleet host');
    } catch (err) {
      stageError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }, 300_000);

  test('stage 2: the route serves our site, and everything else still serves the CMS', async () => {
    requireStage('deploy');

    progress(`GET https://${HOST_DOMAIN}${ROUTE}/`, 'route serves our site');
    const page = await curl(net, `${ROUTE}/`);
    expect(page.stdout).toContain('200');
    expect(page.stdout).toContain(SITE_MARKER);

    // The other half of the proof: our subfolder did not displace the host's
    // own site. A real directory is served from disk; anything else still
    // falls through to the CMS front controller.
    progress(`GET https://${HOST_DOMAIN}/other`, 'host CMS untouched');
    const cms = await curl(net, '/other');
    expect(cms.stdout).toContain(CMS_MARKER);
    expect(cms.stdout).not.toContain(SITE_MARKER);

    progress.done('subfolder wins over the CMS, CMS keeps everything else');
  }, 120_000);

  test('stage 3: the route-prefixed asset serves with the right MIME type', async () => {
    requireStage('deploy');

    // Wrong MIME (text/html) would mean the CMS answered instead of the file
    // being served from disk — the module script would fail to execute.
    progress('verifying asset MIME', 'asset is text/javascript');
    const asset = await curl(net, `${ROUTE}/app-abc123.js`);
    expect(asset.stdout).toContain('200');
    expect(asset.stdout.toLowerCase()).toContain('javascript');
    expect(asset.stdout).toContain('CELILO_E2E_EXTERNAL_WEB_ASSET');

    progress.done('asset served with correct MIME');
  }, 120_000);

  test('stage 4: the bootstrap password was discarded and the key installed', async () => {
    requireStage('deploy');

    // The password is used ONCE. After bootstrap the map must be empty —
    // celilo does not hold a durable password for an account it keyed.
    progress('verifying the password was discarded', 'password discarded');
    const secrets = await net.celilo('module secret list generic-cpanel-hosting-provider');
    expect(secrets.stdout).not.toContain(ACCOUNT_PASSWORD);

    // And the key really is installed: key-only SSH (password auth refused)
    // must succeed as the account.
    progress('verifying key-based SSH', 'key auth works');
    const keyAuth = await net.exec(
      'management',
      'ssh -o StrictHostKeyChecking=no -o PasswordAuthentication=no -o BatchMode=yes ' +
        `-p 7822 theglo18@${HOST_DOMAIN} 'echo KEY_AUTH_OK'`,
    );
    expect(keyAuth.stdout).toContain('KEY_AUTH_OK');

    progress.done('key-based access confirmed, password gone');
  }, 120_000);

  test('stage 5: with no SPA fallback, an unknown sub-route is a real 404', async () => {
    requireStage('deploy');

    // The fixture publishes WITHOUT spaFallback, so a path under the route
    // that is not a file must NOT be soft-200'd into index.html. It falls
    // through to the host's front controller — genuine 404 semantics, which
    // is exactly why the flag is opt-in.
    progress('verifying real-404 semantics under the route', 'no soft 200');
    const deep = await curl(net, `${ROUTE}/deep/unknown`);
    expect(deep.stdout).not.toContain(SITE_MARKER);

    progress.done('real 404s preserved under the route');
  }, 120_000);
});
