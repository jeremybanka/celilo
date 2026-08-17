/**
 * @celilo/capabilities - source_forge capability interface
 *
 * Shape of the source-forge capability — a self-hosted git forge that can host
 * CI runners. Modules that require `source_forge` consume this interface via
 * `context.capabilities.source_forge`; the forgejo module provides it via a
 * capability factory in `modules/forgejo/scripts/source-forge-functions.ts`,
 * registered in `apps/celilo/src/hooks/capability-loader.ts`.
 *
 * openspec/specs/forgejo-runner/spec.md Decision 2. The forgejo-actions runner module's
 * `on_install` hook calls `issue_runner_token` to obtain a registration token.
 *
 * Runner DEREGISTRATION is still not here, but NOT for the reason previously
 * documented: Forgejo 15 does expose `DELETE /{scope}/actions/runners/{id}` at
 * all four scopes, so the "web UI only" claim that justified deferring it was
 * simply wrong. Implementing `revoke_runner` is tracked in celilo#631.
 */

/**
 * Scope of a runner registration token / runner lookup.
 *
 * These are Forgejo's four registration levels, and they form a tree, not a
 * ladder: a runner is visible to a repo only from that repo's own scope, its
 * OWNER's scope, or `instance`. Crucially `org` and `user` are SIBLINGS — an
 * org-scoped runner is invisible to a user-namespace repo and vice versa,
 * because a user is not "above" an org. Only `instance` covers both.
 *
 * That sibling relationship is the whole of celilo#627: a runner scoped to the
 * `celilo` org could never claim jobs in `forgejo-admin/*`, and the run simply
 * sat in `waiting` forever with no error anywhere.
 */
export type SourceForgeScope = 'instance' | 'org' | 'user' | 'repo';

export interface IssueRunnerTokenRequest {
  /**
   * Registration scope. `org` (the default, kept for backward compatibility)
   * issues a token valid for every repo in `owner`'s organization. `user`
   * covers every repo owned by the user `owner`. `repo` scopes to a single
   * repository (tightest privilege). `instance` covers EVERY repo on the
   * forge, at every owner — the only scope that spans orgs and users.
   *
   * Widening beyond `org` is a deliberate security decision, not a default:
   * see openspec/specs/forgejo-runner/spec.md, which specifies `org` as
   * "least-privilege beyond global".
   */
  scope?: SourceForgeScope;
  /**
   * Organization name (`org`), user login (`user`), or repository owner
   * (`repo`). Required for all three. MUST be omitted for `instance`, which
   * has no owner — passing one is rejected rather than ignored, so a caller
   * that believes it is scoping to an owner never silently gets the whole
   * forge.
   */
  owner?: string;
  /** Repository name. Required for `repo` scope; rejected for every other. */
  repo?: string;
  /**
   * The name the caller will register its runner under — the `--name` it passes
   * to `forgejo-runner register`.
   *
   * Required, and it is the ONLY thing that makes a runner attributable
   * (openspec/changes/consumer-removal-cleanup, D2/D10). The token itself is
   * per-SCOPE and rotating, so two consumers registering at the same scope share
   * it; the forge then sees two runners and no record of which module either
   * belongs to. Recording the name at the moment the token is issued is what
   * lets the forge deregister exactly one of them when its module is removed —
   * without it, `on_consumer_removed` can only see runners it cannot tell apart.
   *
   * (celilo#632 will move registration to Forgejo 15's `POST .../actions/runners`,
   * which returns a revocable runner id directly and makes this unnecessary.)
   */
  runnerName: string;
}

/** The scopes a runner module may be configured with, for runtime validation. */
const SOURCE_FORGE_SCOPES: readonly SourceForgeScope[] = ['instance', 'org', 'user', 'repo'];

/**
 * Turn a runner module's scope configuration into a validated
 * `IssueRunnerTokenRequest`.
 *
 * This lives here rather than in either runner module because `forgejo-runner`
 * and `forgejo-builder` configure registration identically and have already
 * drifted once; a scope rule enforced in one and not the other is a runner that
 * registers at the wrong level, which fails as an eternally-`waiting` job
 * rather than an error (celilo#627).
 *
 * Module config is operator-supplied data crossing into the system, so it is
 * validated at the boundary (Rule 3.7) — the manifest `pattern` constrains the
 * shape of each field, but only this can enforce the relationships BETWEEN
 * them (owner required here, forbidden there).
 */
export function buildRunnerTokenRequest(input: {
  /** Raw `runner_scope` from module config. */
  scope: string;
  /** Raw `runner_owner`; empty string is treated as absent. */
  owner?: string;
  /** Raw `runner_repo`; empty string is treated as absent. */
  repo?: string;
  /** Raw `runner_name` — the `--name` the runner will register under. */
  runnerName: string;
}): IssueRunnerTokenRequest {
  const scope = input.scope as SourceForgeScope;
  if (!SOURCE_FORGE_SCOPES.includes(scope)) {
    throw new Error(
      `runner_scope must be one of ${SOURCE_FORGE_SCOPES.join(', ')} — got "${input.scope}"`,
    );
  }

  // Treat "" as absent: manifest defaults supply empty strings for fields that
  // only some scopes use, and an empty owner must not read as a real one.
  const owner = input.owner?.trim() || undefined;
  const repo = input.repo?.trim() || undefined;

  // An unnamed runner is an unattributable one. Refusing here rather than
  // sending an empty name is deliberate: the failure would otherwise surface
  // only at removal time, as a runner nobody can deregister.
  const runnerName = input.runnerName?.trim();
  if (!runnerName) {
    throw new Error(
      "runner_name is required: it is what the forge records as this runner's owner, and without it the registration can never be withdrawn when the module is removed",
    );
  }

  if (scope === 'instance') {
    if (owner) {
      throw new Error(
        `runner_scope 'instance' covers every repo on the forge and takes no runner_owner (got "${owner}") — set runner_scope to 'org' or 'user' to scope to "${owner}"`,
      );
    }
    if (repo) {
      throw new Error(`runner_scope 'instance' takes no runner_repo (got "${repo}")`);
    }
    return { scope, runnerName };
  }

  if (!owner) {
    throw new Error(`runner_scope '${scope}' requires runner_owner`);
  }

  if (scope === 'repo') {
    if (!repo) {
      throw new Error("runner_scope 'repo' requires runner_repo");
    }
    return { scope, owner, repo, runnerName };
  }

  if (repo) {
    throw new Error(
      `runner_scope '${scope}' takes no runner_repo (got "${repo}") — use runner_scope 'repo' to scope to a single repository`,
    );
  }
  return { scope, owner, runnerName };
}

/** Human-readable description of what a request will cover, for hook logs. */
export function describeRunnerScope(request: IssueRunnerTokenRequest): string {
  switch (request.scope ?? 'org') {
    case 'instance':
      return 'the whole forge (every repo, every owner)';
    case 'user':
      return `every repo owned by user '${request.owner}'`;
    case 'repo':
      return `the single repo '${request.owner}/${request.repo}'`;
    default:
      return `every repo in org '${request.owner}'`;
  }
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
 * Register an app's repo with the forge so its CI can publish to celilo-registry
 * (build-bus Phase 3, ISS-0140 / openspec/changes/build-bus-poll-cd/proposal.md). The app declares the static
 * facts in its manifest `source_forge:` block; a deploy hook reads them and makes
 * this call. celilo does NOT commit anything to the repo — the app owns its own
 * `.forgejo/workflows`; `registerRepo` only sets the secret + repo settings.
 */
export interface RegisterRepoRequest {
  /** Repo path on the forge, `owner/name` (e.g. `celilo/lunacycle`). */
  repo: string;
  /**
   * The package-scoped publish token to set as the repo's `CELILO_PUBLISH_TOKEN`
   * Forgejo Actions secret (minted via the `registry_publish` capability).
   */
  publishToken: string;
  /** Default branch to protect. Defaults to `main`. */
  defaultBranch?: string;
  /**
   * Status-check contexts CI must pass before merge (branch protection). Empty
   * (default) protects the branch without pinning specific check names.
   */
  requiredChecks?: string[];
}

export interface RegisterRepoResult {
  /** The repo that was configured. */
  repo: string;
  /** The branch that branch-protection was applied to. */
  protectedBranch: string;
}

/**
 * Public interface exposed by the `source_forge` capability to consuming
 * modules (the forgejo-actions runner; build-bus app modules).
 */
export interface SourceForgeCapability {
  /**
   * Mint (or return the current) runner registration token for the given
   * scope. Idempotent: a forge holds one rotating registration token per
   * scope, so repeated calls return the same value until it is reset.
   */
  issue_runner_token(request: IssueRunnerTokenRequest): Promise<IssueRunnerTokenResult>;

  /**
   * Configure a repo for celilo CI publishing: set its `CELILO_PUBLISH_TOKEN`
   * Actions secret + apply standard repo settings (branch protection). Idempotent
   * — the secret is upserted and branch protection is created-or-updated, so
   * re-running (e.g. on token rotation) reconciles cleanly.
   */
  registerRepo(request: RegisterRepoRequest): Promise<RegisterRepoResult>;
}
