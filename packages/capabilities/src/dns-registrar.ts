/**
 * @conductor/capabilities - dns_registrar capability interface
 *
 * Shape of the DNS registrar capability. Modules that require
 * `dns_registrar` consume this interface via
 * `context.capabilities.dns_registrar`; modules that provide it (e.g.
 * namecheap) implement the methods via a capability factory registered in
 * `apps/conductor/src/hooks/capability-loader.ts`.
 *
 * Note: the current runtime shape is historically awkward. The namecheap
 * module's `scripts/register-host.ts` is a hook-style script (takes a
 * HookContext-like object, returns HookResult), and the capability-loader
 * wraps it into a `{ registerHost }` callable on the fly. This interface
 * documents the CURRENT wrapped shape. Phase 8 of HOOK_API_V2 migrates
 * namecheap to `defineCapabilityFunction`, at which point the interface
 * may be revisited to match whatever shape makes sense then.
 */

import type { HookResult } from './types';

export interface RegisterHostRequest {
  /** Subdomain to register (e.g. "www", "@" for apex) */
  host: string;
  /**
   * IP address to set. If omitted, the underlying provider uses the source
   * IP of the DDNS request (Namecheap-style auto-detection).
   */
  ip?: string;
}

/**
 * Public interface exposed by the `dns_registrar` capability to consuming
 * modules.
 */
export interface DnsRegistrarCapability {
  /**
   * Register or update an A record for the given host under the module's
   * configured primary domain.
   *
   * The current implementation returns the raw `HookResult` shape because
   * namecheap's `register-host.ts` is a hook script wrapped by the
   * capability-loader. A future refactor will change this to return a
   * richer, typed result.
   */
  registerHost(request: RegisterHostRequest): Promise<HookResult>;
}
