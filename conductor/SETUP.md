# Conductor Setup Guide

This guide walks through setting up a development environment for Conductor.

## Prerequisites

### Required

- **Bun** (v1.0+) - JavaScript runtime and package manager
  ```bash
  curl -fsSL https://bun.sh/install | bash
  ```
  Verify: `bun --version`

- **Ansible** (v2.9+) - Required for encrypting secrets with Ansible Vault
  ```bash
  # macOS
  brew install ansible

  # Ubuntu/Debian
  sudo apt-get update && sudo apt-get install -y ansible

  # Other systems
  # See: https://docs.ansible.com/ansible/latest/installation_guide/intro_installation.html
  ```
  Verify: `ansible-vault --version`

- **Terraform** (v1.0+) - For validating generated Terraform code
  ```bash
  # macOS
  brew install terraform

  # Ubuntu/Debian
  wget -O- https://apt.releases.hashicorp.com/gpg | sudo gpg --dearmor -o /usr/share/keyrings/hashicorp-archive-keyring.gpg
  echo "deb [signed-by=/usr/share/keyrings/hashicorp-archive-keyring.gpg] https://apt.releases.hashicorp.com $(lsb_release -cs) main" | sudo tee /etc/apt/sources.list.d/hashicorp.list
  sudo apt-get update && sudo apt-get install terraform

  # Other systems
  # See: https://developer.hashicorp.com/terraform/install
  ```
  Verify: `terraform --version`

### Optional

- **SQLite3** - For manual database inspection (included in most systems)
  ```bash
  sqlite3 --version
  ```

## Quick Setup

```bash
# 1. Clone repository
cd /path/to/conductor

# 2. Install dependencies
cd backend
bun install

# 3. Run database migrations
bun run db:migrate

# 4. Verify setup by running tests
bun test                    # Unit tests (should pass ~216 tests)
bun run test:integration    # Integration tests (should pass 56 tests)

# 5. Test CLI
cd ..
./conductor help
```

## Detailed Setup

### 1. Install System Dependencies

**Bun** (Required for all operations):
```bash
# Install
curl -fsSL https://bun.sh/install | bash

# Add to PATH (if not automatic)
export PATH="$HOME/.bun/bin:$PATH"

# Verify
bun --version
```

**Ansible** (Required for secret encryption):
```bash
# macOS
brew install ansible

# Verify
ansible-vault --version
# Expected: ansible-vault [core 2.9+]
```

**Terraform** (Required for validating generated configs):
```bash
# macOS
brew tap hashicorp/tap
brew install hashicorp/tap/terraform

# Verify
terraform --version
```

### 2. Project Setup

```bash
cd conductor/backend

# Install Node.js dependencies
bun install

# Expected output:
# + drizzle-orm@0.36.4
# + yaml@2.8.2
# + zod@3.24.1
# + @biomejs/biome@1.9.4
# + @types/bun@1.1.14
# + drizzle-kit@0.30.0
# + vitest@2.1.8
```

### 3. Database Initialization

```bash
# Run migrations
bun run db:migrate

# Expected output:
# Running database migrations...
# Migrations completed successfully

# Verify database was created
ls -la conductor.db
# Should show newly created database file
```

### 4. Verify Installation

```bash
# Run all unit tests
bun test

# Expected: 216 passing tests
# Sections: database, manifest, variables, secrets, templates, CLI

# Run integration tests
bun run test:integration

# Expected: 56 passing tests
# Tests full workflow: import → configure → generate

# Test CLI
cd ..
./conductor help

# Should display full help text
```

### 5. Configure Environment (Optional)

```bash
# Custom database location
export CONDUCTOR_DB_PATH=/custom/path/conductor.db

# Custom master key location
export CONDUCTOR_MASTER_KEY_PATH=/secure/path/master.key
```

## Troubleshooting

### "bun: command not found"

**Problem**: Bun is not installed or not in PATH

**Solution**:
```bash
curl -fsSL https://bun.sh/install | bash
# Then restart terminal or:
export PATH="$HOME/.bun/bin:$PATH"
```

### "ansible-vault: command not found"

**Problem**: Ansible is not installed

**Solution**:
```bash
# macOS
brew install ansible

# Ubuntu/Debian
sudo apt-get install ansible

# Verify
ansible-vault --version
```

**Workaround for testing only** (not recommended for production):
You can skip Ansible Vault encryption during development, but secrets will fail to generate. Install Ansible for full functionality.

### Integration Tests Fail with "Module path does not exist"

**Problem**: Homebridge module is not available

**Solution**:
```bash
# Ensure you're in the full conductor repository
ls -la /path/to/conductor/modules/homebridge

# If missing, integration tests will skip homebridge tests automatically
```

### Database Locked Errors

**Problem**: Multiple processes accessing database

**Solution**:
```bash
# Stop any running processes
pkill -f conductor

# Remove WAL files
rm -f conductor.db-wal conductor.db-shm

# Retry operation
```

## Development Workflow

### Running the CLI

```bash
# From conductor root (recommended)
./conductor module list

# From backend directory
bun run src/cli/index.ts module list

# With npm script
bun run dev -- module list
```

### Making Changes

```bash
# 1. Make code changes
# 2. Run linter/formatter
cd backend
bun run lint:fix
bun run format

# 3. Run tests
bun test                    # Unit tests
bun run test:integration    # Integration tests

# 4. If golden files changed intentionally
bun run test:golden         # Update reference files

# 5. Commit changes (tests must pass first)
```

### Database Management

```bash
# View database in browser
bun run db:studio
# Opens http://localhost:4983

# Run migrations
bun run db:migrate

# Generate new migration
bunx drizzle-kit generate

# Manual inspection
sqlite3 conductor.db ".schema"
sqlite3 conductor.db "SELECT * FROM modules;"
```

## Next Steps

- Read [INTEGRATION_TESTS.md](backend/INTEGRATION_TESTS.md) for testing guidelines
- Read [backend/README.md](backend/README.md) for architecture details
- Try the [Quick Start Guide](#quick-start) below

## Quick Start

```bash
# 1. Import a module
./conductor module import modules/homebridge

# 2. Configure it
./conductor system config set dns.primary 192.168.0.1
./conductor module config set homebridge hostname mybridge
./conductor module config set homebridge container_ip 192.168.0.50/24

# 3. Set secrets
./conductor secret set homebridge api_key your_key_here

# 4. Generate infrastructure code
./conductor module generate homebridge

# 5. View generated files
ls -la /tmp/conductor/modules/homebridge/generated/

# 6. Check encrypted secrets
./conductor system vault-password
ansible-vault view /tmp/conductor/modules/homebridge/generated/ansible/inventory/secrets.yml \
  --vault-password-file=<(./conductor system vault-password)
```
