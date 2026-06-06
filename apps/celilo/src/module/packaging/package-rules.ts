/**
 * Canonical rule for which `node_modules` paths a module package bundles —
 * the single source of truth for module packaging (ISS-0046).
 *
 * Two packagers must agree on this:
 *   - apps/celilo/src/module/packaging/build.ts (`celilo package` / publish)
 *   - packages/registry-server/src/bootstrap.ts (the e2e registry-sim's
 *     on-demand packager — what the e2e actually serves)
 *
 * They can't share this at RUNTIME: the registry-server ships in a standalone
 * Docker image with no `@celilo/*` deps, so it carries its own structural copy
 * of the rule. Lockstep is instead enforced by a test
 * (packages/registry-server/src/bootstrap-packaging.test.ts) that asserts the
 * registry-server's packaging output conforms to THIS function — so a drift in
 * either copy fails CI rather than shipping a broken `.netapp`.
 *
 * The rule itself: `scripts/node_modules` is the module's hook runtime, bundled
 * in full (minus `.bin` symlink shims) so hooks resolve their third-party deps
 * (tldts, drizzle-orm, …) on a target with no reachable registry; any OTHER
 * `node_modules` ships only `@celilo/capabilities` — the authored-against SDK.
 */

/**
 * Whether a module-relative path that contains a `node_modules` segment should
 * be INCLUDED in the package. Paths without a `node_modules` segment are not
 * this function's concern — it returns `true` for them (the caller applies its
 * own non-node_modules exclusions).
 */
export function includeNodeModulesPath(relPath: string): boolean {
  const segments = relPath.split('/');
  const nmIdx = segments.indexOf('node_modules');
  if (nmIdx < 0) return true;

  // scripts/node_modules: the hook runtime closure — bundle everything but .bin.
  if (nmIdx >= 1 && segments[nmIdx - 1] === 'scripts') {
    return segments[nmIdx + 1] !== '.bin';
  }

  // Other node_modules: ship only @celilo/capabilities.
  if (nmIdx + 1 >= segments.length) return true; // node_modules dir itself
  if (segments[nmIdx + 1] !== '@celilo') return false;
  if (nmIdx + 2 >= segments.length) return true; // node_modules/@celilo dir itself
  return segments[nmIdx + 2] === 'capabilities';
}
