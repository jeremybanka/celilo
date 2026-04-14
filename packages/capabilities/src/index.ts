/**
 * @celilo/capabilities
 *
 * Shared types, utilities, and framework-owned capability implementations
 * for Conductor modules. Modules import from this package instead of
 * reaching into the Conductor backend.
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
export { shellEscape, shellEscapeArray } from './utils';
export { wrapWithLogging } from './logging';

// Capability registry
export type {
  CapabilityRegistry,
  ResolveCapabilities,
  ResolvePartialCapabilities,
  KnownCapabilityName,
} from './capability-registry';
export { KNOWN_CAPABILITY_NAMES } from './capability-registry';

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
  CONDUCTOR_HOOK_BRAND,
} from './define-hook';
export type {
  HookDefinition as DefineHookDefinition,
  TypedHookContext,
  CompiledHook,
} from './define-hook';
export {
  defineCapabilityFunction,
  isCompiledCapabilityFactory,
  CONDUCTOR_CAPABILITY_FACTORY_BRAND,
} from './define-capability-function';
export type {
  CapabilityFactoryContext,
  CapabilityFunctionDefinition,
  CompiledCapabilityFactory,
} from './define-capability-function';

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
