# Plan: Fix Ansible Generation Architecture

**Status:** Planning
**Date:** 2026-03-06
**Scope:** Implement proper Ansible inventory generation for all plugins

---

## Problem Summary

**Current State:**
- homebridge plugin generates incomplete Ansible structure (missing inventory/hosts.ini, host_vars/, group_vars/)
- Templates have Conductor-resolved hardcoded values instead of Ansible variables
- No validation that generated Ansible is actually runnable
- Design docs describe incorrect approach

**Impact:**
- Generated playbooks cannot be executed without manual inventory creation
- Cannot support arrays/objects in configuration
- Doesn't match reference implementation structure
- Definition of done not being met

---

## Plan Overview

### Phase 1: Enhanced Testing Standards
**Goal:** Validate that generated Ansible is actually runnable. Implement tests FIRST so we can verify homebridge currently fails, then confirm our fixes work.

**Tasks:**

#### 1.1: Add ansible-lint Validation
```typescript
// backend/src/ansible/validation.ts
export async function validateWithAnsibleLint(
  ansiblePath: string
): Promise<ValidationResult> {
  // Run ansible-lint on generated files
  // Check for common issues (warnings AND errors)
  // Return structured errors
}
```

#### 1.2: Add Ansible Syntax Validation
```typescript
export async function validatePlaybookSyntax(
  playbookPath: string,
  inventoryPath: string
): Promise<ValidationResult> {
  // Run: ansible-playbook --syntax-check -i inventory playbook.yml
  // Verify Ansible can parse the files
}
```

#### 1.3: Add Inventory Parsing Test
```typescript
export async function validateInventory(
  inventoryPath: string
): Promise<ValidationResult> {
  // Run: ansible-inventory -i inventory --list
  // Verify inventory is well-formed
  // Check host_vars and group_vars are loaded
}
```

#### 1.4: Update Integration Tests
Add to `test-integration.ts`:
```typescript
describe('Ansible Validation', () => {
  test('generated playbook passes ansible-lint (warnings and errors)', async () => {
    const result = await validateWithAnsibleLint(generatedPath);
    expect(result.success).toBe(true);
  });

  test('generated playbook has valid syntax', async () => {
    const result = await validatePlaybookSyntax(
      'playbook.yml',
      'inventory'
    );
    expect(result.success).toBe(true);
  });

  test('generated inventory is parseable', async () => {
    const result = await validateInventory('inventory');
    expect(result.success).toBe(true);
  });
});
```

#### 1.5: Update INTEGRATION_TESTS.md
Add new section:
```markdown
## Ansible Validation Tests

Generated Ansible must pass:
1. **ansible-lint** - Style and best practices (fail on warnings AND errors)
2. **ansible-playbook --syntax-check** - Valid YAML and Jinja2
3. **ansible-inventory --list** - Inventory parsing
```

**Acceptance Criteria:**
- [ ] ansible-lint validation implemented (strict mode - warnings fail)
- [ ] Syntax check validation implemented
- [ ] Inventory parsing validation implemented
- [ ] Integration tests include all validations
- [ ] homebridge plugin FAILS these tests (proving tests work)
- [ ] Documentation updated

**Estimated Effort:** 3-4 hours

---

### Phase 2: Infrastructure - Inventory Generation System
**Goal:** Build the core inventory generation infrastructure

**Tasks:**
1. Create `backend/src/ansible/inventory.ts`
   - `generateHostsIni()` - Create INI format inventory
   - `generateHostVars()` - Create per-host YAML with full config
   - `generateGroupVars()` - Create shared system config YAML
   - Support primitives, arrays, objects, nested structures

2. Update `backend/src/templates/generator.ts`
   - Call inventory generation after template resolution
   - Write inventory files to `ansible/inventory/` directory
   - List inventory files in generation output summary

3. Add YAML serialization utilities
   - Proper escaping for strings with special characters
   - Preserve array/object structure
   - Deterministic output (sorted keys for testing)

**Acceptance Criteria:**
- [ ] `generateHostsIni()` creates valid INI format
- [ ] `generateHostVars()` supports arrays and nested objects
- [ ] `generateGroupVars()` includes system configuration
- [ ] Unit tests for all generator functions
- [ ] Integration test validates inventory structure

**Estimated Effort:** 4-6 hours

---

### Phase 3: Fix homebridge Plugin
**Goal:** Update homebridge to generate proper inventory and use Ansible variables

**Tasks:**

#### 3.1: Update Plugin Templates
- **Remove hardcoded values:**
  ```yaml
  # BEFORE (main.yml.tpl line 34)
  DNS=192.168.0.1

  # AFTER (main.yml line 34)
  DNS={{ dns_primary }}
  ```
- **Remove `.tpl` extensions** from pure Ansible files
- **Keep `.j2` extensions** for Ansible templates (config.json.j2)
- Update all Conductor variable syntax (`$system:`, `$self:`, `$secret:`) to Ansible syntax (`{{ var }}`)

**Files to update:**
- `plugins/homebridge/ansible/playbook.yml.tpl` → `playbook.yml`
- `plugins/homebridge/ansible/roles/homebridge/tasks/main.yml.tpl` → `main.yml`
- `plugins/homebridge/ansible/roles/homebridge/handlers/main.yml.tpl` → `main.yml`
- Keep `config.json.j2` as-is (it's an Ansible template)

#### 3.2: Update Test Configuration
- Add inventory host definition to `test-values.yml`:
  ```yaml
  plugins:
    homebridge:
      inventory:
        hostname: iot
        ansible_host: 192.168.0.110
        ansible_user: root
        groups: [homebridge]
  ```

#### 3.3: Regenerate Golden Files
- Run `bun run test:golden`
- Verify golden files now include:
  - `ansible/inventory/hosts.ini`
  - `ansible/inventory/host_vars/iot.yml`
  - `ansible/inventory/group_vars/all.yml`
  - `ansible/inventory/secrets.yml`

#### 3.4: Update Integration Tests
- Value extraction tests should read from YAML files, not hardcoded template values
- Example:
  ```typescript
  // Parse host_vars/iot.yml
  const hostVars = yaml.parse(hostVarsContent);
  expect(hostVars.dns_primary).toBe('192.168.0.1');
  ```

**Acceptance Criteria:**
- [ ] Templates use Ansible Jinja2 syntax
- [ ] Generated inventory structure matches reference implementation
- [ ] Golden files include all inventory files
- [ ] Integration tests pass with new structure
- [ ] Can run `ansible-playbook -i inventory playbook.yml --syntax-check`

**Estimated Effort:** 3-4 hours

---

### Phase 4: Create dns-external Plugin (Correctly)
**Goal:** Build dns-external using the correct approach from the start

**Tasks:**
1. Update dns-external templates to use Ansible syntax (already partially done)
2. Define inventory configuration in test-values.yml
3. Support array variable for zone_records in host_vars
4. Generate golden files
5. Compare to reference implementation

**Test Configuration Example:**
```yaml
plugins:
  dns-external:
    inventory:
      hostname: dns-ext
      ansible_host: 192.0.2.20
      ansible_user: root
      groups: [dns_external]

    # These go into host_vars/dns-ext.yml
    primary_domain: example.net
    vps_ip: 192.0.2.20
    tunnel_type: wireguard
    home_gateway_ip: 192.168.0.254

    zone_records:  # Array supported!
      - name: ns1
        type: A
        value: 192.0.2.20
      - name: www
        type: A
        value: 203.0.113.10
```

**Acceptance Criteria:**
- [ ] Generates proper inventory structure
- [ ] zone_records array works in host_vars
- [ ] Templates use Ansible Jinja2
- [ ] Golden files created
- [ ] Semantically equivalent to reference implementation

**Estimated Effort:** 2-3 hours

---

### Phase 5: Documentation Updates
**Goal:** Ensure all design docs reflect the correct architecture

**Tasks:**

#### 5.1: Fix TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md
- **Update Step 7** (lines 1374-1524) with correct inventory generation approach
- Replace `inventory.json` example with directory structure
- Document host_vars/group_vars/secrets.yml generation
- Show examples of arrays and objects in host_vars

**Before/After:**
```typescript
// BEFORE (WRONG)
const inventory = {
  all: {
    hosts: { ... },
    vars: { ... }  // Everything in one place
  }
};

// AFTER (CORRECT)
generateHostsIni(hosts) → inventory/hosts.ini
generateHostVars(config) → inventory/host_vars/<hostname>.yml
generateGroupVars(system) → inventory/group_vars/all.yml
generateSecrets(secrets) → inventory/secrets.yml
```

#### 5.2: Consolidate or Delete TECHNICAL_DESIGN_ANSIBLE_GENERATION.md
**Option A:** Delete it (content moved to PLUGIN_LIFECYCLE)
**Option B:** Keep as focused "why we changed" document with link from PLUGIN_LIFECYCLE

**Recommendation:** Option A - single source of truth

#### 5.3: Update PLUGIN_DEVELOPMENT_GUIDE.md
- Update example plugin to use Ansible variables
- Show inventory configuration in test-values.yml
- Document array/object support in host_vars
- Add "Common Mistakes" section (already in CLAUDE.md, reference it)

#### 5.4: Update design/README.md
- List updated documents
- Note architectural change and date

**Acceptance Criteria:**
- [ ] PLUGIN_LIFECYCLE Step 7 accurate
- [ ] No conflicting documentation
- [ ] Examples use correct approach
- [ ] README reflects current state

**Estimated Effort:** 2-3 hours

---

## Sequencing and Dependencies

```
Phase 1: Testing Standards (FIRST)
    ↓
Phase 2: Infrastructure ← Must wait for Phase 1 tests to prove homebridge fails
    ↓
Phase 3: Fix homebridge ← Must wait for Phase 2
    ↓
Phase 4: Create dns-external ← Must wait for Phase 2
    ↓
Phase 5: Documentation ← After all implementation complete
```

**Critical Path:** Phase 1 → Phase 2 → Phase 3
**Total Estimated Effort:** 14-20 hours

**Why Phase 1 First:**
- Implement tests before fixing problems
- Verify homebridge currently FAILS validation (proves tests work)
- When homebridge passes after fixes, we have confidence the solution is correct

---

## Testing Strategy

### Unit Tests
- Inventory generation functions (hosts.ini, host_vars, group_vars)
- YAML serialization edge cases
- Array and object handling

### Integration Tests
- Full plugin generation workflow
- Golden file comparison (updated structure)
- Ansible validation (lint, syntax, inventory parsing)

### Comparison Tests
- Generated output vs reference implementation
- Semantic equivalence verification

---

## Risk Assessment

| Risk | Impact | Mitigation |
|------|--------|-----------|
| Breaking existing homebridge tests | High | Update golden files in same commit |
| Ansible not installed in CI | Medium | Document required tools, check in CI setup |
| Array handling edge cases | Medium | Comprehensive unit tests with varied data |
| Documentation drift | Low | Update all docs before marking complete |

---

## Success Criteria

**This plan is complete when:**
1. ✅ Both homebridge and dns-external generate proper inventory structure
2. ✅ Templates use Ansible Jinja2 syntax, not Conductor syntax
3. ✅ Arrays and objects work in host_vars
4. ✅ Generated Ansible passes ansible-lint and syntax checks
5. ✅ Integration tests validate Ansible structure
6. ✅ Golden files match reference implementation structure
7. ✅ All design documents accurate and consistent
8. ✅ Definition of done checklist satisfied

---

## Decisions Made

1. **Backwards compatibility:** No support for old .tpl approach. Clean break with proper migration. All plugins will use the new approach consistently.

2. **ansible-lint strictness:** Fail on BOTH warnings AND errors. We will discuss specific warnings on a case-by-case basis and can add ignore rules where justified, but default to strict validation.

3. **Reference implementation updates:** Yes, update reference implementation if we discover better patterns during this work. Document why changes were made.

---

## Approval Status

**Plan finalized:** 2026-03-06

Key changes from initial draft:
- Testing moved to Phase 1 (test-driven approach - prove homebridge fails first)
- ansible-lint will fail on warnings AND errors (strict mode)
- No backwards compatibility for .tpl approach
- Phases reordered to support test-driven development

Ready to proceed with implementation:

- [x] Plan approved
- [x] Sequencing confirmed (test-first approach)
- [x] Effort estimate reasonable (14-20 hours)
- [x] Success criteria clear
