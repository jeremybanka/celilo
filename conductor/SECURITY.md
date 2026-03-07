# Conductor Security Model

This document explains Conductor's security architecture, particularly around secrets management.

## Security Boundary

**The master key file is the security boundary.**

```
┌─────────────────────────────────────────────┐
│ Security Boundary                           │
│                                             │
│  /tmp/conductor/master.key (0600)          │
│  ├─ File permissions: owner read/write only│
│  ├─ 32-byte random key (256 bits)          │
│  └─ Anyone with access can decrypt secrets │
│                                             │
└─────────────────────────────────────────────┘
```

## Vault Password: No Authentication Challenge

**Why `conductor system vault-password` doesn't prompt for a password:**

The vault password is **derived deterministically** from the master key file:

```
conductor system vault-password
    ↓
Read: /tmp/conductor/master.key
    ↓
Derive: SHA-256("ansible-vault:" + master_key)
    ↓
Return: 64-character hex password
```

**Design rationale**:
1. **Automation-friendly** - Scripts can get vault password without interactive prompts
2. **Deterministic** - Same master key always produces same vault password
3. **Single source of truth** - Master key protects both database secrets and Ansible secrets
4. **Standard tooling** - Works with standard `ansible-vault` commands via process substitution

**Security implications**:
- ✅ Anyone with read access to master key can get vault password (by design)
- ✅ Master key protected by file permissions (0600 = owner-only)
- ✅ Useful for automation and CI/CD pipelines
- ⚠️ If master key is compromised, all secrets are compromised

## Two-Layer Secret Encryption

Secrets are encrypted **twice**:

### Layer 1: Database Encryption (AES-256-GCM)

**Storage**: SQLite database (`conductor.db`)
**Algorithm**: AES-256-GCM (Authenticated Encryption)
**Key**: Master key (32 bytes)

```sql
-- secrets table
CREATE TABLE secrets (
  id INTEGER PRIMARY KEY,
  plugin_id TEXT NOT NULL,
  name TEXT NOT NULL,
  encrypted_value TEXT NOT NULL,  -- AES-256-GCM ciphertext
  iv TEXT NOT NULL,                -- Initialization vector (16 bytes)
  auth_tag TEXT NOT NULL,          -- Authentication tag (16 bytes)
  ...
);
```

**Properties**:
- Random IV per secret (different ciphertext for same plaintext)
- Authentication tag prevents tampering
- Master key required for decryption

### Layer 2: Ansible Vault Encryption (AES-256)

**Storage**: `ansible/inventory/secrets.yml` files
**Algorithm**: Ansible Vault (AES-256)
**Key**: Derived from master key via SHA-256

Generated Ansible configurations contain:
```yaml
# ansible/inventory/secrets.yml
$ANSIBLE_VAULT;1.1;AES256
35646166616130633832363334383234306139626264...
6561383035303565323364373934306632336461626562...
```

**Properties**:
- Standard Ansible Vault format
- Works with standard `ansible-vault` tooling
- Vault password derived from master key
- No plaintext secrets on disk

## Attack Surface Analysis

### Threat: Attacker gains read access to filesystem

**Without master key access**:
- ❌ Cannot read database secrets (encrypted with AES-256-GCM)
- ❌ Cannot read Ansible secrets (encrypted with Ansible Vault)
- ❌ Cannot derive vault password

**With master key access** (file permissions compromised):
- ✅ Can decrypt database secrets
- ✅ Can derive vault password and decrypt Ansible secrets
- ✅ **Complete compromise**

**Mitigation**:
- Master key file permissions: `0600` (owner-only)
- Store master key in secure location in production
- Consider HSM or key management service for enterprise

### Threat: Generated files leaked (git, logs, backups)

**Terraform files**:
- ✅ Secrets **fully resolved** as plaintext values
- ⚠️ **Sensitive** - treat as confidential
- 🔒 Recommendation: `.gitignore` generated Terraform files

**Ansible files**:
- ✅ Templates use Jinja2 variables (`{{ secret_name }}`)
- ✅ Secrets file encrypted with Ansible Vault
- ✅ **Safe to commit** (if vault password kept separate)

### Threat: Database file stolen

**Without master key**:
- ❌ Secrets remain encrypted (AES-256-GCM)
- ❌ Cannot decrypt without 32-byte master key

**With master key**:
- ✅ Full access to all secrets

**Mitigation**:
- Master key stored separately from database
- Database can be backed up safely (secrets encrypted)
- Master key must be protected (not backed up in plain form)

## Production Security Recommendations

### 1. Master Key Storage

**Development** (current):
```bash
# Master key location
/tmp/conductor/master.key

# File permissions
-rw-------  1 pbanka  staff  64  master.key  # 0600 (owner-only)
```

**Production** (recommended):
```bash
# Master key location
/etc/conductor/master.key

# File permissions
-rw-------  1 root  root  64  master.key  # 0600 (root-only)

# Additional security
chattr +i /etc/conductor/master.key  # Make immutable (Linux)

# Or use hardware security module (HSM)
export CONDUCTOR_MASTER_KEY_PATH=/dev/hsm/conductor-key
```

### 2. Access Control

**Database access**:
```bash
# conductor.db permissions
-rw-r--r--  1 conductor  conductor  conductor.db  # 0644 (read-only for group)

# Can be read by authorized users (secrets encrypted)
# Cannot be modified (write permissions restricted)
```

**Master key access**:
```bash
# Only conductor service should have read access
sudo chown conductor:conductor /etc/conductor/master.key
sudo chmod 0600 /etc/conductor/master.key
```

### 3. Generated Files

**Terraform** (contains plaintext secrets):
```bash
# .gitignore
/tmp/conductor/plugins/*/generated/terraform/

# File permissions
chmod 0600 generated/terraform/*.tf  # Owner-only read/write
```

**Ansible** (encrypted secrets, safe to share):
```bash
# Can commit to git (secrets encrypted)
git add generated/ansible/

# Vault password never committed
# Access via: conductor system vault-password
```

### 4. Backup Strategy

**Database** (encrypted secrets):
```bash
# Safe to backup (secrets encrypted)
cp conductor.db backups/conductor-$(date +%Y%m%d).db

# Can store in cloud backup (secrets remain encrypted)
```

**Master key** (sensitive):
```bash
# NEVER backup to same location as database
# Store in separate secure location (encrypted)

# Option 1: Hardware token
# Option 2: Key management service (AWS KMS, HashiCorp Vault)
# Option 3: Password manager (1Password, Bitwarden)

# Bad: Storing in same backup
tar czf backup.tar.gz conductor.db master.key  # ❌ Don't do this
```

### 5. Key Rotation

**Rotating master key** (complex, requires re-encryption):
```bash
# 1. Generate new master key
conductor system rotate-master-key  # (Not yet implemented)

# Manual process (Phase 0):
# 1. Export all secrets (decrypted)
# 2. Generate new master key
# 3. Re-encrypt all secrets with new key
# 4. Update all generated Ansible Vault files

# Future: conductor system rotate-key --migrate
```

**Rotating individual secrets**:
```bash
# Simple: just update the secret
conductor secret set homebridge api_key "new_key_value"

# Regenerate configurations
conductor plugin generate homebridge
```

## Using Vault Password Securely

### With Ansible Commands

**Recommended (process substitution)**:
```bash
# View encrypted secrets
ansible-vault view secrets.yml \
  --vault-password-file=<(conductor system vault-password)

# Edit encrypted secrets
ansible-vault edit secrets.yml \
  --vault-password-file=<(conductor system vault-password)

# Run playbook
ansible-playbook playbook.yml \
  --vault-password-file=<(conductor system vault-password)
```

**Alternative (environment variable)**:
```bash
# For scripts/automation
export ANSIBLE_VAULT_PASSWORD=$(conductor system vault-password)
echo "$ANSIBLE_VAULT_PASSWORD" | ansible-playbook playbook.yml \
  --vault-password-file=/dev/stdin
```

**Insecure (never do this)**:
```bash
# ❌ Don't save vault password to file
conductor system vault-password > vault-pass.txt
ansible-vault view secrets.yml --vault-password-file=vault-pass.txt

# ❌ Don't expose in command line
ansible-vault view secrets.yml --vault-password=$(conductor system vault-password)
# (Password visible in process list)
```

### In CI/CD Pipelines

**GitHub Actions**:
```yaml
- name: Deploy with Ansible
  env:
    MASTER_KEY: ${{ secrets.CONDUCTOR_MASTER_KEY }}
  run: |
    # Restore master key from secure secret
    echo "$MASTER_KEY" > /tmp/conductor/master.key
    chmod 0600 /tmp/conductor/master.key

    # Deploy with vault password
    ansible-playbook playbook.yml \
      --vault-password-file=<(conductor system vault-password)
```

**GitLab CI**:
```yaml
deploy:
  script:
    - echo "$CONDUCTOR_MASTER_KEY" > /tmp/conductor/master.key
    - chmod 0600 /tmp/conductor/master.key
    - ansible-playbook playbook.yml --vault-password-file=<(conductor system vault-password)
  variables:
    CONDUCTOR_MASTER_KEY:
      value: $MASTER_KEY_SECRET
      masked: true
```

## Security Checklist

**Development**:
- [x] Master key file permissions: 0600
- [x] Secrets encrypted in database (AES-256-GCM)
- [x] Ansible secrets encrypted (Ansible Vault)
- [x] No plaintext secrets in Ansible templates
- [ ] Master key in `/tmp` (acceptable for dev)

**Production**:
- [ ] Master key in secure location (`/etc/conductor/master.key`)
- [ ] Master key file permissions: 0600 (root-only)
- [ ] Master key backed up separately (encrypted)
- [ ] Generated Terraform files not committed (plaintext secrets)
- [ ] Database backed up regularly (safe, secrets encrypted)
- [ ] Access control enforced (master key, database)
- [ ] Consider HSM for master key storage
- [ ] Key rotation process documented

## Questions?

**Q: Why no password prompt for vault password?**
A: By design - vault password derived from master key for automation. Security boundary is the master key file.

**Q: Can I change the vault password?**
A: No - it's derived deterministically from master key. Rotate master key to change vault password.

**Q: Are generated Terraform files safe to commit?**
A: No - Terraform files contain plaintext secret values. Only Ansible files are safe (encrypted).

**Q: What if someone steals my database?**
A: Secrets remain encrypted. They cannot decrypt without the master key file.

**Q: What if someone steals my master key?**
A: Complete compromise. They can decrypt all secrets (database and Ansible).

**Q: Should I backup the master key?**
A: Yes, but store separately from database and encrypt the backup. Loss of master key = loss of all secrets.
