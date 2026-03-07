# Known Test Failures

This document tracks known test failures that need to be resolved before marking a feature complete.

**Goal: This file should be EMPTY before moving to new tasks.**

---

## Current Failures

✅ **NONE** - All tests passing! (307/307)

---

## Recently Resolved

_(Document resolved failures here for reference, then archive after 30 days)_

**Value Extractor Tests (3 failures)** - ✅ RESOLVED 2026-03-07
- **File:** `src/test-utils/value-extractor.test.ts`
- **Root Cause:** Test setup created incorrect directory structure (main.yml instead of ansible/inventory/)
- **Fix:** Updated tests to create proper `ansible/inventory/group_vars/all.yml` structure
- **Tests Fixed:**
  1. `Value Extractor > extractAnsibleValues > should extract all ansible values correctly`
  2. `Value Extractor > compareExtractedValues > should pass when all values match`
  3. `Value Extractor > compareExtractedValues > should detect mismatches when values differ`

**Inventory Tests (3 failures)** - ✅ RESOLVED 2026-03-07
- **File:** `src/ansible/inventory.test.ts`
- **Root Cause:** Tests tried to use service layer which calls global `getDb()`, conflicting with test database
- **Fix:** Reverted to direct database inserts with proper schema (including value_json column)
- **Additional Fix:** Updated `buildHostVars()` to read from value_json column for complex types
- **Tests Fixed:**
  1. `Database integration > buildHostVars > converts dot notation to underscores`
  2. `Database integration > buildHostVars > skips inventory.* keys`
  3. `Database integration > buildHostVars > parses array values`
