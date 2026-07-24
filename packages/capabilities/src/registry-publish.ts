/**
 * @celilo/capabilities - registry_publish capability interface
 *
 * Mints + revokes per-repo, package-scoped publish tokens for celilo-registry
 * (build-bus Phase 3, ISS-0140 / openspec/changes/build-bus-poll-cd/proposal.md). The celilo-registry module
 * provides it; `source_forge.registerRepo` consumes it to obtain the token it
 * sets as a repo's `CELILO_PUBLISH_TOKEN` Actions secret.
 *
 * This is the seam that keeps Option A (registry-native scoped tokens, v1) and
 * Option B (Authentik-issued credentials, deferred — ISS-0137) interchangeable:
 * the implementation can switch without changing the `registerRepo` call site.
 */

export interface MintScopedTokenRequest {
  /**
   * Repo path on the source forge — the reconcile key (e.g. `celilo/lunacycle`).
   * Re-minting for the same repo rotates the token; the prior one is revoked.
   */
  repo: string;
  /** The single package this token may publish (e.g. `lunacycle`). */
  scope: string;
}

export interface MintScopedTokenResult {
  /**
   * The minted token. Returned ONCE — the registry keeps only its hash. The
   * caller sets it as the repo's `CELILO_PUBLISH_TOKEN` Actions secret.
   */
  token: string;
}

export interface RevokeRepoRequest {
  /** Repo path on the source forge whose tokens should be revoked. */
  repo: string;
}

/**
 * Public interface exposed by the `registry_publish` capability. Privileged:
 * the provider authenticates to celilo-registry with an admin (`*`-scoped)
 * token, so only celilo-mgr's deploy path can mint.
 */
export interface RegistryPublishCapability {
  /**
   * Mint a fresh package-scoped publish token for `repo`. Idempotent at the repo
   * level — re-running rotates the token (the prior one stops working).
   */
  mintScopedToken(request: MintScopedTokenRequest): Promise<MintScopedTokenResult>;

  /** Revoke all scoped tokens previously minted for `repo`. */
  revokeRepo(request: RevokeRepoRequest): Promise<void>;
}
