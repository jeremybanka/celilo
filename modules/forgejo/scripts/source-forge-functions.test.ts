import { describe, expect, test } from 'bun:test';
import { createMockFetcher } from '@celilo/capabilities';
import type { MockFetchResponse } from '@celilo/capabilities';
import { createForgejoSourceForge } from './source-forge-functions';

const apiUrl = 'http://forgejo:3000';
const apiToken = 'glpat-celilo-bot-token-abc123';
const expectedAuth = `token ${apiToken}`;

function ok(match: string, body: unknown, once = false): MockFetchResponse {
  return { match, body, once };
}

function makeForge(responses: MockFetchResponse[]) {
  const { fetch, calls } = createMockFetcher(responses);
  return { forge: createForgejoSourceForge({ fetchImpl: fetch, apiUrl, apiToken }), calls };
}

describe('createForgejoSourceForge.issue_runner_token', () => {
  test('org scope GETs the org registration token with token auth (ISS-0123)', async () => {
    const { forge, calls } = makeForge([
      ok('/api/v1/orgs/celilo/actions/runners/registration-token', { token: 'REG-TOKEN' }),
    ]);

    const result = await forge.issue_runner_token({ scope: 'org', owner: 'celilo' });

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

    await forge.issue_runner_token({ owner: 'celilo' });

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
    });

    expect(result.token).toBe('R');
  });

  test('repo scope without a repo throws', async () => {
    const { forge } = makeForge([]);
    await expect(forge.issue_runner_token({ scope: 'repo', owner: 'celilo' })).rejects.toThrow(
      /repo scope requires/,
    );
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
