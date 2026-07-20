/**
 * @celilo/capabilities - idp capability interface
 *
 * Shape of the identity provider capability. Modules that require `idp`
 * consume this interface via `context.capabilities.idp`; modules that
 * provide `idp` (e.g. authentik) implement the methods via a capability
 * factory registered in `apps/celilo/src/hooks/capability-loader.ts`.
 *
 * Currently the authentik module implements this in
 * `modules/authentik/scripts/idp-functions.ts` via `createIdp()`. That file
 * redeclares the same types locally today; Phase 8 of MANIFEST_V2 /
 * HOOK_API_V2 migrates it to `defineCapabilityFunction` importing the
 * canonical types from this file.
 */

export interface CreateOidcClientRequest {
  client_name: string;
  redirect_uris: string[];
  client_type?: 'public' | 'confidential';
  groups?: string[];
  scopes?: string[];
}

export interface CreateOidcClientResult {
  client_id: string;
  client_secret: string;
  provider_id: number;
  application_slug: string;
}

export interface RevokeOidcClientRequest {
  client_id: string;
}

export interface CreateUserRequest {
  username: string;
  email: string;
  password: string;
  groups?: string[];
}

export interface CreateUserResult {
  user_id: number;
  created: boolean;
}

export interface CreateTokenRequest {
  /** Username of the user the token is issued to. Must already exist. */
  username: string;
  /**
   * Stable identifier for the token, used as the API-side primary key.
   * Pass a deterministic string (e.g. `<module-id>-smoketest`) so the
   * call is idempotent — repeated invocations with the same identifier
   * return the existing token rather than minting a new one each deploy.
   */
  identifier: string;
  /** Human-readable description shown in authentik's UI. */
  description?: string;
}

export interface CreateTokenResult {
  /** The bearer token string. Treat as a secret. */
  token: string;
  /** True if a new token was minted; false if an existing token was returned. */
  created: boolean;
}

export interface ListTokensRequest {
  /** Username whose API tokens to list. Must already exist. */
  username: string;
}

/** Metadata for one API token. Never carries the bearer string. */
export interface TokenInfo {
  /** Stable identifier (API-side primary key), used to revoke. */
  identifier: string;
  /** Human-readable description. */
  description: string;
  /** True if the token has an expiry. */
  expiring: boolean;
  /** ISO expiry timestamp when `expiring`, else null. */
  expires: string | null;
}

export interface RevokeTokenRequest {
  /** Identifier of the token to revoke (as shown by `list_tokens`). */
  identifier: string;
}

export interface RevokeTokenResult {
  /** True if a token was deleted; false if none with that identifier existed. */
  revoked: boolean;
}

/**
 * Public interface exposed by the `idp` capability to consuming modules.
 */
export interface IdpCapability {
  /** Create an OIDC client. Idempotent — safe to call multiple times. */
  create_oidc_client(request: CreateOidcClientRequest): Promise<CreateOidcClientResult>;

  /** Revoke an OIDC client by ID. */
  revoke_oidc_client(request: RevokeOidcClientRequest): Promise<void>;

  /**
   * Create a user account. Idempotent: if the user already exists, adds
   * them to any missing groups and returns `{ created: false }`.
   */
  create_user(request: CreateUserRequest): Promise<CreateUserResult>;

  /**
   * Mint a long-lived bearer token for an existing user. Idempotent on
   * the `identifier` field: repeated calls with the same identifier
   * return the existing token rather than minting a new one (so a hook
   * that re-runs across deploys can read the same token back from
   * celilo's secret store rather than churning fresh ones each time).
   *
   * Use case: automation accounts that need a stable token to
   * authenticate against the deployed app's API. The consuming module
   * stores the returned `token` as a hook output, and celilo persists
   * it as an encrypted secret reachable by future hook invocations.
   */
  create_token(request: CreateTokenRequest): Promise<CreateTokenResult>;

  /**
   * List a user's API tokens (metadata only — never the bearer string,
   * which the idp only exposes at creation). Backs `celilo token list`.
   */
  list_tokens(request: ListTokensRequest): Promise<TokenInfo[]>;

  /**
   * Revoke an API token by identifier. Idempotent: revoking a token that
   * doesn't exist returns `{ revoked: false }` rather than throwing. Backs
   * `celilo token revoke`; the next publish with the revoked token is denied
   * at the registry (introspection sees it inactive).
   */
  revoke_token(request: RevokeTokenRequest): Promise<RevokeTokenResult>;
}
