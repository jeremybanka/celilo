/**
 * Bundled copy of the celilo v1 hook contract.
 *
 * ponytail: this is a deliberate duplication. The runtime hook table lives at
 * `apps/celilo/src/manifest/contracts/v1.ts` (`V1_HOOKS`) and is NOT exported
 * from any *published* package — `@celilo/capabilities` ships only the
 * compile-time output *types*, not the runtime inputs/list. Rather than shell the
 * celilo CLI for something this small and stable, we vendor it. Ceiling: keep in
 * sync with v1.ts on any hook add/remove or input/output change; upgrade path is
 * to export a runtime hook manifest from `@celilo/capabilities` and import it.
 *
 * `purpose` lines are authored here for the developer audience; the inputs/outputs
 * mirror v1.ts exactly.
 */

export interface HookField {
  required: boolean;
}

export interface HookSignature {
  /** One-line, developer-facing description of when celilo calls this hook. */
  purpose: string;
  /** Inputs celilo supplies when calling the hook. */
  inputs: Record<string, HookField>;
  /** Outputs celilo enforces against the hook's return value. */
  outputs: Record<string, HookField>;
}

/** The v1.0 lifecycle hooks — canonical names + I/O contract (mirrors V1_HOOKS). */
export const HOOK_CONTRACT: Record<string, HookSignature> = {
  container_created: {
    purpose:
      'Runs once right after celilo provisions the container/VM, before the app is configured — earliest place to touch the fresh box.',
    inputs: {},
    outputs: {},
  },
  on_install: {
    purpose:
      'The main setup hook: runs after Ansible has installed the app, for work that needs data obtained in-process (a capability token, a cross-module value). Register with a forge, converge a config, start a service.',
    inputs: {},
    outputs: {},
  },
  on_uninstall: {
    purpose:
      'Teardown: undo what on_install did (deregister, revoke, stop) before the box is removed.',
    inputs: {},
    outputs: {},
  },
  health_check: {
    purpose:
      'Report whether the deployed module is healthy — use the `probe` primitive; return HealthCheckOutput.',
    inputs: {},
    outputs: {},
  },
  validate_config: {
    purpose:
      "Validate the module's resolved config before deploy; throw with an actionable message on bad input.",
    inputs: {},
    outputs: {},
  },
  on_backup: {
    purpose:
      "Produce a backup artifact of the module's state into backup_dir; report what was written.",
    inputs: {
      backup_dir: { required: true },
      cross_module_root: { required: false },
    },
    outputs: {
      artifact_count: { required: true },
      size_bytes: { required: true },
      schema_version: { required: true },
    },
  },
  on_backup_analyze: {
    purpose: 'Inspect an existing backup artifact (without restoring) and report its shape/size.',
    inputs: {
      artifact_path: { required: true },
    },
    outputs: {
      artifact_count: { required: true },
      size_bytes: { required: true },
      schema_version: { required: true },
    },
  },
  on_restore: {
    purpose:
      "Restore the module's state from a backup staged in restore_dir; report how many items were restored.",
    inputs: {
      restore_dir: { required: true },
      schema_version: { required: true },
      cross_module_write_root: { required: false },
    },
    outputs: {
      restored_items: { required: true },
    },
  },
  on_system_event: {
    purpose:
      'Per-host DNS lifecycle for a dns_internal provider: register/deregister one host when a system is created/destroyed. Throws on failure.',
    inputs: {
      hostname: { required: true },
      target_ip: { required: true },
      op: { required: true },
    },
    outputs: {},
  },
  reconcile_routes: {
    purpose:
      'A public_web provider re-reads the web-routes table and re-renders its config when a routes_changed event fires. Throws on failure.',
    inputs: {},
    outputs: {},
  },
  refresh_registrations: {
    purpose:
      'A dns_registrar provider periodically re-asserts every {fqdn, ip} it registered (framework-injected from the ledger); fails loudly if any record cannot be re-sent.',
    inputs: {
      registrations: { required: true },
    },
    outputs: {},
  },
  on_upstream_publish: {
    purpose:
      'Build-bus hook: react to an upstream package publish. Event fields arrive as CELILO_EVENT_* env vars (not named inputs); report success via exit code.',
    inputs: {},
    outputs: {},
  },
};

export const CONTRACT_VERSION = '1.0';
