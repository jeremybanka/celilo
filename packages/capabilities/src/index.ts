/**
 * @celilo/capabilities
 *
 * Shared types, utilities, and framework-owned capability implementations
 * for Celilo modules. Modules import from this package instead of
 * reaching into the Celilo backend.
 */

// Core types
export type {
  DeployedSystem,
  HookContext,
  HookLogger,
  HookResult,
  HookDefinition,
  HookName,
  WebRoute,
  RouteOps,
  RouteReadView,
} from './types';

// The one hook-name list (celilo#821). A VALUE export, not a type — callers
// need to enumerate it at runtime.
export { HOOK_NAMES } from './types';

// Utilities
export {
  companionHostname,
  isHostnameInAnyDomain,
  resolveDomain,
  shellEscape,
  shellEscapeArray,
  subdomainOf,
} from './utils';
export { wrapWithLogging } from './logging';

// Remote-ops primitives — the SSH seam (openspec/changes/unified-management-no-ssh/proposal.md). Module
// hooks reach a remote box through these, never a hand-built ssh string.
export {
  remoteExec,
  probe,
  serviceCtl,
  runAppCommand,
  runAppCommandWithSecret,
  streamBackup,
  streamRestore,
  fetchFile,
  pushFile,
  waitFor,
  applyRenderedConfig,
  installAuthorizedKey,
  tailLog,
  grepLog,
} from './remote';
export type {
  ProbeCheck,
  ProbeResult,
  RemoteTarget,
  ServiceAction,
  WaitForOptions,
  ApplyRenderedConfigOptions,
  LogQuery,
} from './remote';

// Structured errors capability implementations throw to signal that
// another module's config is missing a value the consumer needs.
export {
  MissingProviderInputError,
  isMissingProviderInputError,
} from './errors';
export type { MissingProviderInputErrorOptions } from './errors';

// The provisioned browser runtime and the module artifact directory.
// Plain functions, NOT capabilities — an event-bus subscriber has no hook
// context to carry them on (openspec/changes/managed-browser-runtime D2).
// Deliberately absent from CapabilityRegistry / KNOWN_CAPABILITY_NAMES.
export {
  BROWSER_DESCRIPTOR_PATH,
  BROWSER_EXECUTABLE_PATH,
  BROWSER_ROOT,
  BrowserUnavailableError,
  moduleArtifactDir,
  nodeBrowserFilesystem,
  resolveBrowser,
} from './browser';
export type {
  BrowserFilesystem,
  BrowserUnavailableReason,
  ProvisionedBrowser,
} from './browser';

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
export {
  validatePublishExternalSiteRequest,
  type ExternalWebCapability,
  type ExternalWebValidationResult,
  type PublishExternalSiteRequest,
  type PublishExternalSiteResult,
} from './external-web';
export type {
  IdpCapability,
  CreateOidcClientRequest,
  CreateOidcClientResult,
  RevokeOidcClientRequest,
  CreateUserRequest,
  CreateUserResult,
  CreateTokenRequest,
  CreateTokenResult,
  ListTokensRequest,
  TokenInfo,
  RevokeTokenRequest,
  RevokeTokenResult,
} from './idp';
export type {
  SourceForgeCapability,
  SourceForgeScope,
  IssueRunnerTokenRequest,
  IssueRunnerTokenResult,
  RegisterRepoRequest,
  RegisterRepoResult,
} from './source-forge';
export { buildRunnerTokenRequest, describeRunnerScope } from './source-forge';
export type {
  RegistryPublishCapability,
  MintScopedTokenRequest,
  MintScopedTokenResult,
  RevokeRepoRequest,
} from './registry-publish';
export type {
  DnsRegistration,
  DnsRegistrarCapability,
  RefreshRegistrationsInputs,
  RegisterHostRequest,
} from './dns-registrar';
export type {
  FirewallCapability,
  ExposeServiceRequest,
  ExposeServiceResult,
  ExposedService,
  Protocol,
  PortOrRange,
  PortForward,
  PortForwardStore,
  PortForwardTarget,
  FirewallProviderView,
  TrustedSource,
  TrustedSourceStore,
  TrustedSourceCapableFirewall,
  RegisterTrustedSourceRequest,
} from './firewall';
export { supportsTrustedSources, requireTrustedSources } from './firewall';
export type { DhcpServerCapability } from './dhcp-server';
export type {
  DnsInternalCapability,
  DnsRecordRequest,
  ViewOverride,
} from './dns-internal';
export { registrableDomain } from './dns-internal';
export { isInSubnet } from './subnet';
export type {
  PrivateWebCapability,
  PrivateWebValidationResult,
} from './private-web';
export { validateRegisterPrivateProxyRequest } from './private-web';
export type {
  ControlPlaneVpnCapability,
  ControlPlaneVpnEndpoint,
  RegisterClientRequest,
  RegisterClientResult,
  RegisteredClient,
  RevokeClientRequest,
  RevokeClientResult,
} from './control-plane-vpn';
export type {
  NotificationCapability,
  SendNotificationRequest,
  SendNotificationResult,
  InboundMessage,
  ReceiveResult,
} from './notification';
export type { CrossModuleReadCapability } from './cross-module-read';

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

// The one interface/address classifier, shared by the backend and every
// firewall provider module (openspec: firewall-interface-classification §4).
export {
  classifyInterfaces,
  defaultRouteFinding,
  externalEdge,
  isPubliclyRoutable,
  parseIpv4,
  subnetContains,
} from './interface-classification';
export type {
  ClassificationFinding,
  ExternalEdge,
  InterfaceAddress,
  InterfaceClassification,
  InterfaceRole,
  ZoneDeclaration,
} from './interface-classification';
