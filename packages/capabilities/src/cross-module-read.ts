/**
 * @celilo/capabilities — `cross_module_read` privilege
 *
 * A framework-granted PRIVILEGE (not a module-provided capability). A
 * module that declares `cross_module_read` in its `requires.capabilities`
 * is asking permission to read OTHER modules' on-disk state during its
 * hooks. The framework gates this with an allow-list (currently only
 * `celilo-mgmt`) — see the allow-list validator in
 * `apps/celilo/src/manifest/validate-privileges.ts`.
 *
 * The shape here is intentionally a marker, not a function pack: the
 * privilege is delivered at hook-invocation time as a `cross_module_root`
 * input on the v1.0 contract's `on_backup`/`on_restore` signatures, not
 * as methods on `context.capabilities`. Today's backup-pipeline call
 * sites don't load `context.capabilities` at all, so the registry entry
 * is purely a manifest-validation gate.
 *
 * Why the registry entry exists at all: it keeps the privilege declaration
 * inside the same manifest field (`requires.capabilities`) that operators
 * already read to understand a module's permissions, instead of inventing
 * a separate `privileges:` array.
 */

export interface CrossModuleReadCapability {
  /**
   * Discriminator. The presence of this property in a future
   * `context.capabilities.cross_module_read` lookup would signal that
   * the framework granted the privilege. Today nothing reads this; the
   * `cross_module_root` hook input is what carries the live data.
   */
  readonly granted: true;
}
