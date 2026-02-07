# Mail User Setup Guide

## Overview

Users are managed through Authentik LDAP. The mail server queries Authentik for user authentication and mailbox delivery.

## Architecture

```
User creates account in Authentik
           ↓
    Authentik LDAP (10.0.20.30:389)
           ↓
Mail Server queries LDAP for:
  - User existence (ldap-users.cf)
  - Email aliases (ldap-aliases.cf)
  - Authentication (Dovecot LDAP)
           ↓
Postfix delivers to /var/vmail/example.net/<username>/
           ↓
Dovecot serves via IMAP/POP3
```

## Prerequisites

- Authentik running at https://auth.example.net
- Mail server configured with LDAP integration
- LDAP bind credentials in ansible vault

## Step 1: Create User in Authentik

### Via Web UI

1. **Login to Authentik:**
   ```
   https://auth.example.net/if/admin
   ```

2. **Navigate to Directory → Users**

3. **Click "Create User"**

4. **Fill in user details:**
   - **Username**: `newuser` (will become newuser@example.net)
   - **Name**: Full name
   - **Email**: `newuser@example.net`
   - **Groups**: Add to appropriate groups (e.g., "mail_users")
   - **Active**: ✓ Checked

5. **Set password:**
   - Click on the new user
   - Go to "Set password"
   - Enter temporary password
   - ✓ Check "User must reset password on next login" (optional)

### Via CLI (Alternative)

```bash
# Create user via Authentik API
curl -X POST https://auth.example.net/api/v3/core/users/ \
  -H "Authorization: Bearer $AUTHENTIK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "username": "newuser",
    "name": "New User",
    "email": "newuser@example.net",
    "is_active": true
  }'
```

## Step 2: Configure Mail Attributes (if needed)

If you need custom mail routing or aliases, add LDAP attributes in Authentik:

1. **Go to Directory → Users → [username]**
2. **Click "Edit User"**
3. **Scroll to "Attributes" section** (defaults to `{}`)
4. **Add mail-specific attributes in JSON format:**

   **For single alias:**
   ```json
   {
     "mail": "newuser@example.net",
     "mailAlias": "alias@example.net",
     "mailQuota": 1073741824
   }
   ```

   **For multiple aliases:**
   ```json
   {
     "mail": "newuser@example.net",
     "mailAlias": [
       "alias1@example.net",
       "alias2@example.net",
       "firstname.lastname@example.net"
     ],
     "mailQuota": 1073741824
   }
   ```

   **Notes:**
   - **Format**: Valid JSON (use double quotes, proper syntax)
   - **mail**: Primary email address (usually auto-set from Email field)
   - **mailAlias**: String for one alias, array for multiple
   - **mailQuota**: Optional, in bytes (1GB = 1073741824)

5. **Click "Update"** to save

## Step 3: Verify LDAP Configuration

### Test LDAP Query from Mail Server

```bash
# SSH to mail server
ssh root@10.0.10.20

# Test LDAP user lookup (should return OK)
postmap -q newuser@example.net ldap:/etc/postfix/ldap-users.cf

# Expected output:
# newuser@example.net

# Test LDAP connection and search
ldapsearch -x -H ldap://10.0.20.30:389 \
  -D "cn=ldap-bind,ou=users,dc=ldap,dc=lunacycle,dc=net" \
  -w "$(grep bind_password /etc/postfix/ldap-users.cf | cut -d= -f2 | tr -d ' ')" \
  -b "ou=users,dc=ldap,dc=lunacycle,dc=net" \
  "(mail=newuser@example.net)"

# Should return user entry with attributes
```

### Troubleshooting LDAP Queries

If queries fail:

1. **Check LDAP bind credentials:**
   ```bash
   cat /etc/postfix/ldap-users.cf
   # Verify bind_dn and bind_password match Authentik
   ```

2. **Check Authentik LDAP provider:**
   - Go to Applications → Providers
   - Find LDAP provider
   - Verify base DN, bind flow, search settings

3. **Check network connectivity:**
   ```bash
   nc -zv 10.0.20.30 389
   # Should connect successfully
   ```

## Step 4: Create Mailbox Directory (Automatic)

Dovecot automatically creates mailbox directories on first delivery. But you can pre-create:

```bash
ssh root@10.0.10.20

# Create mailbox directory
mkdir -p /var/vmail/example.net/newuser/{cur,new,tmp}
chown -R vmail:vmail /var/vmail/example.net/newuser
chmod -R 700 /var/vmail/example.net/newuser

# Verify
ls -la /var/vmail/example.net/
```

## Step 5: Test Email Delivery

### Test Inbound (Internet → Mail Server)

Send test email from Gmail or another provider to `newuser@example.net`

**Monitor delivery:**
```bash
# Watch logs in real-time
just mail-logs-follow

# Or check recent deliveries
ssh root@10.0.10.20
journalctl -t postfix/smtp -t postfix/lmtp --since "5 min ago"
```

**Expected log flow:**
```
postfix/smtpd: connect from mail-server.example.com
postfix/smtpd: from=<sender@example.com>, to=<newuser@example.net>
postfix/cleanup: message-id=<...>
postfix/qmgr: from=<sender@example.com>, size=1234, nrcpt=1
dovecot/lmtp: saved mail to INBOX
postfix/qmgr: removed
```

**Verify delivery:**
```bash
ssh root@10.0.10.20
ls -la /var/vmail/example.net/newuser/new/
# Should show new message files

# Read message (optional)
cat /var/vmail/example.net/newuser/new/<message-file>
```

### Test Outbound (Mail Server → Internet)

```bash
# Send test from mail server
ssh root@10.0.10.20
echo "Test outbound from newuser" | mail -s "Test" -r newuser@example.net your-email@gmail.com

# Check logs
just mail-check-envelope
# Should show: from=<postmaster@example.net> (sender_canonical working)
```

### Test Authentication (SMTP Submission)

```bash
# Test SMTP AUTH from your machine
# Requires: base64-encoded username:password

# Generate auth string
echo -ne "\0newuser@example.net\0password" | base64

# Test with openssl
openssl s_client -connect mail.example.net:587 -starttls smtp
# Then type:
EHLO test.com
AUTH PLAIN <base64-string-from-above>
# Should respond: 235 2.7.0 Authentication successful
QUIT
```

## Step 6: Configure Email Client

### IMAP Settings (Recommended)

- **Server**: mail.example.net
- **Port**: 993 (IMAP over SSL/TLS)
- **Security**: SSL/TLS
- **Username**: newuser@example.net
- **Password**: (set in Authentik)

### POP3 Settings (Alternative)

- **Server**: mail.example.net
- **Port**: 995 (POP3 over SSL/TLS)
- **Security**: SSL/TLS
- **Username**: newuser@example.net
- **Password**: (set in Authentik)

### SMTP Settings (Outgoing)

- **Server**: mail.example.net
- **Port**: 587 (SMTP with STARTTLS)
- **Security**: STARTTLS
- **Authentication**: Required
- **Username**: newuser@example.net
- **Password**: (set in Authentik)

### Example: Thunderbird Setup

1. **Account Setup:**
   - Your name: New User
   - Email address: newuser@example.net
   - Password: (from Authentik)

2. **Manual Config:**
   - **Incoming**: IMAP, mail.example.net, 993, SSL/TLS, Normal password
   - **Outgoing**: SMTP, mail.example.net, 587, STARTTLS, Normal password
   - **Username**: newuser@example.net (for both)

3. **Test & Verify:**
   - Send test email to yourself
   - Check it appears in Sent folder
   - Verify DKIM signature in headers

## Step 7: Verify Email Authentication

After setup, verify the email passes authentication checks:

1. **Send test to mail-tester.com:**
   ```
   From email client, send to: test-xxxxx@mail-tester.com
   ```

2. **Check score (should be 10/10):**
   - ✓ SPF: Pass
   - ✓ DKIM: Valid signature from example.net
   - ✓ DMARC: Pass
   - ✓ Reverse DNS: mail.example.net

3. **Check headers in received email:**
   ```
   Authentication-Results: ... spf=pass smtp.mailfrom=postmaster@example.net;
                                dkim=pass header.d=example.net;
                                dmarc=pass
   ```

## Troubleshooting

### User Can't Receive Email

1. **Check LDAP query:**
   ```bash
   ssh root@10.0.10.20
   postmap -q newuser@example.net ldap:/etc/postfix/ldap-users.cf
   ```
   - Should return: `newuser@example.net`
   - If empty: User not in LDAP or query misconfigured

2. **Check mail logs:**
   ```bash
   just mail-logs
   ```
   - Look for: `User unknown in local recipient table`
   - Means: LDAP query failed or user doesn't exist

3. **Check Authentik user:**
   - Verify user is Active
   - Verify email address is set
   - Verify user is in correct group (if group filtering enabled)

### User Can't Send Email (Authentication Fails)

1. **Test Dovecot auth:**
   ```bash
   ssh root@10.0.10.20
   doveadm auth test newuser@example.net password
   ```
   - Should return: `passdb: newuser@example.net auth succeeded`
   - If fails: Check LDAP bind, password, or Dovecot LDAP config

2. **Check Dovecot logs:**
   ```bash
   ssh root@10.0.10.20
   journalctl -u dovecot --since "10 min ago"
   ```
   - Look for: `auth failed` or `unknown user`

3. **Verify SASL is enabled:**
   ```bash
   ssh root@10.0.10.20
   postconf smtpd_sasl_auth_enable
   # Should return: yes
   ```

### Mailbox Permission Issues

```bash
ssh root@10.0.10.20

# Fix ownership
chown -R vmail:vmail /var/vmail/example.net/newuser

# Fix permissions
chmod -R 700 /var/vmail/example.net/newuser

# Check
ls -la /var/vmail/example.net/newuser
# Should show: drwx------ vmail vmail
```

### Email Stuck in Queue

```bash
# Check queue
just mail-queue

# View specific message
ssh root@10.0.10.20
postcat -q <queue-id>

# Retry delivery
just mail-flush

# Delete message (if needed)
ssh root@10.0.10.20
postsuper -d <queue-id>
```

## User Management Commands

### List All Mail Users

```bash
# Via LDAP query
ssh root@10.0.10.20
ldapsearch -x -H ldap://10.0.20.30:389 \
  -D "cn=ldap-bind,ou=users,dc=ldap,dc=lunacycle,dc=net" \
  -w "<bind-password>" \
  -b "ou=users,dc=ldap,dc=lunacycle,dc=net" \
  "(mail=*@example.net)" mail
```

### List All Mailboxes

```bash
ssh root@10.0.10.20
ls -la /var/vmail/example.net/
```

### Check Mailbox Size

```bash
ssh root@10.0.10.20
du -sh /var/vmail/example.net/newuser
```

### Delete User Mailbox

**WARNING**: This is permanent!

```bash
ssh root@10.0.10.20

# Backup first (optional)
tar czf /root/backup-newuser-$(date +%Y%m%d).tar.gz /var/vmail/example.net/newuser

# Delete
rm -rf /var/vmail/example.net/newuser

# Also delete from Authentik via web UI or API
```

## Email Aliases

### Add Alias in Authentik

1. **Go to Directory → Users → [username]**
2. **Click "Edit User"**
3. **In "Attributes" section, add:**

   **Single alias:**
   ```json
   {
     "mailAlias": "alias@example.net"
   }
   ```

   **Multiple aliases:**
   ```json
   {
     "mailAlias": [
       "alias1@example.net",
       "alias2@example.net",
       "firstname.lastname@example.net"
     ]
   }
   ```

4. **Click "Update"**

### Test Alias

```bash
# Query alias
ssh root@10.0.10.20
postmap -q alias@example.net ldap:/etc/postfix/ldap-aliases.cf

# Should return: newuser@example.net
```

**Note**: If the alias doesn't work immediately, wait ~30 seconds for LDAP cache to refresh, or restart Postfix: `ssh root@10.0.10.20 'systemctl reload postfix'`

## Quick Reference

```bash
# Create user in Authentik → Web UI or API
# Wait ~1 minute for LDAP sync

# Verify user
ssh root@10.0.10.20 "postmap -q newuser@example.net ldap:/etc/postfix/ldap-users.cf"

# Send test email
echo "Test" | mail -s "Test" newuser@example.net

# Check logs
just mail-logs

# Check mailbox
ssh root@10.0.10.20 "ls -la /var/vmail/example.net/newuser/new/"

# Configure email client:
# IMAP: mail.example.net:993 (SSL/TLS)
# SMTP: mail.example.net:587 (STARTTLS)
```

## Security Notes

- **Passwords**: Stored in Authentik, never in plaintext
- **LDAP bind**: Uses dedicated service account (mail_ldap_bind_dn)
- **TLS**: All connections encrypted (IMAPS, SMTP with STARTTLS)
- **Authentication**: Required for SMTP submission (port 587)
- **Mailbox isolation**: Each user has private directory (mode 700)

## Automation (Future)

Consider creating an Ansible playbook for user provisioning:

```yaml
# ansible/mail-user-create.yml
- name: Create mail user
  hosts: localhost
  vars_prompt:
    - name: username
      prompt: "Username (without @domain)"
    - name: fullname
      prompt: "Full name"
    - name: password
      prompt: "Initial password"
      private: yes

  tasks:
    - name: Create user in Authentik via API
      uri:
        url: https://auth.example.net/api/v3/core/users/
        method: POST
        headers:
          Authorization: "Bearer {{ authentik_api_token }}"
        body_format: json
        body:
          username: "{{ username }}"
          name: "{{ fullname }}"
          email: "{{ username }}@example.net"
          is_active: true
```

Run with:
```bash
ansible-playbook mail-user-create.yml
```
