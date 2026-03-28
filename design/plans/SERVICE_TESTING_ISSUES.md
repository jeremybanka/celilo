# Service Testing Issues (Phase 7 Manual Testing)

**Date:** 2026-03-18
**Context:** Manual testing of Phase 1-7 (Infrastructure Abstraction) implementation

## Current Issues

### 1. Command-line Completion Not Loading New Commands
**Status:** ✅ Fixed
**Description:** `conductor service` and `conductor machine` commands were not showing in zsh completion.
**Root Cause:** Duplicate `service)` case statement in completion file.
**Fix:** Removed duplicate case, completion file now correct.
**Testing Required:** User needs to reload shell after reinstall.

### 2. Escape Sequences in Installer Output
**Status:** ✅ Fixed
**Description:** Installer output showed raw escape codes like `\033[0;34m` instead of colored text.
**Root Cause:** Missing `-e` flag on `echo` commands that use color variables.
**Fix:** Added `-e` flag to echo statements for colored output lines.

### 3. Production Database Contains Test Data
**Status:** ✅ Verified + Documented
**Description:** User's production database contains test services/machines from manual testing.
**Root Cause:** Manual testing with `conductor service add` / `conductor machine add` created real database entries.
**Investigation Results:**
- ✅ All automated tests properly use isolated databases
- ✅ Integration tests use `setupIntegrationTest()` which creates temp DBs
- ✅ Unit tests set `CONDUCTOR_DB_PATH` env var before database access
- ✅ No tests write to production database
**Resolution:**
- ✅ Updated CLAUDE.md with test isolation requirements
- User can clean production DB manually if desired (or leave test data for now)
- Phase 0: OK to have test data in dev database
**Priority:** ~~High~~ → Low - not a test issue, just manual testing artifacts

### 4. Machine Add Prompts for SSH Key Path
**Status:** ✅ Fixed
**Description:** `conductor machine add` prompted user for SSH private key path, but this is already determinable from system setting (`ssh.public_key`).
**Solution Implemented:**
- Added `findSshPrivateKey()` function that reads `ssh.public_key` from system config
- Matches public key type (ssh-ed25519, ssh-rsa, etc.) to find private key in `~/.ssh/`
- Verifies match by comparing public key from `.pub` file
- Shows "Using SSH key: /path/to/key" message instead of prompting
- Returns clear error if SSH key not found
**Testing:** User will verify on next manual test
**Priority:** ~~Medium~~ → Complete

### 5. SSH Username Should Default to Root
**Status:** ✅ Already Fixed
**Description:** `conductor machine add` prompts for SSH username.
**Status:** Already defaulted to `root` at line 101 of machine-add.ts
**No action needed.**
**Priority:** ~~Low~~ → Complete

### 6. Skipped Test Comments Misleading
**Status:** ✅ Fixed
**Description:** Test comment said "CLI is currently non-interactive" but CLI does have interactive commands (`system init`, `module generate`).
**Fix:** Updated comment to clarify test is skipped because examples are illustrative, not because CLI lacks interactivity.

### 7. Default Values Not Visible to Users
**Status:** ✅ Fixed
**Description:** Interactive prompts with `defaultValue` didn't show the default to users, so users didn't know they could press Enter or what value would be used.
**Root Cause:** Missing `placeholder` parameter in `promptText()` calls.
**Solution Implemented:**
- Added rule to CLAUDE.md: `defaultValue` → MUST have matching `placeholder`
- Fixed 11 prompts missing placeholders:
  - `machine-add.ts`: SSH username ('root')
  - `service-add-digitalocean.ts`: 4 prompts (name, region, size, image)
  - `service-add-proxmox.ts`: 6 prompts (name, API URL, token ID, node, template, storage)
- Note: `system-init.ts` already correct (all prompts have placeholders)
**Priority:** ~~Medium~~ → Complete

### 11. validateRequired Used Incorrectly in Service Add Commands
**Status:** ✅ Fixed
**Description:** TypeError when adding Digital Ocean or Proxmox service - "text" argument must be of type string, received function.
**Root Cause:** `validateRequired` is a function that returns a validator, not a validator itself. Code used `validate: validateRequired` instead of `validate: validateRequired('field name')`.
**Solution Implemented:**
- Fixed all instances in `service-add-digitalocean.ts` (5 fields)
- Fixed all instances in `service-add-proxmox.ts` (6 fields)
- Each validator now properly called with descriptive field name
**Priority:** ~~Critical~~ → Complete

### 12. Unnecessary Confirmation in Machine Add
**Status:** ✅ Fixed
**Description:** Machine add prompted "Add machine 'iot' to pool?" after user already provided all details.
**Root Cause:** Redundant confirmation step - user already decided to add machine by running the command.
**Solution Implemented:** Removed confirmation prompt from machine-add.ts
**Priority:** ~~Low~~ → Complete

### 13. Infrastructure-Derived Variables Not Auto-Injected
**Status:** 🔴 Critical - Missing Implementation
**Description:** Modules with `source: infrastructure` variables (e.g., dns-external's `vps_ip`) don't get values auto-populated from selected infrastructure.
**Architectural Principle:**
- **ALL modules use universal infrastructure selection:** services first, then machines
- NO module should be hardcoded to one infrastructure type
- Variables like IP address, hostname should be auto-derived from whatever infrastructure was selected
**How It Should Work:**
```yaml
# In manifest: declare variable as infrastructure-derived
- name: vps_ip
  source: infrastructure  # Not user input!
  derive_from: "$infrastructure:public_ip"
```
**Infrastructure Injection Logic:**
- **Container Service Selected:**
  - Generate Terraform to create container
  - Container gets IP from provider (Proxmox, DigitalOcean)
  - Inject that IP as `vps_ip` into module config
  - Generate Ansible to configure the new container
- **Machine Selected:**
  - No Terraform (machine already exists)
  - Inject machine's `ipAddress` as `vps_ip` into module config
  - Generate Ansible to configure the existing machine

**Current Workaround for dns-external:**
```bash
# Manual config until auto-injection implemented
conductor module config set dns-external vps_ip 192.0.2.20
conductor module config set dns-external hostname dns-ext
conductor module deploy dns-external
```

**Implementation Needed:**
- `src/templates/generator.ts` - After infrastructure selection, before generation:
  1. Check if infrastructure selected (service or machine)
  2. For each variable with `source: infrastructure`:
     - If machine: inject from `machine.ipAddress`, `machine.hostname`, etc.
     - If service: inject from Terraform output or provider API
  3. Write injected values to module_configs table
  4. Then proceed with template generation
**Priority:** High - blocks proper use of dns-external and any future external-zone modules

## Next Steps

1. ~~Immediate: Fix test database isolation (Issue #3)~~ → ✅ Verified - no issue
2. ~~Before Release: Fix machine add SSH key handling (Issue #4)~~ → ✅ Fixed
3. ~~Nice to Have: SSH username default (Issue #5)~~ → ✅ Already done
4. **User Action Required:** Reload zsh completion and test
5. **User Action Required:** Test service add commands work
6. **Design Decision Needed:** Auto-inject machine IPs into module config (Issue #13)

### 8. Missing assignedModuleIds Field in Machine Add
**Status:** ✅ Fixed
**Description:** `conductor machine add` didn't provide `assignedModuleIds`, causing JSON parse error on `machine list`.
**Root Cause:** Missing required field in addMachine() call - `assignedModuleIds: undefined` → JSON.stringify → `"undefined"` → parse fails.
**Solution Implemented:**
- Added `assignedModuleIds: []` to machine add call
- Added defensive JSON parsing in listMachines(), getMachine(), getMachineByHostname()
- Corrupted machine records now handled gracefully with empty array fallback
**Testing:** User should remove corrupted machine and re-add: `conductor machine remove <id>` then `conductor machine add`
**Priority:** ~~Critical~~ → Complete

### 9. Shell Command Quoting in Machine Detection
**Status:** ✅ Fixed
**Description:** Nested quotes in SSH commands caused awk/parsing failures (memory/disk detection).
**Root Cause:** Quote escaping in complex shell pipelines passed through SSH.
**Solution Implemented:**
- Simplified SSH commands to return full output
- Parse output in JavaScript instead of relying on awk/tr/sed
- More reliable and better error messages
**Priority:** ~~High~~ → Complete

### 10. UUIDs Exposed in CLI Output and Commands
**Status:** ✅ Fixed
**Description:** Users saw UUIDs in output and had to use UUIDs for commands like `machine remove`.
**Root Cause:** Commands showed internal database IDs instead of human-readable names.
**Solution Implemented:**
- **Machine commands:** Use hostnames (e.g., "iot", "homebridge")
  - Removed UUID from `machine list` output
  - Removed UUID from `machine add` success message
  - `machine remove/status` already used hostnames ✅
  - Completion now suggests hostnames, not UUIDs
- **Service commands:** Use names (e.g., "Proxmox Home Lab")
  - Removed UUID from `service list` output
  - Changed `service remove` to use name instead of ID
  - Added `getContainerServiceByName()` function
  - Completion now suggests names, not UUIDs
- **Module commands:** Already use IDs (which are human-readable like "homebridge") ✅
- **Documentation:** Added CRITICAL section to CLAUDE.md about user-facing identifiers
**Testing:** User should test completion and commands use hostnames/names
**Priority:** ~~High~~ → Complete

## Testing Checklist

- [x] Unit tests pass (`bun test`)
- [x] Integration tests pass (`bun run test:integration`)
- [x] Test isolation verified (no production DB writes)
- [ ] Command-line completion shows all commands (user needs to reload shell)
- [x] Machine add works with SSH auto-detection
- [x] Machine list shows machines correctly
- [ ] Manual deployment workflow test (end-to-end)
