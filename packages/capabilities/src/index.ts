/**
 * @celilo/capabilities
 *
 * Shared types, utilities, and framework-owned capability implementations
 * for Celilo modules. Modules import from this package instead of
 * reaching into the Celilo backend.
 */

// Core types
export type {
  HookContext,
  HookLogger,
  HookResult,
  HookDefinition,
  HookName,
  WebRoute,
  RouteOps,
} from './types';

// Utilities
export {
  isHostnameInAnyDomain,
  resolveDomain,
  shellEscape,
  shellEscapeArray,
  subdomainOf,
} from './utils';
export { wrapWithLogging } from './logging';

// Re-export the active-display singleton from @celilo/cli-display so
// module code (capability functions, hook scripts) can route output
// through the parent celilo's ProgressDisplay. Hooks run in-process
// via dynamic import; without this hand-off, any direct write to
// stdout/stderr from module code leaks raw to the user's terminal.
export { getActiveDisplay, setActiveDisplay } from '@celilo/cli-display';
export type { ProgressDisplay } from '@celilo/cli-display';

// Structured errors capability implementations throw to signal that
// another module's config is missing a value the consumer needs.
export {
  MissingProviderInputError,
  isMissingProviderInputError,
} from './errors';
export type { MissingProviderInputErrorOptions } from './errors';

// Capability registry
export type {
  CapabilityRegistry,
  ResolveCapabilities,
  ResolvePartialCapabilities,
  KnownCapabilityName,
} from './capability-registry';
export { KNOWN_CAPABILITY_NAMES } from './capability-registry';

// Capability ABI contract versions — loaded into manifests, checked at
// publish time and audit time. See CELILO_UPDATE D4.
export {
  CAPABILITY_CONTRACT_VERSIONS,
  compareConsumerToProvider,
  compareProviderToRuntime,
  parseContractVersion,
} from './capability-contract';
export type {
  CapabilityContractVersion,
  CompatibilityResult,
} from './capability-contract';

// Hook contract output types — see HOOK_API_V2 D7 / Phase 7
export type {
  ContractV1HookOutputs,
  BackupHookOutput,
  RestoreHookOutput,
  HealthCheckItem,
  HealthCheckOutput,
  SecretCapturingHookOutput,
  HookOutput,
} from './contracts';

// Capability interfaces — the shapes that consuming modules see via
// `context.capabilities.<name>`, and the shapes that provider modules
// must implement via their factory function.
export type { PublicWebCapability } from './public-web';
export type {
  IdpCapability,
  CreateOidcClientRequest,
  CreateOidcClientResult,
  RevokeOidcClientRequest,
  CreateUserRequest,
  CreateUserResult,
} from './idp';
export type { DnsRegistrarCapability, RegisterHostRequest } from './dns-registrar';
export type {
  FirewallCapability,
  ExposeServiceRequest,
  ExposeServiceResult,
  UnexposeServiceRequest,
  ExposedService,
  Protocol,
  PortOrRange,
} from './firewall';
export type { DhcpServerCapability } from './dhcp-server';
export type { DnsInternalCapability, DnsRecordRequest } from './dns-internal';

// Authoring helpers — `defineHook` for consumers, `defineCapabilityFunction`
// for providers. Both brand their output so the runtime can distinguish
// new-style from legacy implementations.
export {
  defineHook,
  isCompiledHook,
  CELILO_HOOK_BRAND,
} from './define-hook';
export type {
  HookDefinition as DefineHookDefinition,
  TypedHookContext,
  CompiledHook,
} from './define-hook';
export {
  defineCapabilityFunction,
  isCompiledCapabilityFactory,
  CELILO_CAPABILITY_FACTORY_BRAND,
} from './define-capability-function';
export type {
  CapabilityFactoryContext,
  CapabilityFunctionDefinition,
  CompiledCapabilityFactory,
} from './define-capability-function';

// Testing helpers — small dependency-injection seams (Runner / Fetcher)
// and mocks for unit-testing hook scripts without shell/HTTP side effects.
export {
  execRunner,
  createMockRunner,
  createMockFetcher,
  createSilentLogger,
} from './testing';
export type {
  Runner,
  RunResult,
  RunOptions,
  Fetcher,
  MockRunner,
  MockRunnerCall,
  MockRunnerResponse,
  MockFetcher,
  MockFetchCall,
  MockFetchResponse,
  CapturingLogger,
  LoggerMessage,
} from './testing';

// Framework-owned capability implementations (kept as named exports so
// the capability-loader can construct them during hook invocation).
export {
  createPublicWeb,
  generateCaddyfile,
  generateClientConfigJs,
  validatePublishStaticSiteRequest,
  validateRegisterReverseProxyRequest,
  type CaddyfileConfig,
  type ClientConfig,
  type PublishStaticSiteRequest,
  type PublishStaticSiteResult,
  type RegisterReverseProxyRequest,
  type RegisterReverseProxyResult,
  type RegisterRouteRequest,
  type RegisterRouteResult,
  type UploadStaticAssetsRequest,
  type UploadStaticAssetsResult,
} from './public-web';
