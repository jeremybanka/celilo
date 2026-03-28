# Auto-Generated Secrets - Unit Test Candidates

## Test File: `src/services/config-interview.test.ts`

### `validateModuleSecrets()`

**Policy Function - Database queries, no side effects**

- [ ] Returns empty array when no secrets schema exists
- [ ] Returns empty array when all secrets exist in database
- [ ] Detects missing secrets (not in database)
- [ ] Includes all secrets from schema (checks manifest declares)
- [ ] Ignores secrets that already exist in database
- [ ] Returns correct MissingVariable structure (name, source='secret', description)

### `interviewForMissingSecrets()` - Topological Sorting

**Critical: Dependency ordering logic**

- [ ] Non-derived secrets come before derived secrets
- [ ] Derived secret comes immediately after its source secret
  - Example: `[private_key, public_key]` not `[private_key, other, public_key]`
- [ ] Multiple derived secrets from same source are processed in order
  - Example: `[root, derived1, derived2, other]`
- [ ] Chain derivation works: A → B → C
  - Example: `[A, B, C]` where B derives from A, C derives from B
- [ ] Handles multiple independent derivation chains
  - Example: `[A, B, C, D]` where B derives from A, D derives from C
- [ ] Circular derivation is detected (should this fail during schema validation instead?)
- [ ] Maintains relative order of non-derived secrets
- [ ] Handles empty missingSecrets array
- [ ] Handles single secret (no dependencies)

### `interviewForMissingSecrets()` - Source Type Handling

**Execution Function - Prompts and database writes**

#### source='generated'

- [ ] Auto-generates secret without prompting (even in non-interactive mode)
- [ ] Uses correct format from metadata (base64, hex, wireguard-key, tsig-key)
- [ ] Uses correct length from metadata (defaults to 32)
- [ ] Stores encrypted secret in database
- [ ] Logs "🔑 Auto-generated {format} secret: {name}"
- [ ] Returns success with configured list

#### source='user_provided'

- [ ] Prompts user in interactive mode (process.stdin.isTTY = true)
- [ ] Shows description in prompt message
- [ ] Validates required (non-empty) input
- [ ] Stores encrypted secret in database
- [ ] Logs "✓ Saved {name}"
- [ ] **Skips secret in non-interactive mode (continue, not error)**
- [ ] Returns success even if some user_provided secrets skipped

#### source='generated_optional'

- [ ] Prompts with "Press Enter to auto-generate" message
- [ ] Allows empty input (no validation error)
- [ ] Auto-generates if user presses Enter (empty input)
- [ ] Uses user-provided value if entered
- [ ] Uses correct format when auto-generating
- [ ] Logs appropriate message based on user choice
- [ ] Skips in non-interactive mode (like user_provided)

#### Derived Secrets (derive_from field)

- [ ] Looks up source secret from database
- [ ] Decrypts source secret before derivation
- [ ] Calls deriveSecret() with correct parameters
- [ ] Stores derived secret in database
- [ ] Logs "🔗 Derived {name} from {source}"
- [ ] **Fails if source secret not found in database**
  - Error: "Cannot derive X: source secret Y not found"
- [ ] **Fails if derive_method not specified in schema**
  - Error: "Cannot derive X: derive_method not specified"
- [ ] Works in non-interactive mode (no user input needed)

### `interviewForMissingSecrets()` - Integration Scenarios

**End-to-end flows**

- [ ] Processes all auto-generated secrets before prompting
  - Mix of generated + user_provided: generated secrets processed first
- [ ] Derived secret can use secret just generated in same interview
  - Example: Generate private_key, immediately derive public_key
- [ ] Multiple derived secrets from same source (all get derived)
- [ ] Partially configured secrets (some exist, some don't)
- [ ] Returns success with partial configuration in non-interactive mode
  - Auto-generated secrets succeed, user_provided skipped

### Error Handling

- [ ] Invalid secret format throws error
- [ ] Invalid derivation method throws error
- [ ] Database write failure returns error
- [ ] Encryption failure returns error
- [ ] Returns configured list even on partial success/failure

## Test File: `src/services/secret-schema-loader.test.ts`

### `loadSecretsSchema()`

**Already has tests - verify coverage:**

- [x] Loads valid secrets schema
- [x] Returns null when schema file does not exist
- [x] Returns null for invalid schema structure (missing properties)
- [x] Returns null for malformed JSON

### `getSecretMetadata()`

**Already has tests - verify coverage:**

- [x] Returns metadata for specific secret
- [x] Returns null for non-existent secret
- [x] Defaults to user_provided when source not specified

### `validateDerivationGraph()`

**Already has tests - add more edge cases:**

- [x] Validates schema without derivation
- [x] Validates schema with linear derivation
- [x] Detects circular derivation (direct cycle A→B→A)
- [x] Detects circular derivation (indirect cycle A→B→C→A)
- [ ] Detects self-referential derivation (A derives from A)
- [ ] Handles multiple independent chains
- [ ] Handles complex valid graph (tree structure)

## Test File: `src/secrets/generators.test.ts`

**Already has tests - verify coverage:**

- [x] Generates base64 secret with default length
- [x] Generates hex secret
- [x] Generates wireguard-key format
- [x] Generates tsig-key format
- [x] Generates secret with custom length
- [x] Generates different secrets on each call (entropy check)
- [x] Throws error for unknown format
- [x] Derives WireGuard public key from private key
- [x] Throws error for unknown derivation method
- [x] Throws helpful error when wg tools not installed

**Add:**

- [ ] Generated secrets have correct byte length
- [ ] Base64 output is valid base64 (no invalid characters)
- [ ] Hex output is valid hex (only 0-9a-f)
- [ ] WireGuard keys are exactly 44 characters (32 bytes base64)

## Integration Test File: `test-integration/secrets/auto-generation.test.ts`

**Already has tests - verify coverage:**

- [x] Auto-generates secrets with source=generated
- [x] Derives secrets from source secrets
- [x] Validates schema without secrets returns empty array
- [x] Handles missing source secret for derivation
- [x] Defaults to user_provided when no source specified

**Add:**

- [ ] Full workflow: multiple non-derived + derived secrets
- [ ] Secrets persist after generation (query database)
- [ ] Decrypted secrets have correct format/length
- [ ] Derived secrets match expected cryptographic relationship
  - WireGuard: public key matches private key
- [ ] Non-interactive mode: generated secrets work, user_provided skipped
- [ ] Re-running generation doesn't regenerate existing secrets

## Integration Test File: `test-integration/module/dns-external-secrets.test.ts`

**New test file for full dns-external workflow:**

- [ ] Fresh import: All 4 secrets detected as missing
- [ ] Auto-generates: knot_ddns_tsig_secret (tsig-key format)
- [ ] Auto-generates: wireguard_vps_private_key (wireguard-key format)
- [ ] Derives: wireguard_vps_public_key from wireguard_vps_private_key
- [ ] User-provided: wireguard_home_public_key skipped in non-interactive
- [ ] All secrets encrypted in database (AES-256-GCM)
- [ ] Ansible vault file contains all secrets (after manual provision)
- [ ] Vault file uses derived keys (not "test" placeholders)
- [ ] Derived public key mathematically correct (wg pubkey verification)

## Edge Cases & Boundary Conditions

### Topological Sort Edge Cases

- [ ] Empty array → returns empty array
- [ ] Single secret → returns single-element array
- [ ] All secrets have same priority → maintains original order
- [ ] Derived secret before source in input → corrected in output
- [ ] Multiple levels of nesting (A→B→C→D)
- [ ] Diamond dependency: A→B, A→C, B→D, C→D
- [ ] Wide tree: One secret has many derived children

### Metadata Edge Cases

- [ ] Schema exists but properties is empty object
- [ ] Secret in manifest but not in schema (uses default user_provided)
- [ ] Secret in schema but not in manifest (ignored)
- [ ] Mismatched format field (schema vs actual generation)
- [ ] Missing length field (uses default)
- [ ] derive_from references non-existent secret
- [ ] derive_method is empty string (not undefined)

### Database Edge Cases

- [ ] Database connection failure during read
- [ ] Database connection failure during write
- [ ] Concurrent writes to same secret (last write wins)
- [ ] Very long secret names (255 chars)
- [ ] Special characters in secret names
- [ ] Null/undefined values in schema fields

### Crypto Edge Cases

- [ ] Generated secret length = 0 (should fail)
- [ ] Generated secret length > 1024 (should work)
- [ ] WireGuard private key not valid base64 (derivation fails)
- [ ] WireGuard private key wrong length (derivation fails)
- [ ] Master key not available (encryption fails)

## Performance Tests

- [ ] Generate 100 secrets in reasonable time (<1s)
- [ ] Derive 50 public keys in reasonable time (<5s)
- [ ] Sort 1000 secrets with complex dependencies (<100ms)
- [ ] Load large schema file (10MB) without memory issues

## Security Tests

- [ ] Generated secrets have sufficient entropy (chi-square test)
- [ ] No plaintext secrets in database (all encrypted)
- [ ] Encrypted secrets cannot be decrypted without master key
- [ ] Derived keys don't leak source key information
- [ ] No secrets in error messages or logs
- [ ] No secrets in debug output

## Regression Tests

**Prevent issues we've already fixed:**

- [ ] wireguard_vps_public_key MUST appear in missing list (manifest issue)
- [ ] Derived secret MUST come immediately after source in sort order
- [ ] Non-interactive mode MUST NOT fail on user_provided secrets (skip them)
- [ ] All 4 dns-external secrets detected (not just 3)
- [ ] Topological sort handles arbitrary ordering correctly

---

## Priority

**High Priority (Block release):**
- Topological sort correctness (all cases)
- Source type handling (generated, user_provided, derived)
- Non-interactive mode behavior
- DNS external full workflow

**Medium Priority (Should have):**
- Error handling edge cases
- Database edge cases
- Security tests

**Low Priority (Nice to have):**
- Performance tests
- Boundary conditions
- Crypto edge cases
