/**
 * @conductor/capabilities
 *
 * Shared types, utilities, and framework-owned capability implementations
 * for Conductor modules. Modules import from this package instead of
 * reaching into the Conductor backend.
 */

// Types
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

// Capability implementations
export {
  createPublicWeb,
  generateCaddyfile,
  type CaddyfileConfig,
  type RegisterRouteRequest,
  type RegisterRouteResult,
  type UploadStaticAssetsRequest,
  type UploadStaticAssetsResult,
} from './public-web';
