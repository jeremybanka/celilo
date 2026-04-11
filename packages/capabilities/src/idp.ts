/**
 * @conductor/capabilities - idp capability interface
 *
 * Shape of the identity provider capability. Modules that require `idp`
 * consume this interface via `context.capabilities.idp`; modules that
 * provide `idp` (e.g. authentik) implement the methods via a capability
 * factory registered in `apps/conductor/src/hooks/capability-loader.ts`.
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
}
