# Backup System Implementation Plan

Reference design: `designs/BACKUPS.md`

## Phase 1: Storage Backend Foundation

- [ ] Add `backupStorages` table to `src/db/schema.ts`
- [ ] Create DB migration for the new table
- [ ] Create `src/services/storage-providers/types.ts` — `StorageProvider` interface (upload, download, delete, list, verify)
- [ ] Create `src/services/storage-providers/local.ts` — local filesystem adapter
- [ ] Create `src/services/backup-storage.ts` — CRUD, credential encryption, provider factory, on-add validation (test write/read/delete, create directory structure)
- [ ] Create `src/cli/commands/storage-add-local.ts` — interactive local storage setup
- [ ] Create `src/cli/commands/storage-list.ts` — list storage destinations
- [ ] Create `src/cli/commands/storage-remove.ts` — remove with confirmation
- [ ] Create `src/cli/commands/storage-verify.ts` — test connectivity
- [ ] Create `src/cli/commands/storage-set-default.ts` — set default destination
- [ ] Add `storage` command group to `src/cli/command-registry.ts`
- [ ] Add routing for storage commands in `src/cli/index.ts`
- [ ] Add `storage_ids` completion entries in `src/cli/completion.ts`
- [ ] Unit tests: `backup-storage.test.ts` (CRUD, credential encrypt/decrypt, storage ID generation)
- [ ] Unit tests: `storage-providers/local.test.ts` (file ops, verify, list)
- [ ] Integration test: storage lifecycle (add → verify → set default → remove)
- [ ] Run `bun test && bun run test:integration` — all green

## Phase 2: System State Backup & List

- [ ] Add `backups` table to `src/db/schema.ts`
- [ ] Create DB migration for the new table
- [ ] Implement streaming encryption in `src/secrets/encryption.ts` (`createEncryptStream`, `createDecryptStream`)
- [ ] Create `src/services/backup-metadata.ts` — backup record CRUD, listing, querying
- [ ] Create `src/services/backup-create.ts` — system state backup (copy SQLite DB → tar → encrypt → upload)
- [ ] Create `src/cli/commands/backup-create.ts` — CLI handler with `--force`, `--storage`, `--no-interactive` flags
- [ ] Create `src/cli/commands/backup-list.ts` — CLI handler with `--limit` flag
- [ ] Add `backup` command group to `src/cli/command-registry.ts`
- [ ] Add routing for backup commands in `src/cli/index.ts`
- [ ] Add completion entries for backup commands in `src/cli/completion.ts`
- [ ] Unit tests: `backup-metadata.test.ts` (record CRUD, querying, filtering)
- [ ] Unit tests: `encryption.test.ts` (streaming encrypt/decrypt roundtrip for large buffers)
- [ ] Integration test: create system backup → list → verify file exists on local storage
- [ ] Run `bun test && bun run test:integration` — all green

## Phase 3: Module Data Backup

- [ ] Extend `HookName` in `src/hooks/types.ts` with `on_backup`, `on_restore`
- [ ] Add `backup` section to manifest schema in `src/manifest/schema.ts` (schedule, retention, estimated_size_mb)
- [ ] Add manifest validation for the new `backup` section
- [ ] Implement schedule checking in `backup-create.ts` (compare last backup timestamp vs declared schedule)
- [ ] Implement module backup flow in `backup-create.ts` (hook execution → tar → encrypt → upload, with `schema_version` in metadata)
- [ ] Create `src/services/backup-retention.ts` — retention policy logic (count-based + age-based)
- [ ] Create `src/cli/commands/backup-prune.ts` — CLI handler with `--dry-run` flag
- [ ] Auto-prune after backup create (per module retention policy)
- [ ] Unit tests: `backup-retention.test.ts` (count, age, combined policies)
- [ ] Integration test: import test module with `on_backup` hook → create backup → verify archive
- [ ] Integration test: create multiple backups → prune → verify correct ones deleted
- [ ] Integration test: schedule check — backup → immediate re-run → verify skip
- [ ] Run `bun test && bun run test:integration` — all green

## Phase 4: Module Data Restore

- [ ] Create `src/services/backup-restore.ts` — download → decrypt → extract → execute `on_restore` hook
- [ ] Pass `schema_version` from backup metadata as input to `on_restore` hook
- [ ] Post-restore health check execution (if module has `health_check` hook)
- [ ] Create `src/cli/commands/backup-restore.ts` — CLI handler with `--yes` flag, confirmation prompt showing backup details
- [ ] Create example `on_backup` hook for authentik module
- [ ] Create example `on_restore` hook for authentik module
- [ ] Integration test: create backup → restore → verify `on_restore` received correct schema_version
- [ ] Run `bun test && bun run test:integration` — all green

## Phase 5: S3 Storage Provider

- [ ] Add `@aws-sdk/client-s3` dependency
- [ ] Create `src/services/storage-providers/s3.ts` — S3-compatible adapter
- [ ] Create `src/cli/commands/storage-add-s3.ts` — interactive S3 setup (bucket, region, endpoint, credentials)
- [ ] On-add validation: test credentials, create prefix, write/read/delete test file
- [ ] Unit tests: `storage-providers/s3.test.ts` (with mocked S3 client)
- [ ] Integration test with MinIO container (if feasible in CI)
- [ ] Run `bun test && bun run test:integration` — all green
- [ ] Run `bun run test:completion` — all new commands covered
