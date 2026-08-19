/**
 * @celilo/capabilities - Type definitions
 *
 * Shared types used by module hook scripts and capability implementations.
 * Modules import these instead of reaching into the Celilo backend.
 */

/**
 * Logger interface provided to hook scripts.
 *
 * The four leaf methods (info/warn/error/success) cover ordinary log
 * lines. The optional step methods (beginStep/endStep/failStep) let a
 * caller mark a logical span — e.g. an auto-wrapped capability call —
 * so the display can nest sub-events visually under it. When the
 * concrete logger doesn't implement them (e.g. the capturing logger
 * used by audit/TUI), wrapWithLogging falls back to plain info-style
 * `→`/`✓` markers.
 */
export interface HookLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  success(message: string): void;
  /** Begin a logical span. Subsequent log calls nest under it visually. */
  beginStep?(name: string): void;
  /** End the current span (success). */
  endStep?(name: string): void;
  /** End the current span (failure) with an error message. */
  failStep?(name: string, error: string): void;
}

/**
 * Context passed to hook scripts
 */
/**
 * One host a module has deployed onto. A module relates to 0..N of these,
 * never a single `target_ip`. Keyed by `hostname` (unique within the module).
 * See openspec/specs/module-systems-addressing/spec.md.
 *
 *   - 0: API-only modules (e.g. namecheap — no host).
 *   - 1: the common case (technitium, homebridge, …).
 *   - N: multi-system modules (e.g. app + db).
 */
export interface DeployedSystem {
  /**
   * Stable authoring-time handle (the manifest's `requires.systems[].name`) —
   * what templates reference via `$infra:<name>.…` and the per-system key.
   */
  name: string;
  /** Runtime DNS hostname (often == name). */
  hostname: string;
  /** CIDR-stripped IPv4 — the canonical address. */
  ipv4_address: string;
  /** Network zone the host sits in; CIDR derives from this + ipv4_address. */
  zone: string;
  /** Where the system lives. */
  infrastructure: {
    type: 'machine' | 'container_service';
    /** Set for machine-pool deploys. */
    machineId?: string;
    /** Set for container_service deploys (FK to container_services). */
    serviceId?: string;
    /** Proxmox containers only. */
    vmid?: number;
  };
}

export interface HookContext {
  /** Module configuration values */
  config: Record<string, unknown>;
  /** Module secret values (decrypted) */
  secrets: Record<string, string>;
  /**
   * The 0..N systems this module has deployed onto. Always an array — there is
   * deliberately no singular convenience, so the 0/1/N reality stays visible at
   * every call site. See openspec/specs/module-systems-addressing/spec.md.
   */
  systems: DeployedSystem[];
  /** Logger for reporting progress */
  logger: HookLogger;
  /** Run in debug mode (e.g., Playwright headless: false) */
  debug: boolean;
  /** Directory for saving screenshots on failure */
  screenshotDir: string;
  /** Capability function interfaces from provider modules */
  capabilities: Record<string, unknown>;
  /** Dynamic inputs specified in manifest */
  [key: string]: unknown;
}

/**
 * Result returned from hook execution
 */
export interface HookResult {
  success: boolean;
  outputs: Record<string, unknown>;
  error?: string;
  /**
   * Every file the hook wrote to its per-run artifact directory.
   * All of them, not just the newest image: a screenshot without the
   * DOM and the observed requests is the least useful third of a
   * post-mortem.
   */
  artifactPaths?: string[];
  duration: number;
}

/**
 * Hook definition from module manifest.
 *
 * Inputs and outputs are NOT carried here — they live in the contract registry
 * (`apps/celilo/src/manifest/contracts/v1.ts`), keyed by the manifest's
 * `celilo_contract` version, and the executor resolves the signature at
 * runtime. This declaration kept `inputs`/`outputs` fields after that move; no
 * manifest set them and no code read them.
 */
export interface HookDefinition {
  /** Path to hook script relative to module directory */
  script: string;
  /** Total timeout in milliseconds (default: 60000) */
  timeout?: number;
  /** If true, hook needs interactive terminal (no FuelGauge wrapping) */
  interactive?: boolean;
}

/**
 * Supported lifecycle hook names — THE list. Adding a hook means adding it here
 * and nowhere else.
 *
 * This used to be four hand-maintained lists that each said "must stay in sync"
 * with the others, with nothing checking. They had drifted (celilo#821):
 * `reconcile_routes` was missing from the celilo-side union, so a hook that
 * demonstrably existed was rejected as unknown by half the codebase.
 *
 * Everything else now derives from this tuple, and the derivations are typed so
 * the compiler enumerates them:
 *
 *   - `apps/celilo/src/hooks/types.ts` re-exports `HookName` rather than
 *     redeclaring it.
 *   - `apps/celilo/src/manifest/contracts/v1.ts` keys its signature table by
 *     `HookName`, so a missing entry is a type error.
 *   - `apps/celilo/src/manifest/schema.ts` declares its `hooks` block
 *     `satisfies Record<HookName, …>`, so a missing key AND an unknown one are
 *     both type errors.
 *
 * `on_upstream_publish` is deliberately NOT here. It lives under
 * `manifest.hooks` but is an ARRAY of match-rule hooks dispatched by the
 * build-bus receiver daemon, not a hook `runNamedHook` can invoke. The contract
 * table and the manifest schema each name it explicitly, next to their
 * `HookName`-derived entries.
 */
export const HOOK_NAMES = [
  'container_created',
  'on_install',
  'on_uninstall',
  'on_consumer_removed',
  'health_check',
  'validate_config',
  'on_backup',
  'on_backup_analyze',
  'on_restore',
  'on_system_event',
  'reconcile_routes',
  'refresh_registrations',
  'reassert_dhcp_dns',
  'reconcile_clients',
  'list_peers',
  'reconcile_peers',
] as const;

export type HookName = (typeof HOOK_NAMES)[number];

/**
 * A registered web route (matches the web_routes DB table shape).
 *
 * `hostname` is the FQDN this route serves under — it must be one of
 * caddy's configured `hostnames`. The Caddyfile generator emits one
 * site block per hostname; routes within a hostname are ordered by
 * longest path first.
 */
export interface WebRoute {
  id: number;
  slug: string;
  moduleId: string;
  type: 'static' | 'reverse_proxy';
  path: string;
  /** FQDN this route serves under (e.g. "auth.iamtheinternet.org"). */
  hostname: string;
  targetHost: string | null;
  targetPort: number | null;
  websocket: boolean;
  contentHash: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Database operations for web route management.
 * Injected into capability implementations by the framework.
 */
export interface RouteOps {
  getRoutes(moduleId: string): WebRoute[];
  getAllRoutes(): WebRoute[];
  upsertRoute(route: {
    slug: string;
    moduleId: string;
    type: 'static' | 'reverse_proxy';
    path: string;
    hostname: string;
    targetHost?: string;
    targetPort?: number;
    websocket?: boolean;
    contentHash?: string;
  }): void;
  deleteRoute(moduleId: string, path: string): void;
  deleteRoutesBySlug(slug: string): void;
  /**
   * Delete every route owned by a given module. Used by
   * `unregister_routes()` after HOOK_API_V2 Phase 5 made it
   * argument-less. Equivalent to deleting each `(moduleId, path)`
   * pair owned by `moduleId`.
   */
  deleteRoutesByModule(moduleId: string): void;
}

/**
 * Read-only view of the web-route registry, injected into the OWN hooks of the
 * module that PROVIDES `public_web` (ISS-0035). It lets that provider reconcile
 * its running config from celilo's durable route table without touching the DB
 * (module scripts must not) and without consuming its own capability. Only the
 * provider gets this — consumers never see the full table. Exposed in the hook
 * context under `capabilities.web_routes`.
 */
export interface RouteReadView {
  /** Every registered route, across all modules. */
  getAllRoutes(): WebRoute[];
  /** Routes owned by a specific module. */
  getRoutes(moduleId: string): WebRoute[];
}
