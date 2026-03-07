# Conductor Development Guide

Quick reference for common development tasks and workflows.

## Table of Contents

- [Setup](#setup)
- [Testing](#testing)
- [CLI Usage](#cli-usage)
- [Making Changes](#making-changes)
- [Git Workflow](#git-workflow)

## Setup

**New developer onboarding**:

```bash
# 1. Install dependencies (see SETUP.md for details)
brew install ansible terraform  # macOS
curl -fsSL https://bun.sh/install | bash

# 2. Clone and setup
cd conductor/backend
bun install
bun run db:migrate

# 3. Verify setup
bun test                    # 216 unit tests
bun run test:integration    # 56 integration tests
```

**See [SETUP.md](SETUP.md) for detailed installation instructions.**

## Testing

### Unit Tests (216 tests)

```bash
bun test                          # Run all unit tests
bun test schema.test.ts           # Run specific test file
bun test --watch                  # Watch mode
```

**Coverage areas**:
- Database schema and operations
- Manifest validation
- Variable parsing and resolution
- Secret encryption/decryption
- Template generation
- CLI argument parsing

### Integration Tests (56 tests)

```bash
bun run test:integration          # Run full integration suite
```

**Test layers**:
1. **Functional** (54 tests) - CLI commands work, files generate
2. **Golden Files** (1 test) - Output matches reference files (6 files compared, 2 skipped)
3. **Value Extraction** (1 test) - Specific values are correct (12 values validated)

**Golden file management**:
```bash
# Update golden files (after intentional changes)
bun run test:golden

# Files compared:
# - terraform/main.tf, variables.tf, outputs.tf
# - ansible/playbook.yml, tasks/main.yml, handlers/main.yml
#
# Files skipped (change each run):
# - ansible/templates/config.json (contains encrypted secrets)
# - ansible/inventory/secrets.yml (random salt in ansible-vault)
```

**See [backend/INTEGRATION_TESTS.md](backend/INTEGRATION_TESTS.md) for details.**

### Before Committing

```bash
# 1. Run all tests
bun test                    # Must pass: 216/216
bun run test:integration    # Must pass: 56/56

# 2. Lint and format
bun run lint:fix
bun run format

# 3. Update golden files if output changed intentionally
bun run test:golden
```

## CLI Usage

### Basic Commands

```bash
# From anywhere (using wrapper script)
./conductor help
./conductor plugin list
./conductor plugin import plugins/homebridge
./conductor plugin config set homebridge hostname myhost
./conductor secret set homebridge api_key secret123
./conductor plugin generate homebridge
./conductor system vault-password

# From backend directory
bun run src/cli/index.ts plugin list
bun run dev -- plugin list
```

### Common Workflows

**Setting up a plugin**:
```bash
# 1. Import
./conductor plugin import plugins/homebridge

# 2. Configure system-wide settings
./conductor system config set dns.primary 192.168.0.1
./conductor system config set dns.fallback "8.8.8.8 1.1.1.1"
./conductor system config set routing.internal_gateway 192.168.0.254

# 3. Configure plugin
./conductor plugin config set homebridge vmid 2110
./conductor plugin config set homebridge hostname iot
./conductor plugin config set homebridge container_ip "192.168.0.110/24"
# ... (see CLI_USAGE.md for full example)

# 4. Set secrets
./conductor secret set homebridge api_key "your_key"

# 5. Generate
./conductor plugin generate homebridge
```

**Working with secrets**:
```bash
# View encrypted secrets file
ansible-vault view /tmp/conductor/plugins/homebridge/generated/ansible/inventory/secrets.yml \
  --vault-password-file=<(./conductor system vault-password)

# Secrets are:
# - Encrypted in database (AES-256-GCM)
# - Encrypted on disk (Ansible Vault)
# - Never written as plaintext to generated files
```

**See [CLI_USAGE.md](CLI_USAGE.md) for comprehensive examples.**

## Making Changes

### Code Organization (Rule 10.1)

Separate functions by responsibility:

- **Policy** (validation, no side effects)
- **Planning** (decision logic, no I/O)
- **Execution** (database/filesystem/network)
- **Orchestration** (coordinates the above)

**Example**:
```typescript
// Policy - pure validation
export function isValidManifest(manifest: unknown): boolean { ... }

// Execution - performs I/O
export async function readPluginManifest(path: string): Promise<Manifest> { ... }

// Orchestration - coordinates
export async function importPlugin(options: ImportOptions): Promise<ImportResult> {
  // 1. Validate (policy)
  if (!isValidDirectory(options.sourcePath)) { ... }

  // 2. Execute
  const manifest = await readPluginManifest(...);
  await copyFiles(...);
  await insertToDb(...);

  // 3. Return
  return { success: true, ... };
}
```

### Adding New Features

1. **Read design docs** in `design/` directory
2. **Write tests first** (TDD approach)
3. **Follow CLAUDE.md standards**
4. **Update documentation**
5. **Update golden files if output changes**

### Database Changes

```bash
# 1. Update schema in src/db/schema.ts
# 2. Generate migration
bunx drizzle-kit generate

# 3. Run migration
bun run db:migrate

# 4. View database
bun run db:studio    # Web UI at http://localhost:4983
```

### Adding New Commands

```typescript
// 1. Create handler in src/cli/commands/
export async function handleNewCommand(args: string[]): Promise<CommandResult> {
  // Validate, execute, return result
}

// 2. Register in src/cli/index.ts
import { handleNewCommand } from './commands/new-command';

// In runCli():
if (parsed.command === 'new-command') {
  return handleNewCommand(parsed.args);
}

// 3. Update help text
// 4. Add tests in src/cli/cli.test.ts
// 5. Update documentation (CLI_USAGE.md, backend/README.md)
```

## Git Workflow

### Committing Files

**Always commit**:
- ✅ All source code (`src/**/*.ts`)
- ✅ Test files (`**/*.test.ts`)
- ✅ Golden reference files (`test-fixtures/golden/**/*`)
- ✅ Canonical test config (`test-fixtures/test-values.yml`)
- ✅ Documentation (`*.md`)
- ✅ Configuration (`package.json`, `tsconfig.json`, etc.)

**Never commit**:
- ❌ Compiled output (`dist/`, `build/`)
- ❌ Database files (`*.db`, `*.db-shm`, `*.db-wal`)
- ❌ Test artifacts (`test-debug.db*`, `test-fixtures/*.db*`)
- ❌ Generated output (`/tmp/conductor/*`)
- ❌ Node modules (`node_modules/`)
- ❌ IDE files (`.vscode/`, `.idea/`)

**Check before committing**:
```bash
# Run tests
bun test && bun run test:integration

# Check git status
git status

# Review changes
git diff

# Stage specific files (preferred over git add -A)
git add src/cli/commands/new-command.ts
git add src/cli/commands/new-command.test.ts

# Commit with descriptive message
git commit -m "Add new-command for managing plugins

Co-Authored-By: Claude Opus 4.6 <noreply@anthropic.com>"
```

### Golden Files and Git

**Golden files MUST be committed** because:
- They are the source of truth for regression tests
- CI needs them to detect regressions
- Code reviewers need to see what output changed
- They document expected output structure

**When to update golden files**:
```bash
# Changed template output intentionally?
bun run test:golden    # Regenerate golden files
git add test-fixtures/golden/
git commit -m "Update golden files for new template structure"

# Tests failing unexpectedly?
bun run test:integration    # Review diff in output
# Fix the bug that caused output change
# Golden files stay the same (they caught the regression!)
```

## Quick Reference

### Daily Development

```bash
# Start work
cd conductor/backend
bun test --watch        # Run tests in watch mode

# Make changes
vim src/...

# Before commit
bun test && bun run test:integration
bun run lint:fix
```

### Common Tasks

```bash
# View database
bun run db:studio

# Check generated output
ls -la /tmp/conductor/plugins/*/generated/

# Decrypt secrets
ansible-vault view /tmp/conductor/plugins/homebridge/generated/ansible/inventory/secrets.yml \
  --vault-password-file=<(./conductor system vault-password)

# Clean test artifacts
rm -f conductor.db* test-debug.db*
rm -rf /tmp/conductor/
```

### Getting Help

```bash
# CLI help
./conductor help
./conductor plugin --help

# View documentation
open CLI_USAGE.md          # CLI patterns and workflows
open backend/README.md     # Architecture details
open SETUP.md             # Installation guide
open INTEGRATION_TESTS.md # Testing guide
```

## Additional Resources

- [SETUP.md](SETUP.md) - Installation and prerequisites
- [CLI_USAGE.md](CLI_USAGE.md) - Command patterns and workflows
- [backend/README.md](backend/README.md) - Architecture and API reference
- [backend/INTEGRATION_TESTS.md](backend/INTEGRATION_TESTS.md) - Testing guide
- [CLAUDE.md](CLAUDE.md) - Engineering standards
- [design/](design/) - Design documents and decisions

## Troubleshooting

**Tests failing after pulling changes**:
```bash
# Regenerate database
bun run db:migrate

# Update dependencies
bun install

# Re-run tests
bun test
bun run test:integration
```

**"Golden files differ" errors**:
```bash
# Review what changed
bun run test:integration 2>&1 | grep -A20 "Golden File"

# If changes are intentional, update golden files
bun run test:golden
git add test-fixtures/golden/
```

**Database locked**:
```bash
# Kill processes
pkill -f conductor

# Remove lock files
rm -f conductor.db-shm conductor.db-wal
```
