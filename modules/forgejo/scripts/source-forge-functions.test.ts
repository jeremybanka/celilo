import { describe, expect, test } from 'bun:test';
import { createMockFetcher } from '@celilo/capabilities';
import type { MockFetchResponse } from '@celilo/capabilities';
import type { RunnerRegistration } from './runner-registrations';
import { createForgejoSourceForge } from './source-forge-functions';

const apiUrl = 'http://forgejo:3000';
const apiToken = 'glpat-celilo-bot-token-abc123';
const expectedAuth = `token ${apiToken}`;

function ok(match: string, body: unknown, once = false): MockFetchResponse {
  return { match, body, once };
}

function makeForge(responses: MockFetchResponse[]) {
  const { fetch, calls } = createMockFetcher(responses);
  // `written` captures the runner-ownership ledger instead of shelling out to
  // celilo — the record that lets `on_consumer_removed` deregister exactly one
  // module's runner (openspec/changes/consumer-removal-cleanup).
  const written: RunnerRegistration[][] = [];
  const forge = createForgejoSourceForge({
    fetchImpl: fetch,
    apiUrl,
    apiToken,
    consumerModuleId: 'forgejo-runner',
    writeRunnerRegistrations: (registrations) => written.push(registrations),
  });
  return { forge, calls, written };
}

describe('createForgejoSourceForge.issue_runner_token', () => {
  test('org scope GETs the org registration token with token auth (ISS-0123)', async () => {
    const { forge, calls } = makeForge([
      ok('/api/v1/orgs/celilo/actions/runners/registration-token', { token: 'REG-TOKEN' }),
    ]);

    const result = await forge.issue_runner_token({
      scope: 'org',
      owner: 'celilo',
      runnerName: 'runner-1',
    });

    expect(result.token).toBe('REG-TOKEN');
    const call = calls.find((c) =>
      c.url.endsWith('/api/v1/orgs/celilo/actions/runners/registration-token'),
    );
    expect(call).toBeDefined();
    expect(call?.init?.method ?? 'GET').toBe('GET');
    expect((call?.init?.headers as Record<string, string>).Authorization).toBe(expectedAuth);
  });

  test('defaults to org scope when scope omitted', async () => {
    const { forge, calls } = makeForge([
      ok('/api/v1/orgs/celilo/actions/runners/registration-token', { token: 'T' }),
    ]);

    await forge.issue_runner_token({ owner: 'celilo', runnerName: 'runner-1' });

    expect(
      calls.some((c) => c.url.includes('/api/v1/orgs/celilo/actions/runners/registration-token')),
    ).toBe(true);
  });

  test('repo scope targets the repo endpoint', async () => {
    const { forge } = makeForge([
      ok('/api/v1/repos/celilo/infra/actions/runners/registration-token', { token: 'R' }),
    ]);

    const result = await forge.issue_runner_token({
      scope: 'repo',
      owner: 'celilo',
      repo: 'infra',
      runnerName: 'runner-1',
    });

    expect(result.token).toBe('R');
  });

  test('repo scope without a repo throws', async () => {
    const { forge } = makeForge([]);
    await expect(
      forge.issue_runner_token({ scope: 'repo', owner: 'celilo', runnerName: 'runner-1' }),
    ).rejects.toThrow(/repo scope requires/);
  });

  // celilo#627: `org` and `user` are siblings in Forgejo's scope tree, so an
  // org-scoped runner can never claim jobs in a user-namespace repo. These
  // cover the two scopes that reach beyond a single org.
  test('instance scope targets the admin (global) endpoint', async () => {
    const { forge, calls } = makeForge([
      ok('/api/v1/admin/actions/runners/registration-token', { token: 'GLOBAL' }),
    ]);

    const result = await forge.issue_runner_token({ scope: 'instance', runnerName: 'runner-1' });

    expect(result.token).toBe('GLOBAL');
    expect(
      calls.some((c) => c.url.endsWith('/api/v1/admin/actions/runners/registration-token')),
    ).toBe(true);
  });

  test('instance scope with an owner throws rather than silently covering the whole forge', async () => {
    const { forge } = makeForge([]);
    await expect(
      forge.issue_runner_token({ scope: 'instance', owner: 'celilo', runnerName: 'runner-1' }),
    ).rejects.toThrow(/takes no owner/);
  });

  test('user scope impersonates the target user via ?sudo', async () => {
    const { forge, calls } = makeForge([
      ok('/api/v1/user/actions/runners/registration-token', { token: 'USER' }),
    ]);

    const result = await forge.issue_runner_token({
      scope: 'user',
      owner: 'forgejo-admin',
      runnerName: 'runner-1',
    });

    expect(result.token).toBe('USER');
    // The sudo param must survive appending `/registration-token` — naive
    // concatenation yields `...runners?sudo=x/registration-token`, which
    // Forgejo answers for the WRONG thing instead of erroring.
    const call = calls.find((c) => c.url.includes('/api/v1/user/actions/runners'));
    expect(call?.url).toEndWith(
      '/api/v1/user/actions/runners/registration-token?sudo=forgejo-admin',
    );
  });

  test('user scope without an owner throws', async () => {
    const { forge } = makeForge([]);
    await expect(
      forge.issue_runner_token({ scope: 'user', runnerName: 'runner-1' }),
    ).rejects.toThrow(/user scope requires owner/);
  });

  test('a repo passed to a non-repo scope throws rather than being ignored', async () => {
    const { forge } = makeForge([]);
    await expect(
      forge.issue_runner_token({
        scope: 'org',
        owner: 'celilo',
        repo: 'celilo',
        runnerName: 'runner-1',
      }),
    ).rejects.toThrow(/does not take a repo/);
  });
});

describe('createForgejoSourceForge.registerRepo (ISS-0140)', () => {
  test('sets CELILO_PUBLISH_TOKEN secret + creates branch protection when absent', async () => {
    const { forge, calls } = makeForge([
      ok('/actions/secrets/CELILO_PUBLISH_TOKEN', {}),
      ok('/branch_protections', [], true), // GET → no existing protection
      ok('/branch_protections', {}), // POST create
    ]);

    const result = await forge.registerRepo({
      repo: 'celilo/lunacycle',
      publishToken: 'cpt-scoped-token',
    });

    expect(result).toEqual({ repo: 'celilo/lunacycle', protectedBranch: 'main' });

    // The secret PUT carries the token under `data` with token auth.
    const secretCall = calls.find((c) =>
      c.url.endsWith('/api/v1/repos/celilo/lunacycle/actions/secrets/CELILO_PUBLISH_TOKEN'),
    );
    expect(secretCall?.init?.method).toBe('PUT');
    expect(JSON.parse(secretCall?.init?.body as string)).toEqual({ data: 'cpt-scoped-token' });
    expect((secretCall?.init?.headers as Record<string, string>).Authorization).toBe(expectedAuth);

    // Branch protection CREATED (POST) since GET returned none.
    const bpPost = calls.find(
      (c) => c.url.endsWith('/branch_protections') && c.init?.method === 'POST',
    );
    expect(JSON.parse(bpPost?.init?.body as string).rule_name).toBe('main');
  });

  test('updates (PATCH) existing branch protection instead of creating', async () => {
    const { forge, calls } = makeForge([
      ok('/actions/secrets/CELILO_PUBLISH_TOKEN', {}),
      ok('/branch_protections', [{ rule_name: 'main' }], true), // GET → already protected
      ok('/branch_protections/main', {}), // PATCH update
    ]);

    await forge.registerRepo({ repo: 'celilo/lunacycle', publishToken: 't' });

    expect(
      calls.some((c) => c.url.endsWith('/branch_protections/main') && c.init?.method === 'PATCH'),
    ).toBe(true);
    expect(calls.some((c) => c.init?.method === 'POST')).toBe(false);
  });

  test('honors a custom default branch and required checks', async () => {
    const { forge, calls } = makeForge([
      ok('/actions/secrets/CELILO_PUBLISH_TOKEN', {}),
      ok('/branch_protections', [], true),
      ok('/branch_protections', {}),
    ]);

    const result = await forge.registerRepo({
      repo: 'celilo/lunacycle',
      publishToken: 't',
      defaultBranch: 'release',
      requiredChecks: ['ci', 'e2e'],
    });

    expect(result.protectedBranch).toBe('release');
    const bpPost = calls.find(
      (c) => c.url.endsWith('/branch_protections') && c.init?.method === 'POST',
    );
    const body = JSON.parse(bpPost?.init?.body as string);
    expect(body.rule_name).toBe('release');
    expect(body.enable_status_check).toBe(true);
    expect(body.status_check_contexts).toEqual(['ci', 'e2e']);
  });

  test('rejects a malformed repo path', async () => {
    const { forge } = makeForge([]);
    await expect(forge.registerRepo({ repo: 'no-slash', publishToken: 't' })).rejects.toThrow(
      /owner\/name/,
    );
  });
});
