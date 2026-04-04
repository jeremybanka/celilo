# Backup and Data Management System

## Context

Conductor manages home lab modules deployed to containers and machines via Terraform and Ansible. Each module has application data that lives on remote infrastructure -- PostgreSQL databases, Docker volumes, configuration directories, etc. Currently there is no mechanism to back up this data, export system state, or recover from disaster.

The product requirements identify this need as FR-2.8 (export/import module configs) and FR-7.5 (export system state for backup/DR). The security model design already notes that "database backups contain encrypted secrets" and the "master key must be backed up separately." Early DSL specifications included `on_backup` and `on_restore` hooks but they were deferred.

A home lab backup system differs from enterprise backup: the operator is a single person, data volumes are small (gigabytes, not terabytes), reliability matters more than throughput, and simplicity matters more than feature richness.

## User's Vision

- Register a cloud storage destination (S3, GCS, or similar) where backups are shipped to
- Modules declare where their data lives, how often it should be backed up, and how long backups should be retained
- `conductor backup create` takes backups (all due modules or a specific one)
- `conductor backup list` shows available backups with metadata
- `conductor backup restore` restores from a backup, applying any necessary migrations
- Retention policies are enforced automatically when new backups are created
- After restoring an older backup, the system detects and applies any migrations the data needs to be current

## Design Decisions

### DD-1: Storage Backends as a Separate Concept

Container services provision compute infrastructure. Storage backends store backup archives. These are fundamentally different concerns with different APIs, credentials, and lifecycle.

**Decision:** Create a new `backupStorages` table and `conductor storage` command group. This follows the same registration pattern as `conductor service add proxmox` but for storage providers.

**Phase 1 providers:**
- **Local filesystem** -- for testing and NAS-mounted paths
- **S3-compatible** -- covers AWS S3, MinIO, Backblaze B2, Wasabi, and GCS (via S3-compatible interface)

### DD-2: Hooks for Module Data Backup

Like health checks, backup and restore are best handled by hook scripts rather than declarative path lists:

- A PostgreSQL module needs `pg_dump`, not a file copy
- A Docker Compose module needs `docker compose exec` to dump data
- Some modules need to quiesce writes before backup
- Modules know their own data layout better than Conductor does

**Decision:** Add `on_backup` and `on_restore` hooks to the manifest hook system. The manifest declares metadata (schedule, retention, estimated size), but the actual backup/restore logic lives in hook scripts.

The `on_backup` hook receives a temporary directory path and must write backup artifacts there. Conductor then archives, encrypts, and uploads the result. The `on_restore` hook receives a directory containing the extracted artifacts.

### DD-3: Per-Module Backups with System State

**Decision:** Backups are always per-module. A "full backup" is the system state snapshot (Conductor database) plus all module backups taken together. This allows restoring individual modules independently without an all-or-nothing approach.

`conductor backup create` without arguments backs up the system state plus all modules that are due per their schedule. With a module ID argument, it backs up just that module.

### DD-4: Migrations Are a Module Concern

Modules evolve. After restoring a backup from an older schema version, the data may need migrations applied. However, the module version (1.0.0 → 2.0.0) and the data schema version are separate concerns — a module could ship a new version with no DB changes, or a patch release with a major schema migration.

**Decision:** Conductor does not manage migrations. Instead:
- The `on_backup` hook can optionally output a `schema_version` string that describes the data's migration level
- This `schema_version` is stored in the backup metadata and shown in `conductor backup list`
- On restore, Conductor passes the `schema_version` from the backup to the `on_restore` hook
- The module's `on_restore` hook is responsible for detecting what migrations are needed and applying them

This keeps Conductor's role simple (orchestrate backup/restore, store metadata) and leaves data-specific logic where it belongs — in the module.

### DD-5: Encrypt Backups with the Master Key

Backup archives contain module data that may include sensitive information (database dumps with credentials, config files with API keys).

**Decision:** All backup archives are encrypted using AES-256-GCM with the existing master key before upload. A streaming variant of the encryption functions handles large files without loading them entirely into memory. The master key must be backed up separately (already documented in the security model).

### DD-6: Schedule Metadata, CLI-Triggered Execution

Conductor is a CLI tool, not a daemon. It should not run a scheduler.

**Decision:** Modules declare their preferred backup schedule in the manifest (`hourly`, `daily`, `weekly`, `monthly`, `manual`). The `backup create` command checks each module's declared schedule against its last backup timestamp and only backs up modules that are due. The user sets up their own system cron:

```
0 2 * * * cd /path/to/infra && ./conductor backup create --no-interactive 2>&1 >> /var/log/conductor-backup.log
```

Passing `--force` overrides the schedule check and backs up immediately.

### DD-7: Restore Workflow with Safety Checks

**Decision:** Restore follows this sequence:
1. Validate the backup exists and can be decrypted
2. Show the user what will be restored (module, version, timestamp, size, schema_version if present)
3. Confirm (interactive) or require `--yes` flag
4. Download and decrypt the archive
5. Execute the `on_restore` hook with the extracted data and `schema_version` metadata
6. Run health check to verify the restore succeeded

The `on_restore` hook is responsible for stopping/starting services and applying any necessary data migrations, since only the module author knows the correct procedure.

## Manifest Schema Extensions

### Backup Section

```yaml
# New top-level section in manifest.yml
backup:
  schedule: daily            # hourly | daily | weekly | monthly | manual
  retention:
    count: 7                 # Keep last N backups
    max_age_days: 30         # Delete backups older than this
  estimated_size_mb: 500     # Hint for storage planning (not enforced)
```

### New Hook Definitions

```yaml
hooks:
  on_backup:
    script: ./scripts/backup.ts
    timeout: 300000          # 5 minutes
    inputs:
      - backup_dir           # Conductor provides: temp directory to write artifacts
    outputs:
      - artifact_count       # Number of files written
      - size_bytes           # Total size of backup artifacts
      - schema_version       # Optional: data schema version (e.g. DB migration level)

  on_restore:
    script: ./scripts/restore.ts
    timeout: 300000
    inputs:
      - restore_dir          # Directory containing extracted artifacts
      - schema_version       # Schema version from backup metadata (if provided by on_backup)
    outputs:
      - restored_items       # Description of what was restored
```

### Example: Authentik Backup Hook

```typescript
// modules/authentik/scripts/backup.ts
import type { HookContext, HookResult } from '@conductor/capabilities';
import { execSync } from 'node:child_process';

export default async function onBackup(context: HookContext): Promise<HookResult> {
  const { config, logger, inputs } = context;
  const backupDir = inputs.backup_dir;
  const host = config.container_ip;
  const user = config.ansible_user ?? 'root';

  // Dump PostgreSQL database
  logger.info('Dumping PostgreSQL database...');
  execSync(
    `ssh ${user}@${host} "docker compose -f /opt/authentik/docker-compose.yml exec -T postgresql pg_dump -U authentik authentik" > ${backupDir}/authentik.sql`
  );

  // Copy critical config files
  logger.info('Backing up configuration...');
  execSync(`scp ${user}@${host}:/opt/authentik/.env ${backupDir}/env.bak`);
  execSync(`scp ${user}@${host}:/opt/authentik/docker-compose.yml ${backupDir}/docker-compose.yml.bak`);

  return {
    success: true,
    outputs: {
      artifact_count: '3',
      size_bytes: String(/* calculate total */),
    },
  };
}
```

## Database Schema

### backupStorages Table

```typescript
export const backupStorages = sqliteTable('backup_storages', {
  id: text('id').primaryKey(),                           // UUID
  storageId: text('storage_id').notNull().unique(),      // kebab-case user-facing ID
  name: text('name').notNull(),
  providerName: text('provider_name')
    .$type<'local' | 's3'>()
    .notNull(),
  credentialsEncrypted: text('credentials_encrypted')    // Encrypted JSON blob
    .notNull(),
  providerConfig: text('provider_config', { mode: 'json' })
    .$type<Record<string, unknown>>()
    .notNull(),
  verified: integer('verified', { mode: 'boolean' }).notNull().default(false),
  verifiedAt: integer('verified_at', { mode: 'timestamp' }),
  verificationError: text('verification_error'),
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull().default(sql`(unixepoch())`),
});
```

**Credential shapes by provider:**

- **local:** `{ path: "/mnt/nas/backups" }`
- **s3:** `{ bucket: "homelab-backups", region: "us-west-2", endpoint: "https://s3.amazonaws.com", accessKeyId: "AKIA...", secretAccessKey: "..." }`

**On creation:** When a storage destination is added, Conductor validates access by: (1) testing credentials, (2) creating the backup directory structure (e.g., `conductor-backups/` prefix), (3) verifying write permissions via a write/read/delete test file, and (4) setting any provider-specific configuration. This runs automatically as part of `storage add`.

### backups Table

```typescript
export const backups = sqliteTable('backups', {
  id: text('id').primaryKey(),                           // UUID
  moduleId: text('module_id')
    .references(() => modules.id, { onDelete: 'set null' }),  // null = system state backup
  storageId: text('storage_id')
    .notNull()
    .references(() => backupStorages.id),
  storagePath: text('storage_path').notNull(),           // path/key within storage
  backupType: text('backup_type')
    .$type<'module_data' | 'system_state'>()
    .notNull(),
  moduleVersion: text('module_version'),                 // version at backup time
  sizeBytes: integer('size_bytes'),
  metadata: text('metadata', { mode: 'json' })           // artifact_count, duration_ms, etc.
    .$type<Record<string, unknown>>()
    .notNull().default(sql`'{}'`),
  status: text('status')
    .$type<'in_progress' | 'completed' | 'failed'>()
    .notNull().default('in_progress'),
  errorMessage: text('error_message'),
  startedAt: integer('started_at', { mode: 'timestamp' })
    .notNull().default(sql`(unixepoch())`),
  completedAt: integer('completed_at', { mode: 'timestamp' }),
});
```

## CLI Commands

### Storage Commands

```
conductor storage add local       Add local filesystem storage
conductor storage add s3          Add S3-compatible storage (AWS, MinIO, B2, Wasabi, GCS)
conductor storage list            List configured storage destinations
conductor storage remove <id>    Remove a storage destination
conductor storage verify <id>    Test connectivity and permissions
conductor storage set-default <id>  Set the default storage for backups
```

**`conductor storage add s3` (interactive flow):**
```
  Conductor — Add S3 Backup Storage

  Human-readable name: Backblaze B2 Backups
  Bucket name: homelab-backups
  Region: us-west-002
  Custom endpoint URL: https://s3.us-west-002.backblazeb2.com
  Access Key ID: ••••••••••
  Secret Access Key: ••••••••••

  Testing connection...
  ✓ Connected to bucket 'homelab-backups'
  ✓ Write test passed

  Storage 'backblaze-b2-backups' added and verified.
  Set as default? (Y/n)
```

### Backup Commands

```
conductor backup create [module-id]  Create backups (all due, or specific module)
  --force                            Ignore schedule, back up now
  --storage <id>                     Use specific storage (otherwise default)
  --no-interactive                   Non-interactive mode (for cron)

conductor backup list [module-id]    List available backups
  --limit <n>                        Number to show (default: 20)

conductor backup restore <backup-id> Restore from a backup
  --yes                              Skip confirmation prompt

conductor backup prune [module-id]   Remove old backups per retention policies
  --dry-run                          Show what would be deleted
```

**`conductor backup create` (all modules):**
```
  Conductor — Create Backups

  Checking backup schedules...
    authentik: last backup 26h ago (schedule: daily) → due
    caddy: last backup 2h ago (schedule: daily) → skipping
    homebridge: no on_backup hook → skipping

  ▸ Backing up authentik...
    Executing on_backup hook...
    Archiving and encrypting...
    Uploading to backblaze-b2-backups...
  ✓ authentik backed up (3 artifacts, 142 MB, 45s)
    → backups/authentik/2026-04-03T02-00-00Z.enc

  ▸ Backing up system state...
  ✓ System state backed up (48 KB)

  Pruning old backups...
  ✓ Removed 1 expired backup for authentik

  Backup complete: 1 module backed up, 1 skipped, 1 no hook.
```

**`conductor backup list`:**
```
  Conductor — Available Backups

  ID       Module      Version  Date                 Size    Storage          Status
  ──────   ─────────   ───────  ──────────────────   ─────   ───────────────  ──────
  a3f1..   authentik   1.0.0    2026-04-03 02:00     142 MB  backblaze-b2..   ✓
  b7c2..   [system]    —        2026-04-03 02:00     48 KB   backblaze-b2..   ✓
  d9e4..   authentik   1.0.0    2026-04-02 02:00     141 MB  backblaze-b2..   ✓
  f2a8..   [system]    —        2026-04-02 02:00     47 KB   backblaze-b2..   ✓

  4 backups shown.
```

**`conductor backup restore <id>`:**
```
  Conductor — Restore Backup

  Backup Details:
    Module:         authentik
    Module Version: 1.0.0
    Schema Version: 3          (from on_backup output)
    Date:           2026-04-02 02:00 UTC
    Size:           141 MB
    Storage:        backblaze-b2-backups

  Proceed with restore? (y/N) y

  ▸ Downloading backup...
    141 MB downloaded
  ▸ Decrypting and extracting...
  ✓ Decrypted

  ▸ Executing on_restore hook...
    Stopping authentik services...
    Restoring PostgreSQL database...
    Applying data migrations (schema 3 → 5)...
    Starting authentik services...
  ✓ on_restore completed (52s)

  ▸ Running health check...
  ✓ authentik is healthy

  Restore complete.
```

## Service Layer Architecture

### Storage Provider Interface

```typescript
// src/services/storage-providers/types.ts

export interface StorageProvider {
  upload(localPath: string, remotePath: string): Promise<void>;
  download(remotePath: string, localPath: string): Promise<void>;
  delete(remotePath: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
  verify(): Promise<{ success: boolean; message: string }>;
}
```

### New Service Files

| File | Purpose |
|------|---------|
| `services/backup-storage.ts` | CRUD for storage destinations, credential encryption, provider factory |
| `services/backup-create.ts` | Backup orchestration: schedule check, hook execution, archive, encrypt, upload |
| `services/backup-restore.ts` | Restore orchestration: download, decrypt, extract, hook execution, migrations |
| `services/backup-retention.ts` | Retention policy enforcement and prune logic |
| `services/backup-metadata.ts` | Backup record CRUD, listing, querying |
| `services/storage-providers/types.ts` | `StorageProvider` interface |
| `services/storage-providers/local.ts` | Local filesystem adapter |
| `services/storage-providers/s3.ts` | S3-compatible adapter using `@aws-sdk/client-s3` |

### New CLI Command Files

| File | Purpose |
|------|---------|
| `cli/commands/storage-add-local.ts` | Interactive local storage setup |
| `cli/commands/storage-add-s3.ts` | Interactive S3 storage setup |
| `cli/commands/storage-list.ts` | List storage destinations |
| `cli/commands/storage-remove.ts` | Remove storage destination |
| `cli/commands/storage-verify.ts` | Test storage connectivity |
| `cli/commands/storage-set-default.ts` | Set default storage |
| `cli/commands/backup-create.ts` | Create backups |
| `cli/commands/backup-list.ts` | List backups |
| `cli/commands/backup-restore.ts` | Restore from backup |
| `cli/commands/backup-prune.ts` | Prune old backups |

### Backup Creation Flow

```
1. Resolve target modules (all INSTALLED with on_backup hook, or specific module)
2. Check for default storage (or --storage flag)
3. For each module:
   a. Check schedule: compare last backup timestamp vs declared schedule
   b. Skip if not due (unless --force)
   c. Create temp directory
   d. Insert backup record (status: in_progress)
   e. Execute on_backup hook (passes temp dir as input)
   f. Tar the temp directory contents
   g. Encrypt the tar with master key (streaming AES-256-GCM)
   h. Upload encrypted archive to storage
   i. Update backup record (status: completed, size, metadata)
   j. Clean up temp directory
4. System state backup:
   a. Copy SQLite database to temp file
   b. Tar, encrypt, and upload
5. Run retention pruning for backed-up modules
```

### Streaming Encryption

The existing `encryptSecret` function handles strings. For large backup archives, add streaming variants:

```typescript
// In secrets/encryption.ts, add:
export function createEncryptStream(masterKey: Buffer): {
  stream: Transform;
  getMetadata: () => { iv: string; authTag: string };
};

export function createDecryptStream(
  masterKey: Buffer,
  iv: string,
  authTag: string,
): Transform;
```

## Implementation Plan

### Phase 1: Storage Backend Foundation

**Goal:** Users can register and verify backup storage destinations.

1. Add `backupStorages` table to `schema.ts` + migration
2. Create `storage-providers/types.ts` interface
3. Implement `storage-providers/local.ts`
4. Create `services/backup-storage.ts` (CRUD, credential encryption, verification)
5. Create CLI commands: `storage add local`, `storage list`, `storage remove`, `storage verify`, `storage set-default`
6. Add `storage` command group to `command-registry.ts` and routing to `index.ts`
7. Add completion entries for `storage_ids`

### Phase 2: System State Backup & Restore

**Goal:** Back up and restore the Conductor database.

1. Add `backups` table to `schema.ts`
2. Implement streaming encryption in `secrets/encryption.ts`
3. Create `services/backup-metadata.ts` (backup record CRUD)
4. Create `services/backup-create.ts` (system state backup first)
5. Create `services/backup-restore.ts` (system state restore)
6. Create CLI commands: `backup create`, `backup list`, `backup restore`
7. Add `backup` command group to `command-registry.ts`

### Phase 3: Module Data Backup

**Goal:** Modules declare backup hooks and Conductor orchestrates them.

1. Extend `HookName` type with `on_backup` and `on_restore`
2. Add `backup` section parsing to manifest schema + validation
3. Implement schedule checking in `backup-create.ts`
4. Implement full module backup flow (hook → tar → encrypt → upload)
5. Implement `backup prune` with retention policy logic
6. Create `services/backup-retention.ts`
7. Create example `on_backup` hook for authentik module

### Phase 4: Module Data Restore

**Goal:** Full restore workflow.

1. Extend `backup-restore.ts` with download → decrypt → extract → `on_restore` hook flow
2. Pass `schema_version` from backup metadata to the `on_restore` hook
3. Post-restore health check execution
4. Create example `on_restore` hook for authentik module
5. Create `backup prune` CLI command

### Phase 5: S3 Storage Provider

**Goal:** Cloud storage support.

1. Add `@aws-sdk/client-s3` dependency
2. Implement `storage-providers/s3.ts`
3. Create `storage add s3` CLI command
4. Test with MinIO in integration tests

## Testing Strategy

### Unit Tests

- `backup-storage.test.ts` — CRUD, credential encryption/decryption, storage ID generation
- `backup-metadata.test.ts` — backup record CRUD, querying, filtering
- `backup-retention.test.ts` — retention policy logic (count-based, age-based, combined)
- `storage-providers/local.test.ts` — file operations, verify, list
- `encryption.test.ts` — streaming encrypt/decrypt roundtrip for large buffers

### Integration Tests

- Storage lifecycle: add local storage → verify → set default → remove
- Backup lifecycle: create system backup → list → verify file on disk
- Module backup with test fixture: import test module with `on_backup` hook → create → verify archive
- Restore lifecycle: create backup → restore → verify `on_restore` hook received correct schema_version
- Retention: create multiple backups → prune → verify correct ones deleted
- Schedule: create backup → run again immediately → verify skip

### Manual Verification

- Deploy authentik, create backup, delete container, redeploy, restore from backup
- Verify encrypted archives cannot be read without master key
- Test `--force` to override schedule
- Test cron-style usage with `--no-interactive`

## Critical Files

### New Files

| Path | Purpose |
|------|---------|
| `src/services/backup-storage.ts` | Storage destination management |
| `src/services/backup-create.ts` | Backup creation orchestration |
| `src/services/backup-restore.ts` | Restore orchestration |
| `src/services/backup-retention.ts` | Retention policy enforcement |
| `src/services/backup-metadata.ts` | Backup record CRUD |
| `src/services/storage-providers/types.ts` | StorageProvider interface |
| `src/services/storage-providers/local.ts` | Local filesystem adapter |
| `src/services/storage-providers/s3.ts` | S3-compatible adapter |
| `src/cli/commands/storage-*.ts` | 6 storage CLI commands |
| `src/cli/commands/backup-*.ts` | 4 backup CLI commands |

### Modified Files

| Path | Change |
|------|--------|
| `src/db/schema.ts` | Add `backupStorages` and `backups` tables |
| `src/cli/command-registry.ts` | Add `storage` and `backup` command groups |
| `src/cli/index.ts` | Route new commands |
| `src/cli/completion.ts` | Add completions for storage/backup commands |
| `src/hooks/types.ts` | Extend `HookName` with `on_backup`, `on_restore` |
| `src/manifest/schema.ts` | Add `backup` section to manifest schema |
| `src/secrets/encryption.ts` | Add streaming encrypt/decrypt for large files |

### Reference Files

| Path | Relevance |
|------|-----------|
| `src/services/container-service.ts` | Pattern for service registration, credential encryption |
| `src/hooks/executor.ts` | Hook execution framework (reuse for backup/restore hooks) |
| `src/secrets/encryption.ts` | AES-256-GCM encryption (extend for streaming) |
| `src/cli/commands/service-add-proxmox.ts` | Pattern for interactive service setup CLI |
