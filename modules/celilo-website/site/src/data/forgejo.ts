export interface ForgejoIssue {
  number: number;
  title: string;
  html_url: string;
  labels: Array<{ name: string; color: string }>;
  pull_request?: unknown;
  body?: string;
  created_at?: string;
  updated_at?: string;
}

export interface FetchIssuesResult {
  issues: ForgejoIssue[];
  error?: string;
}

export async function fetchOpenIssues(): Promise<FetchIssuesResult> {
  try {
    const response = await fetch(
      'https://git.celilo.computer/api/v1/repos/celilo/celilo/issues?state=open&limit=100',
      { headers: { Accept: 'application/json' } },
    );

    if (!response.ok) {
      return {
        issues: [],
        error: `API returned ${response.status}`,
      };
    }

    const data = await response.json();
    // Filter out PRs (they have pull_request field)
    const issues = data.filter((issue: ForgejoIssue) => !issue.pull_request);

    return { issues };
  } catch (err) {
    return {
      issues: [],
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
}
