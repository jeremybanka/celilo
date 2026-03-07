# Technical Design: Security Model

## Status
🚧 **DRAFT** - Not yet reviewed

## Document Purpose

This document defines Conductor's security architecture, covering:
1. **Plugin Isolation**: How plugins are sandboxed and prevented from interfering with each other
2. **Authentication & Authorization**: How Conductor authenticates requests and authorizes actions
3. **Secrets Management**: Encryption, key management, and secure secrets storage
4. **Network Security**: VLAN isolation, firewall rules, and traffic control
5. **Code Execution Safety**: What code plugins can execute and where

## Related Documents
- [Plugin Lifecycle](./TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md) - References secrets encryption and X-Conductor-Auth tokens
- [Bootstrap & Initial Setup](./TECHNICAL_DESIGN_BOOTSTRAP.md) - Initial security setup

## Security Principles

1. **Least Privilege**: Plugins and services only get the minimum permissions they need
2. **Defense in Depth**: Multiple layers of security (network, process, filesystem)
3. **Fail Secure**: When in doubt, deny access
4. **Auditability**: All security-relevant actions are logged
5. **Transparency**: Security configs are visible and inspectable

## 1. Plugin Isolation & Sandboxing

### Container-Level Isolation

Each plugin runs in its own LXC container with:
- Separate filesystem namespace
- Separate network namespace
- Resource limits (CPU, memory, disk)
- No direct access to host filesystem

### Plugin API Service Isolation

Plugin API services run on the management server but are isolated via:
- Separate system users per plugin
- Restricted filesystem permissions
- Database access controls (TODO: define)
- Process resource limits

**QUESTION**: Should plugin API services run in their own containers on the management server?

<!-- COMMENT
Answer: I don't know. This is extremely heavy. I would like to defer this decision. I think for now we're going to run on the management server and just rely on vetting plugins.
-->

### Code Execution Restrictions

**Where can plugins execute code?**
- ❌ Management server (except API services)
- ✅ Target LXC containers (via Ansible)
- ✅ Build scripts (on management server during "generating" phase)

<!-- COMMENT
Yes, all the above. At least for now.
-->

**Build script sandboxing** (TODO: define):
- Run as non-root user
- Chroot jail?
- Resource limits
- Timeout enforcement

<!-- COMMENT
Not going to worry about this for now. On Mgmt server
-->

### Plugin Integrity Verification

Conductor provides cryptographic verification of plugin packages to detect tampering, missing files, and unauthorized modifications.

#### Package Signing and Verification

**Signing Process:**
1. Plugin author builds package with `conductor plugin build`
2. System computes xxHash64 checksums for all files
3. Checksums JSON is signed with HMAC-SHA256 using master key
4. Package (.netapp) contains: plugin files + checksums.json + signature.sig

**Verification Process:**
1. On import, signature is verified **before** parsing checksums
2. Checksums are verified against all files in package
3. Extra files not in checksums are rejected
4. Verified checksums + signature stored in `plugin_integrity` table

**Security Properties:**
- **Authenticity**: Only someone with master key can create valid signatures
- **Integrity**: Any modification to checksums.json is detected
- **Completeness**: Missing files are detected
- **Cleanliness**: Extra files (malware, backdoors) are detected

#### Runtime Integrity Auditing

**Command:** `conductor plugin audit <plugin-id>`

**What it detects:**
- **Modified files**: Checksums don't match stored values
- **Missing files**: Files in checksums but not on disk
- **Extra files**: Files on disk but not in checksums

**When to audit:**
- Before deploying plugin infrastructure
- After system updates or maintenance
- As part of security incident response
- Periodically via cron job

**Limitations:**
- Only works for package-imported plugins (not directory imports)
- Doesn't prevent time-of-check/time-of-use races
- Doesn't verify plugin logic correctness

#### Key Management

**Master Key:**
- Used for HMAC-SHA256 signing of plugin packages
- Also used for encrypting secrets in database (see Section 3)
- Stored in platform-specific secure location:
  - Linux: `/var/lib/conductor/master.key`
  - macOS: `~/Library/Application Support/conductor/master.key`
  - Override: `CONDUCTOR_MASTER_KEY_PATH` environment variable
- Generated automatically on first run if not exists
- **Critical**: Backup this key securely - without it, packages can't be verified

**Key Rotation:**
- Phase 0: Not supported (single key for lifetime)
- Future: Can add key versioning and rotation
- Workaround: Re-import and re-build all packages with new key

#### Design Decisions

**Why xxHash64 for checksums?**
- ~10x faster than MD5/SHA256
- Good collision resistance for file integrity
- Checksums protected by HMAC signature anyway

**Why HMAC-SHA256 for signing?**
- Simpler than GPG (no key distribution, expiration, web-of-trust)
- Adequate for Phase 0 (single-user, local deployment)
- Symmetric key easier to manage than asymmetric keypairs

**Why fail-fast verification?**
- Security: Verify signature before trusting any data
- Performance: Don't waste time on tampered packages
- UX: Clear immediate error on signature failure

**Why store checksums in database?**
- Enables runtime auditing without re-parsing package
- Database as source of truth for integrity state
- Cascade deletion when plugin removed

## 2. Authentication & Authorization

<!-- COMMENT
Okay, so when conductor first starts, it will need username and password. default admin/admin perhaps. Then, when the IDP gets installed, Conductor can begin to use it for auth. It will be able to do OIDC just like any other web app. It will call the IDP functions itself to set up an OIDC app for itself and then create a user on the authentik server with a password the user specifies. It will also create a `conductor` group and add the user to it. Then it will ask the user to log out and log back in as that user. Now it's using OIDC. Then auth is a breeze: whatever auth token the user has for connecting to its own APIs can also be used to validate against plugin APIs. How does that sound?
-->

### Internal Service Authentication

**X-Conductor-Auth Token**:
- Used for cross-plugin function calls
- Generated by Conductor for each request
- Contains: source_plugin_id, target_plugin_id, timestamp, signature
- Verified by plugin API services before executing functions

<!-- COMMENT
Nope. None of this DIY security.
-->

**Token Generation** (TODO: define):
```typescript
function generateInternalAuthToken(
  sourcePluginId: string,
  targetPluginId: string
): string {
  const payload = {
    source: sourcePluginId,
    target: targetPluginId,
    timestamp: Date.now(),
  };

  // Sign with Conductor's internal key
  const signature = hmac(INTERNAL_AUTH_KEY, JSON.stringify(payload));

  return Buffer.from(JSON.stringify({ ...payload, signature })).toString('base64');
}
```

**Token Verification** (TODO: define):
Plugin API services must verify:
1. Token signature is valid
2. Token hasn't expired (max age: 30 seconds?)
3. Target plugin matches this service
4. Source plugin has permission to call this function

### User Authentication

**Management UI**:
- Session-based authentication
- Can integrate with Authentik for SSO (after Authentik is installed)
- Bootstrap mode: initial admin account with generated password

**API Access**:
- API keys for automation
- Same permissions model as UI users

### Authorization Model

**Roles** (TODO: define):
- Admin: Full access to all plugins and system settings
- Operator: Can deploy/configure plugins but not change system settings
- Viewer: Read-only access

<!-- COMMENT
Over-designed for now. One role. Admin.
-->

**Permissions** (TODO: define):
- plugin.import
- plugin.configure
- plugin.deploy
- plugin.uninstall
- system.configure
- secrets.view (should this even exist?)

<!-- COMMENT
Over-designed.
-->

## 3. Secrets Management

### Encryption at Rest

**Secrets Table**:
```typescript
export const secrets = sqliteTable('secrets', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  plugin_id: text('plugin_id').notNull(),
  key: text('key').notNull(),
  value: blob('value').notNull(), // Encrypted with AES-256-GCM
  created_at: integer('created_at', { mode: 'timestamp' }).notNull(),
  updated_at: integer('updated_at', { mode: 'timestamp' }).notNull(),
});
```

**Encryption Algorithm**: AES-256-GCM
- Authenticated encryption (prevents tampering)
- Unique IV per secret
- Additional authenticated data (AAD): plugin_id + key

**Encryption Implementation** (TODO: refine):
```typescript
import { randomBytes, createCipheriv, createDecipheriv } from 'crypto';

function encryptSecret(
  plaintext: string,
  pluginId: string,
  key: string
): Buffer {
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-gcm', CONDUCTOR_SECRET_KEY, iv);

  // Use plugin_id + key as additional authenticated data
  cipher.setAAD(Buffer.from(`${pluginId}:${key}`));

  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final()
  ]);

  const authTag = cipher.getAuthTag();

  // Format: [iv(16 bytes)][authTag(16 bytes)][ciphertext]
  return Buffer.concat([iv, authTag, encrypted]);
}
```

<!-- COMMENT
Great.
-->

### Key Management

**CONDUCTOR_SECRET_KEY**:
- 256-bit encryption key
- **Source** (TODO: decide):
  - Option A: Generated during bootstrap, stored in `/etc/conductor/master.key` with 0600 permissions
  - Option B: Provided via environment variable (12-factor app style)
  - Option C: External key management service (KMS) - overkill?

<!-- COMMENT
Option A. Can change later.
-->

**Key Rotation** (TODO: design):
- How do we rotate the master key?
- Re-encrypt all secrets with new key?
- Support multiple key versions?

<!-- COMMENT
Defer this question.
-->

**Backup Considerations**:
- Database backups contain encrypted secrets
- Need master key to restore
- Key must be backed up separately and securely

<!-- COMMENT
Defer this question.
-->

### Secrets in Transit

**Between Conductor and Plugin API Services**:
- Local communication (localhost)
- HTTPS not required (same machine)
- Protected by X-Conductor-Auth token

<!-- COMMENT
Protected by `Authorization: Bearer` probably?
-->

**Between Conductor and Target Containers**:
- SSH/Ansible uses SSH keys
- Secrets passed as environment variables to Ansible
- Not written to disk on management server

<!-- COMMENT
Great.
-->

**Between Plugin API Services and External Services**:
- HTTPS required for external APIs (e.g., Authentik API)
- Plugin API service validates TLS certificates

<!-- COMMENT
Ok
-->

### 3.3 Layer 2: Ansible Vault Encryption

In addition to database encryption (Layer 1), Conductor implements **Ansible Vault encryption** as a second layer for generated Ansible configurations.

**Two-Layer Encryption Architecture**:

| Layer | Scope | Algorithm | Purpose |
|-------|-------|-----------|---------|
| **Layer 1** | Database secrets table | AES-256-GCM | Protect secrets at rest in database |
| **Layer 2** | Generated Ansible configs | Ansible Vault (AES-256) | Protect secrets in generated files |

**Why Two Layers?**

1. **Defense in Depth**: Multiple encryption boundaries
2. **Different Threat Models**:
   - Layer 1: Protects against database file theft
   - Layer 2: Protects generated configs (supports "ejector button")
3. **Tool Integration**: Ansible Vault integrates seamlessly with Ansible playbooks
4. **Separation of Concerns**: Database security vs. generated file security

**Ansible Vault Password Derivation**:

The vault password is derived deterministically from the master key:

```typescript
import { createHash } from 'crypto';

function deriveVaultPassword(masterKey: Buffer): string {
  const hash = createHash('sha256');
  hash.update('ansible-vault:');
  hash.update(masterKey);
  return hash.digest('hex');
}
```

**Benefits of Deterministic Derivation**:
- **Automation-Friendly**: No interactive password prompts needed
- **Deterministic**: Same master key always produces same vault password
- **Single Secret**: Only need to manage master key file
- **Recovery**: Vault password recoverable from master key backup

**Security Boundary**: The master key file is the single security boundary. Anyone with read access to the master key can:
- Decrypt database secrets (Layer 1)
- Derive vault password (Layer 2)
- Decrypt Ansible secrets

**Generated secrets.yml (Ansible Vault encrypted)**:

```yaml
# This file is encrypted with ansible-vault
$ANSIBLE_VAULT;1.1;AES256
66386439653037336366393464373265356433...
```

**Usage in Ansible Playbooks**:

```yaml
# playbook.yml
- name: Configure service
  hosts: app_servers
  vars_files:
    - secrets.yml  # Automatically decrypted by Ansible Vault
  tasks:
    - name: Configure API key
      lineinfile:
        path: /etc/app/config.yaml
        line: "api_key: {{ api_key }}"  # From encrypted secrets.yml
```

**Ejector Button Support**:

After setup, users can manage secrets directly:
```bash
# View encrypted secrets
ansible-vault view generated/ansible/secrets.yml --vault-password-file <(echo "$VAULT_PASSWORD")

# Edit encrypted secrets
ansible-vault edit generated/ansible/secrets.yml --vault-password-file <(echo "$VAULT_PASSWORD")

# Run playbook directly (without Conductor)
ansible-playbook playbook.yml --vault-password-file <(echo "$VAULT_PASSWORD")
```

**Production Recommendations**:
- Store master key in secure location (`/var/lib/conductor/master.key` with 0600 permissions)
- Back up master key separately from database
- Consider external KMS for master key in high-security environments

### 3.4 Template Resolution Strategy Differences

Conductor uses different secret injection strategies for Ansible vs Terraform based on each tool's native capabilities.

**Ansible: Variable References + Encrypted Secrets File**

Ansible has native Vault encryption, so templates reference variables that are resolved at runtime:

```yaml
# Generated playbook (uses Ansible variables)
- name: Configure database
  hosts: db_servers
  vars_files:
    - secrets.yml  # Encrypted with Ansible Vault
  tasks:
    - name: Set database password
      postgresql_user:
        name: appuser
        password: "{{ db_password }}"  # From encrypted secrets.yml
```

**Generated secrets.yml** (Ansible Vault encrypted):
```yaml
# Encrypted with ansible-vault (Layer 2)
db_password: "supersecret123"
api_key: "sk-1234567890abcdef"
smtp_password: "emailpass456"
```

**Security Properties**:
- ✅ Secrets never in plaintext in generated files
- ✅ Encrypted file can be version controlled (if vault password kept separate)
- ✅ Standard Ansible workflow (ansible-vault edit secrets.yml)
- ✅ Supports "ejector button" - users can manage directly

**Terraform: Variable Declarations + Environment Variables**

Terraform lacks native secret management, so Conductor uses environment variables:

**Generated variables.tf**:
```hcl
variable "proxmox_api_token" {
  type      = string
  sensitive = true
  description = "Proxmox API token (passed via TF_VAR_proxmox_api_token)"
}

variable "db_password" {
  type      = string
  sensitive = true
  description = "Database password (passed via TF_VAR_db_password)"
}
```

**Generated main.tf**:
```hcl
provider "proxmox" {
  pm_api_url   = "https://proxmox.example.com:8006/api2/json"
  pm_api_token = var.proxmox_api_token  # No plaintext
}

resource "lxc_container" "db" {
  # ...
  environment = {
    DB_PASSWORD = var.db_password  # No plaintext
  }
}
```

**Conductor Execution**:
```typescript
// Inject secrets as environment variables
const secrets = await getPluginSecrets(pluginId);
const env = {
  ...process.env,
  TF_VAR_proxmox_api_token: secrets.proxmox_api_token,
  TF_VAR_db_password: secrets.db_password,
};

await exec('terraform apply', { env, cwd: terraformDir });
```

**Security Properties**:
- ✅ Secrets never in generated `.tf` files
- ✅ Safe to version control generated configs (after ejector button)
- ✅ Standard Terraform pattern (TF_VAR_* environment variables)
- ✅ Supports "ejector button" - users can manage secrets externally

**Comparison Table**:

| Aspect | Ansible | Terraform |
|--------|---------|-----------|
| **Secret Storage** | Encrypted file (secrets.yml) | Environment variables (TF_VAR_*) |
| **Encryption** | Ansible Vault (AES-256) | N/A (not in files) |
| **Resolution Time** | Runtime (by Ansible) | Runtime (by Terraform from env) |
| **Generated Files** | Variables only (`{{ var }}`) | Variables only (`var.name`) |
| **Plaintext Risk** | None (encrypted file) | None (not in files) |
| **Ejector Button** | Edit with `ansible-vault edit` | Manage via external systems |
| **Native Support** | Yes (Ansible Vault built-in) | No (external secret management) |

**Why Different Strategies?**
- **Ansible**: Leverage built-in Vault encryption for secure file-based secrets
- **Terraform**: Use environment variables since no native secret management exists
- **Goal**: Never write plaintext secrets to any generated file
- **Result**: Both approaches support "ejector button" while maintaining security

## 4. Network Security

### VLAN Architecture

**VLAN Segmentation** (from HOME_LAB_GUIDE.md):
- Home: 192.168.0.0/24 - Home devices, management access
- DMZ: 10.0.10.0/24 - Public-facing services (DNS)
- App: 10.0.20.0/24 - Internal applications (Grafana, etc.)
- Secure: 10.0.30.0/24 - Sensitive services (Authentik)

<!-- COMMENT
Configurable IP address ranges, but yes.
-->

**Management Server**:
- Resides in Home network
- Has routes to all VLANs
- Containers cannot initiate connections to management server

<!-- COMMENT
yes.
-->

### Firewall Rules

**Default Policy**:
- Initial implementation: ACCEPT (permissive)
- Future: DENY ALL, then allow specific flows

**Allowed Traffic** (reference implementation):
```
Home → DMZ: SSH (management), DNS queries
Home → App: SSH (management), HTTP/HTTPS (access apps)
Home → Secure: SSH (management), HTTP/HTTPS (access IDP)

DMZ → Internet: DNS queries (53), ACME HTTP (80)
App → DMZ: DNS queries (53)
App → Secure: HTTP/HTTPS (IDP authentication)

Secure → Internet: SMTP (25, 587) for email
Secure → DMZ: DNS queries (53)

Management Server → All: SSH (22), HTTP/HTTPS (plugin APIs)
All → Management Server: BLOCKED (except response traffic)
```

Note: Current firewall rules in `ansible/roles/firewall/templates/iptables-rules.v4.j2` provide baseline security.

**Container-to-Container**:
- Containers in same VLAN can communicate
- Cross-VLAN requires explicit firewall rule

### VPN Access

**Admin Access**:
- WireGuard VPN for remote access
- VPN clients get access to Home network
- Can then access management UI and SSH to containers

**VPN Plugin**:
- Implemented as `wireguard` plugin
- Provides `vpn` capability
- Generates WireGuard configs for users
- Can integrate with Authentik for user management

## 5. Audit Logging

### What Gets Logged

**Security Events**:
- User login/logout
- Failed authentication attempts
- Plugin installation/uninstallation
- Configuration changes
- Secret access (who accessed which secret when)
- Cross-plugin function calls
- Privilege escalations

**Log Storage**:
- SQLite table: `audit_logs`
- Fields: timestamp, user_id, action, resource_type, resource_id, details (JSON), ip_address

**Log Retention**:
- Keep logs for 90 days by default
- Option to archive to long-term storage

### Log Access

- Admins can view all logs
- Logs are immutable (append-only)
- Future: User-specific log filtering, granular access controls

## 6. Vulnerability Management

### Dependency Scanning

**Conductor Dependencies**:
- Regular `npm audit` / `bun audit`
- Future: Automated PRs for security updates (Dependabot)

**Plugin Dependencies**:
- Plugin authors responsible for their dependencies
- Conductor can refuse to import plugins with known vulnerabilities (future enhancement)

### Security Updates

**Conductor Updates**:
- Security patches released as minor versions
- Users notified of critical updates
- Future: Auto-update option

**Plugin Updates**:
- Plugins can be updated independently
- Conductor checks if update is safe (schema compatibility)

## 7. Secure Defaults

**On Bootstrap**:
- Strong admin password generated (default: admin/admin for initial setup, then OIDC)
- TLS certificate generated for management UI (future)
- Firewall rules locked down
- No default passwords anywhere

**Plugin Installation**:
- Secrets are randomly generated (high entropy)
- No defaults like "admin/admin"
- All external access requires explicit configuration

## Deferred Topics

The following security topics have been deferred for future versions:

1. **Key Rotation**: Master key rotation strategy and re-encryption process
2. **Certificate Management**: Automated TLS certificate management for management UI (currently HTTP)
3. **Rate Limiting**: API rate limiting and abuse prevention
4. **Session Management**: Detailed session duration, refresh token handling (delegated to OIDC provider)
5. **Multi-tenancy**: Support for multiple users/teams with isolated access (not needed for home lab)
6. **Build Script Sandboxing**: Chroot jails, resource limits for plugin build scripts
7. **Advanced RBAC**: Multiple roles (Operator, Viewer) and granular permissions

## Next Steps

1. Review this document and answer open questions
2. Implement encryption/decryption functions
3. Design X-Conductor-Auth token format and verification
4. Define firewall rules in detail
5. Design audit logging schema
