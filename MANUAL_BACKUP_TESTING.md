  Manual Integration Testing Script

  Run all commands from the repo root. Use the ./conductor wrapper or cd apps/conductor && bun
   run src/cli/index.ts.

  1. Storage Setup

  # Add local storage destination
  ./conductor storage add local
  # Use name: "Test Backups", path: /tmp/conductor-test-backups

  # Verify it was created
  ./conductor storage list

  # Verify connectivity
  ./conductor storage verify test-backups

  # Set as default
  ./conductor storage set-default test-backups

  2. System State Backup

  # Create a system state backup
  ./conductor backup create

  # List backups — should show one [system] entry
  ./conductor backup list

  # Verify the encrypted file exists on disk
  ls -la /tmp/conductor-test-backups/conductor-backups/system/

  3. System State Restore

  # Note your current module list
  ./conductor module list

  # Restore the system backup (use the backup ID from the list)
  ./conductor backup restore <backup-id>
  # Confirm when prompted

  # Verify module list is unchanged (same data)
  ./conductor module list

  4. Module Data Backup (requires a deployed module with on_backup hook)

  If you have a module with an on_backup hook:

  # Back up a specific module
  ./conductor backup create <module-id> --force

  # List backups — should show module_data entry
  ./conductor backup list

  # Verify encrypted archive exists
  ls -la /tmp/conductor-test-backups/conductor-backups/modules/<module-id>/

  If no module has on_backup yet, you can test the schedule/eligibility logic:

  # Should report "no hook" for modules without on_backup
  ./conductor backup create

  5. Retention & Pruning

  # Create several backups to test pruning
  ./conductor backup create --force
  ./conductor backup create --force
  ./conductor backup create --force

  # List all backups
  ./conductor backup list

  # Dry-run prune (shows what would be deleted)
  ./conductor backup prune --dry-run

  # Actually prune
  ./conductor backup prune

  6. Backup Restore (Module Data)

  # List backups and pick a module backup ID
  ./conductor backup list

  # Restore it
  ./conductor backup restore <backup-id>
  # Should show backup details, run on_restore hook, then health check

  7. Error Cases

  # Try backup with no storage configured (remove the default first)
  ./conductor storage remove test-backups --force
  ./conductor backup create
  # Should error: "No default backup storage configured"

  # Try restoring a non-existent backup
  ./conductor backup restore 00000000-0000-0000-0000-000000000000
  # Should error: "Backup not found"

  # Re-add storage for further testing
  ./conductor storage add local

  8. Cleanup

  rm -rf /tmp/conductor-test-backups
