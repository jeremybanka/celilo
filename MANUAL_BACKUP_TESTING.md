  Manual Integration Testing Script

  Run all commands from the repo root. Use the ./celilo wrapper or cd apps/celilo && bun
   run src/cli/index.ts.

  1. Storage Setup

  # Add local storage destination
  ./celilo storage add local
  # Use name: "Test Backups", path: /tmp/conductor-test-backups

  # Verify it was created
  ./celilo storage list

  # Verify connectivity
  ./celilo storage verify test-backups

  # Set as default
  ./celilo storage set-default test-backups

  2. System State Backup

  # Create a system state backup
  ./celilo backup create

  # List backups — should show one [system] entry
  ./celilo backup list

  # Verify the encrypted file exists on disk
  ls -la /tmp/conductor-test-backups/conductor-backups/system/

  3. System State Restore

  # Note your current module list
  ./celilo module list

  # Restore the system backup (use the backup ID from the list)
  ./celilo backup restore <backup-id>
  # Confirm when prompted

  # Verify module list is unchanged (same data)
  ./celilo module list

  4. Module Data Backup (requires a deployed module with on_backup hook)

  If you have a module with an on_backup hook:

  # Back up a specific module
  ./celilo backup create <module-id> --force

  # List backups — should show module_data entry
  ./celilo backup list

  # Verify encrypted archive exists
  ls -la /tmp/conductor-test-backups/conductor-backups/modules/<module-id>/

  If no module has on_backup yet, you can test the schedule/eligibility logic:

  # Should report "no hook" for modules without on_backup
  ./celilo backup create

  5. Retention & Pruning

  # Create several backups to test pruning
  ./celilo backup create --force
  ./celilo backup create --force
  ./celilo backup create --force

  # List all backups
  ./celilo backup list

  # Dry-run prune (shows what would be deleted)
  ./celilo backup prune --dry-run

  # Actually prune
  ./celilo backup prune

  6. Backup Restore (Module Data)

  # List backups and pick a module backup ID
  ./celilo backup list

  # Restore it
  ./celilo backup restore <backup-id>
  # Should show backup details, run on_restore hook, then health check

  7. Error Cases

  # Try backup with no storage configured (remove the default first)
  ./celilo storage remove test-backups --force
  ./celilo backup create
  # Should error: "No default backup storage configured"

  # Try restoring a non-existent backup
  ./celilo backup restore 00000000-0000-0000-0000-000000000000
  # Should error: "Backup not found"

  # Re-add storage for further testing
  ./celilo storage add local

  8. Cleanup

  rm -rf /tmp/conductor-test-backups
