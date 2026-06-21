/**
 * @celilo/capabilities - source_forge capability interface
 *
 * Shape of the source-forge capability — a self-hosted git forge that can host
 * CI runners. Modules that require `source_forge` consume this interface via
 * `context.capabilities.source_forge`; the forgejo module provides it via a
 * capability factory in `modules/forgejo/scripts/source-forge-functions.ts`,
 * registered in `apps/celilo/src/hooks/capability-loader.ts`.
 *
 * v2/FORGEJO_RUNNER.md Decision 2. The forgejo-actions runner module's
 * `on_install` hook calls `issue_runner_token` to obtain a registration
 * token. Runner DEREGISTRATION on teardown is intentionally NOT here: Forgejo
 * exposes no REST/CLI path to delete a runner (only the web UI), so it belongs
 * in the runner module's own `on_uninstall` via web-UI automation — see
 * ISS-0110.
 */

/** Scope of a runner registration token / runner lookup. */
export type SourceForgeScope = 'org' | 'repo';

export interface IssueRunnerTokenRequest {
  /**
   * Registration scope. `org` (default) issues a token valid for every repo
   * in `owner`'s organization; `repo` scopes it to a single repository
   * (tighter privilege). Decided default per v2/FORGEJO_RUNNER.md: `org`,
   * so one pool serves every repo in the org (infra, lunacycle, …).
   */
  scope?: SourceForgeScope;
  /** Organization name (scope `org`) or repository owner (scope `repo`). */
  owner: string;
  /** Repository name. Required for `repo` scope; ignored for `org`. */
  repo?: string;
}

export interface IssueRunnerTokenResult {
  /**
   * The runner registration token. Treat as a secret. A forge holds one
   * rotating registration token per scope, so repeated calls return the
   * current token — the call is naturally idempotent.
   */
  token: string;
}

/**
 * Public interface exposed by the `source_forge` capability to consuming
 * modules (the forgejo-actions runner).
 */
export interface SourceForgeCapability {
  /**
   * Mint (or return the current) runner registration token for the given
   * scope. Idempotent: a forge holds one rotating registration token per
   * scope, so repeated calls return the same value until it is reset.
   */
  issue_runner_token(request: IssueRunnerTokenRequest): Promise<IssueRunnerTokenResult>;
}
