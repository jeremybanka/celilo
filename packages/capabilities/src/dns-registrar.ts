/**
 * @celilo/capabilities - dns_registrar capability interface
 *
 * Shape of the DNS registrar capability. Modules that require
 * `dns_registrar` consume this interface via
 * `context.capabilities.dns_registrar`; modules that provide it (e.g.
 * namecheap) implement the methods via a capability factory registered
 * in `apps/celilo/src/hooks/capability-loader.ts`.
 */

import type { HookResult } from './types';

export interface RegisterHostRequest {
  /**
   * Fully-qualified domain name to point at `ip`. The capability
   * resolves the parent domain by longest-suffix match against its
   * `domains`; everything to the left becomes the host label sent to
   * the underlying DDNS API.
   *
   * Examples (with domains = ["example.net", "celilo.computer"]):
   *   "www.example.net"     → domain=example.net,    host=www
   *   "example.net"         → domain=example.net,    host=@
   *   "celilo.computer"       → domain=celilo.computer,  host=@
   *   "static.celilo.computer"→ domain=celilo.computer,  host=static
   *
   * An FQDN that doesn't match any managed domain throws
   * `MissingProviderInputError(<registrar>, "managed_domain", <fqdn>)`,
   * triggering the cross-module ensure interview to add the domain.
   * See apps/celilo/designs/DNS_REGISTRAR_MULTI_DOMAIN.md.
   */
  fqdn: string;
  /**
   * IP address to set. If omitted, the underlying provider uses the
   * source IP of the DDNS request (Namecheap-style auto-detection).
   */
  ip?: string;
}

/**
 * Public interface exposed by the `dns_registrar` capability to
 * consuming modules.
 */
export interface DnsRegistrarCapability {
  /**
   * Register or update an A record for the given FQDN. Domain is
   * resolved from the registrar's `domains` list — callers don't
   * pass it explicitly. See `RegisterHostRequest` for examples.
   */
  registerHost(request: RegisterHostRequest): Promise<HookResult>;
}
