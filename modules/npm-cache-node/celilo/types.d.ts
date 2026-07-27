// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the NPM Cache Node module.
 *
 * Self-hosted npm registry as a pass-through cache. Phase 1 of openspec/changes/private-npm-registry/proposal.md ships the read-side: proxy npm registry requests to upstream (npmjs.com by default), store on disk by scope/name/version, serve subsequent hits from cache. Later phases add the security-scan daemon, write-through publish with forwarding policy, the `npm_registry` capability for downstream modules (notably the Forgejo Actions runner), peer chaining, and the validation-signal endpoint.
 *
 * Fields are derived from `variables.owns` and `variables.imports` in the
 * module manifest. Optional fields (marked with `?`) correspond to variables
 * that are neither `required: true` nor have a `default:` value.
 *
 * Emitted as a `type` alias rather than an `interface` so it satisfies the
 * `Record<string, unknown>` constraint on `defineHook<Config>`: TypeScript
 * gives type aliases an implicit index signature but withholds one from
 * interfaces (which can be declaration-merged). See v2/issues.
 */
export type NpmCacheNodeConfig = {
  // Module-owned variables (from variables.owns)
  /** Proxmox node for LXC deployment (auto-derived from container service) */
  target_node?: string;
  /** LXC template path (auto-derived from container service) */
  lxc_template?: string;
  /** Container hostname */
  hostname: string;
  /** Public hostname the cache serves on, e.g. npm.lab.example.com. Caddy terminates TLS here and reverse-proxies to the cache's port 3000. The internal-LAN hostname is derived as `npm-internal.<npm_cache_fqdn>` and registered via dns_internal so internal consumers reach the cache directly without hairpin NAT. */
  npm_cache_fqdn: string;
  /** Upstream npm registry to proxy on cache miss. Default https://registry.npmjs.org. Phase 5 allows pointing at another celilo cache node here for peer chaining. */
  upstream_registry: string;
  /** HTTP port the cache server listens on inside the LXC. Caddy reverse-proxies to this. No reason to expose externally — public_web handles 443 termination. */
  cache_port: number;
};
