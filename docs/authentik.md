# Setting up Authentik

## What is Authentik?

Authentik is an open-source identity provider (IdP) that provides:
- **Single Sign-On (SSO)** for web applications
- **LDAP server** for legacy applications (like our mail server)
- **User and group management** with a modern web UI
- **Multi-factor authentication** (TOTP, WebAuthn, etc.)
- **OAuth2/OIDC provider** for modern app integration

In our infrastructure, Authentik serves as:
1. Identity management for all services
2. LDAP provider for mail server authentication
3. SSO portal for web applications

## Architecture

```
┌─────────────────────────────────────────┐
│   Authentik (10.0.20.30)                │
│                                         │
│   ┌─────────────┐   ┌──────────────┐   │
│   │  PostgreSQL │   │    Redis     │   │
│   │  (Database) │   │   (Cache)    │   │
│   └──────┬──────┘   └──────┬───────┘   │
│          │                  │           │
│   ┌──────┴──────────────────┴───────┐   │
│   │   Authentik Server (Web UI)    │   │
│   │   Port: 9000                    │   │
│   └────────────────────────────────┘   │
│          │                              │
│   ┌──────┴──────────────────────────┐   │
│   │   Authentik Worker              │   │
│   │   (Background tasks)            │   │
│   └────────────────────────────────┘   │
│          │                              │
│   ┌──────┴──────────────────────────┐   │
│   │   LDAP Outpost                  │   │
│   │   Port: 389                     │   │
│   │   Base DN: dc=ldap,dc=lunacycle,dc=net │
│   └────────────────────────────────┘   │
└─────────────────────────────────────────┘
         │                 │
         │ HTTP            │ LDAP (389)
         │ (9000)          │
         ↓                 ↓
   Caddy Proxy      Mail Server
   (Web Access)     (User Auth)
```

## Initial Setup

### Step 1: Access Initial Setup Wizard

After Ansible deployment completes, Authentik is accessible via:

```
https://auth.example.net/if/flow/initial-setup/
```

**Note**: The exact path is `/if/flow/initial-setup/` (not just `/first-time`)

### Step 2: Create Admin Account

On first access, you'll see the initial setup wizard:

1. **Set admin credentials:**
   - **Email**: `admin@example.net` (or your preferred admin email)
   - **Password**: Choose a strong password (store in password manager!)

2. **Click "Continue"**

3. **You're now logged in as admin**

### Step 3: Configure LDAP Provider for Mail

The mail server needs LDAP authentication. Set this up in Authentik:

#### 3a. Create LDAP Provider

1. **Navigate**: Applications → Providers
2. **Click**: "Create" → "LDAP Provider"
3. **Configure**:
   ```
   Name: Mail LDAP
   Base DN: dc=ldap,dc=lunacycle,dc=net

   Search mode: Direct querying
   Bind mode: Direct bind

   TLS Server name: (leave empty for plain LDAP)
   Certificate: (leave empty)
   ```

4. **Click "Create"**

#### 3b. Create Application

1. **Navigate**: Applications → Applications
2. **Click**: "Create"
3. **Configure**:
   ```
   Name: Mail Server
   Slug: mail
   Provider: Mail LDAP (select from dropdown)
   Launch URL: https://mail.example.net (optional)
   ```

4. **Click "Create"**

#### 3c. Create LDAP Outpost

1. **Navigate**: Applications → Outposts
2. **Click**: "Create"
3. **Configure**:
   ```
   Name: LDAP Outpost
   Type: LDAP
   Applications: Mail Server (check the box)
   Configuration: (leave defaults)
   ```

4. **Click "Create"**

5. **Verify outpost is running**:
   - Should show green "Healthy" status
   - If not, check Docker logs (see Troubleshooting section)

#### 3d. Create LDAP Service Account

The mail server needs credentials to query LDAP:

1. **Navigate**: Directory → Users
2. **Click**: "Create"
3. **Configure**:
   ```
   Username: ldap-bind
   Name: LDAP Bind Service Account
   Email: ldap-bind@example.net
   Path: users (default)
   Active: ✓ (checked)
   ```

4. **Set password**:
   - Click on the new user
   - Click "Set password"
   - Enter a strong password
   - **Uncheck** "User must reset password" (it's a service account)
   - Save the password

5. **Add to vault**:
   ```bash
   # On management machine
   just manage-secrets
   # Add the credentials:
   # mail_ldap_bind_dn: cn=ldap-bind,ou=users,dc=ldap,dc=lunacycle,dc=net
   # mail_ldap_bind_password: <password-you-just-set>
   ```

### Step 4: Create Mail Users Group (Optional)

For better organization:

1. **Navigate**: Directory → Groups
2. **Click**: "Create"
3. **Configure**:
   ```
   Name: mail_users
   Attributes: {}
   ```

4. **Click "Create"**

### Step 5: Create Your First Mail User

See [`docs/mail-user-setup.md`](mail-user-setup.md) for detailed instructions.

Quick steps:
1. **Navigate**: Directory → Users
2. **Click**: "Create"
3. **Fill in**:
   ```
   Username: yourname
   Name: Your Full Name
   Email: yourname@example.net
   Groups: mail_users (optional)
   Active: ✓
   ```
4. **Set password** for the user
5. **Verify LDAP query** from mail server:
   ```bash
   ssh root@10.0.10.20 "postmap -q yourname@example.net ldap:/etc/postfix/ldap-users.cf"
   ```

## Advanced Configuration

### Default Flows

Authentik comes with pre-configured flows for:
- **Authentication** - Login process
- **Authorization** - Permission granting
- **Enrollment** - User registration
- **Recovery** - Password reset
- **Invalidation** - Logout

For most homelab setups, the defaults work fine. Customize if needed:
1. **Navigate**: Flows & Stages → Flows
2. **Edit** any flow to change behavior

### Branding

Customize the appearance:
1. **Navigate**: System → Tenants
2. **Edit** "authentik-default"
3. **Customize**:
   - Title: "Lunacycle Identity"
   - Branding logo/favicon
   - Flow settings

### Multi-Factor Authentication (MFA)

Enable TOTP for additional security:
1. **Navigate**: Flows & Stages → Stages
2. **Create** → "Authenticator Validation Stage"
3. **Add to login flow**:
   - Navigate: Flows & Stages → Flows → default-authentication-flow
   - Edit → Add stage → Select your TOTP stage

Users can then enroll via: User settings → MFA Devices

### API Access

Generate API token for automation:
1. **Click user icon** (top right) → "Settings"
2. **Navigate**: Tokens
3. **Click**: "Create Token"
4. **Configure**:
   ```
   Identifier: ansible-automation
   Intent: API
   Expiring: ✓ (set expiration or leave unchecked)
   ```
5. **Save token** to vault for Ansible use

## Common Operations

### Managing Users

**Create user:**
1. Directory → Users → Create
2. Fill in username, name, email
3. Set password
4. Add to groups (optional)

**Disable user (don't delete):**
1. Directory → Users → [username]
2. Edit User
3. Uncheck "Active"
4. Update

**Reset user password:**
1. Directory → Users → [username]
2. Set password
3. Check "User must reset password on next login" (optional)

**Delete user:**
1. Directory → Users → [username]
2. Delete (⚠️ permanent - user's mailbox must be deleted separately)

### Managing Groups

**Create group:**
1. Directory → Groups → Create
2. Name: group_name
3. Add users (optional)

**Add user to group:**
1. Directory → Users → [username]
2. Edit User → Groups
3. Add to group

**Useful groups:**
- `mail_users` - All mail users
- `admin_users` - Administrative access
- `web_users` - Web application access

### Checking LDAP Status

**Verify LDAP outpost is running:**
1. Applications → Outposts
2. Check status (should be green "Healthy")

**Test LDAP query from mail server:**
```bash
ssh root@10.0.10.20
ldapsearch -x -H ldap://10.0.20.30:389 \
  -D "cn=ldap-bind,ou=users,dc=ldap,dc=lunacycle,dc=net" \
  -w "<bind-password>" \
  -b "dc=ldap,dc=lunacycle,dc=net" \
  "(mail=user@example.net)"
```

### Viewing Audit Logs

Check who did what:
1. Events → Logs
2. Filter by:
   - User
   - Action type
   - Date range

Useful for tracking:
- Login attempts
- User changes
- Permission changes

### Health Check

```bash
ssh root@10.0.20.30
authentik-health-check
```

### Logs

```bash
# All services
docker compose -f /opt/authentik/docker-compose.yml logs -f

# Specific service
docker compose -f /opt/authentik/docker-compose.yml logs -f server
docker compose -f /opt/authentik/docker-compose.yml logs -f worker
docker compose -f /opt/authentik/docker-compose.yml logs -f ldap
```

### Restart Services

```bash
systemctl restart authentik

# Or via docker-compose
cd /opt/authentik
docker compose restart
```

## Firewall Requirements

From VLAN 10 → VLAN 20:
- Port 9000 (Caddy → Authentik HTTP)
- Port 389 (Mail Server → LDAP)

## Troubleshooting

**Containers won't start:**
```bash
# Check Docker daemon
systemctl status docker

# Check logs
docker compose -f /opt/authentik/docker-compose.yml logs
```

**LDAP not responding:**
```bash
# Check LDAP container
docker ps | grep ldap

# Test LDAP
ldapsearch -H ldap://10.0.20.30 -x -b "dc=ldap,dc=lunacycle,dc=net"
```

**Can't access via Caddy:**
```bash
# Test direct connection
curl http://10.0.20.30:9000/

# Check Caddy proxy
ssh root@10.0.10.10
caddy validate --config /etc/caddy/Caddyfile
journalctl -u caddy -f
```

## Updating Authentik

```bash
# Edit docker-compose.yml with new version
vim /opt/authentik/docker-compose.yml

# Pull new images
cd /opt/authentik
docker compose pull

# Restart
systemctl restart authentik
```


## Backup

### Secrets (Most Important!)
**Secrets are in Ansible vault** - `ansible/inventory/secrets.yml`
- Back this up securely
- Without these, you can't restore Authentik data

### Data Directories
- `/var/lib/authentik/database` - PostgreSQL data
- `/opt/authentik/media` - Uploaded files (user avatars, etc.)
- `/opt/authentik/custom-templates` - Custom templates (if any)

### Backup Script Example
```bash
# Backup secrets (from management machine)
cp ansible/inventory/secrets.yml ~/backups/authentik-secrets-$(date +%Y%m%d).yml

# Backup data (from Authentik container)
ssh root@10.0.20.30
tar czf /tmp/authentik-data-$(date +%Y%m%d).tar.gz /var/lib/authentik /opt/authentik/media
scp /tmp/authentik-data-*.tar.gz management-machine:~/backups/
```
