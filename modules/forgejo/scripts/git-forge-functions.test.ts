import { describe, expect, test } from 'bun:test';
import { createMockFetcher } from '@celilo/capabilities';
import type { MockFetchResponse } from '@celilo/capabilities';
import { createForgejoGitForge } from './git-forge-functions';

const apiUrl = 'http://forgejo:3000';
const username = 'forgejo-admin';
const password = 'pw';
const expectedAuth = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;

function ok(match: string, body: unknown, once = false): MockFetchResponse {
  return { match, body, once };
}

function makeForge(responses: MockFetchResponse[]) {
  const { fetch, calls } = createMockFetcher(responses);
  return { forge: createForgejoGitForge({ fetchImpl: fetch, apiUrl, username, password }), calls };
}

describe('createForgejoGitForge.issue_runner_token', () => {
  test('org scope GETs the org registration token with Basic auth', async () => {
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

    const result = await forge.issue_runner_token({ scope: 'repo', owner: 'celilo', repo: 'infra' });

    expect(result.token).toBe('R');
  });

  test('repo scope without a repo throws', async () => {
    const { forge } = makeForge([]);
    await expect(forge.issue_runner_token({ scope: 'repo', owner: 'celilo' })).rejects.toThrow(
      /repo scope requires/,
    );
  });
});
