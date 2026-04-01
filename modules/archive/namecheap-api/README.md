# Namecheap Domain Registrar Module

Manages domain registrar configuration via the Namecheap API. Provides the `dns_registrar` capability for automated nameserver management.

## Prerequisites

- A Namecheap account with at least one domain
- The Gmail module deployed (for email verification on first login)

## Setup

### 1. Deploy Gmail (for email verification)

Namecheap triggers email verification when logging in from a new browser. The Gmail module reads verification codes automatically.

```bash
conductor module import modules/gmail
conductor module deploy gmail
```

You'll need a Google Cloud project with Gmail API enabled and OAuth2 credentials. See the [Gmail module README](../gmail/README.md).

### 2. Deploy Namecheap

```bash
conductor module import modules/namecheap
conductor module deploy namecheap
```

You'll be prompted for:
- **Password** — Your Namecheap account password
- **Username** — Your Namecheap account username

The deploy will:
1. Open a browser to log into Namecheap
2. If email verification is triggered, read the code from Gmail and enter it automatically
3. Save session cookies for future use (subsequent deploys skip login)

### 3. Deploy dns-external

Once namecheap is deployed, dns-external can use it:

```bash
conductor module deploy dns-external
```

This will:
1. Create/manage VPS infrastructure (Terraform)
2. Enable Namecheap API access and whitelist the VPS IP
3. Configure Knot DNS on the VPS (Ansible)
4. Register glue records (ns1/ns2.yourdomain.org)
5. Set custom nameservers at Namecheap
6. Verify SOA and NS propagation

## How It Works

### Cookie Persistence

After the first successful login, browser cookies are saved. Subsequent deploys and hook runs reuse these cookies, skipping the login + email verification flow entirely. Cookies are stored at:

```
~/Library/Application Support/conductor/modules/namecheap/cookies.json  (macOS)
/var/lib/conductor/modules/namecheap/cookies.json                       (Linux)
```

If cookies expire, the module automatically logs in again.

### API Access Setup

The `container_created` hook (triggered when dns-external deploys) uses Namecheap's internal API to:
1. Enable API access (`/api/v1/ncpl/apiaccess/ui/On`) — returns the API key
2. Whitelist the VPS IP (`/api/v1/ncpl/apiaccess/ui/AddIpAddress`)

These calls use saved session cookies, not Playwright — fast and reliable.

### Registrar-Agnostic Architecture

dns-external doesn't contain Namecheap-specific code. The namecheap module provides:
- **Capability data** — username, API endpoint, domain list
- **Capability secrets** — API key, password
- **Ansible tasks** — `ansible/tasks/set-nameservers.yml` (copied into dns-external's generated output)

A future Cloudflare or Route53 module would provide the same `dns_registrar` capability with different Ansible tasks.

## Troubleshooting

### "Namecheap requires email verification"

**Cause:** New browser session triggered device verification.

**Fix:** Ensure the Gmail module is deployed:
```bash
conductor capability list  # Should show email_reader
conductor module deploy namecheap
```

### "API returned HTTP 401"

**Cause:** Session cookies expired.

**Fix:** The module will automatically re-login. If it persists:
```bash
# Delete stale cookies
rm ~/Library/Application\ Support/conductor/modules/namecheap/cookies.json
conductor module deploy namecheap
```

### "Object exists" during glue record registration

**Cause:** Glue records (ns1/ns2.domain) were already registered from a previous deploy.

**Fix:** This is handled automatically — the error is ignored. The subsequent `setCustom` call should succeed.

### "Two nameservers are required"

**Cause:** Namecheap requires at least 2 nameservers for custom NS records.

**Fix:** The module registers both ns1 and ns2 pointing to the same VPS IP. This is standard practice for single-server setups.

### "Parameter TLD is Missing"

**Cause:** The domain name wasn't split correctly into SLD/TLD parts.

**Fix:** Ensure `primary_domain` is set in system config:
```bash
conductor system config get primary_domain
```

### Manual API Key Configuration

If automated login doesn't work, you can provide the API key manually:

1. Log into Namecheap at https://ap.www.namecheap.com/settings/tools/apiaccess/
2. Enable API access and note the API key
3. Whitelist your VPS IP
4. Set the key:
```bash
conductor secret set namecheap api_key <your-key>
```
