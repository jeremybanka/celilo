# ACME DNS-01 Challenge Setup with Knot DNS

This guide explains how your Knot DNS server supports ACME DNS-01 challenges for Let's Encrypt certificates.

## Overview

Caddy uses **RFC2136 dynamic DNS updates** with **TSIG authentication** to add temporary TXT records to your DNS zone. This allows Let's Encrypt to verify domain ownership without requiring HTTP access.

**Key Point**: The existing `ddns_lunacycle` TSIG key is reused for ACME challenges. Separate ACL rules restrict what each use case can do:
- ACME: Only TXT records under `_acme-challenge.*`
- DDNS: Only A/AAAA records for `example.net` and `www.example.net`

## Architecture

```
┌─────────────┐     RFC2136 + TSIG      ┌──────────────┐
│   Caddy     │────────────────────────▶│  Knot DNS    │
│ (10.0.10.10)│  Create _acme-challenge │ (188.166...2)│
└─────────────┘         TXT record       └──────────────┘
      │                                          │
      │                                          │
      └──────────────────┬───────────────────────┘
                         │
                   ┌─────▼──────┐
                   │ Let's      │
                   │ Encrypt    │
                   └────────────┘
```

## How It Works

1. **TSIG Key**: A shared secret (`knot_ddns_tsig_secret`) authenticates DNS updates
2. **ACL Rules**: Knot DNS configuration restricts what the key can modify:
   - ACME ACL: Only TXT records under `_acme-challenge.*`
   - DDNS ACL: Only A/AAAA records for apex and www
3. **Certificate Flow**:
   - Caddy requests a certificate from Let's Encrypt
   - Caddy uses RFC2136 to add a TXT record: `_acme-challenge.example.net`
   - Let's Encrypt queries this record to verify domain ownership
   - Certificate is issued
   - Caddy removes the temporary TXT record

## Configuration

### DNS Server Configuration

The Knot DNS configuration is managed by Ansible in `ansible/roles/dns_authoritative/templates/knot.conf.j2`:

```yaml
# Single TSIG Key (shared for DDNS and ACME)
key:
  - id: ddns_lunacycle
    algorithm: hmac-sha256
    secret: "{{ knot_ddns_tsig_secret }}"

# ACME ACL - restricts to TXT records only
acl:
  - id: acme_updates
    address: [ "0.0.0.0/0" ]
    key: ddns_lunacycle
    action: update
    update-type: [ TXT ]
    update-owner: name
    update-owner-match: sub
    update-owner-name: [ _acme-challenge.example.net., _acme-challenge.www.example.net. ]

# DDNS ACL - restricts to A/AAAA records only
acl:
  - id: ddns_updates
    address: [ "0.0.0.0/0" ]
    key: ddns_lunacycle
    action: update
    update-type: [ A, AAAA ]
    update-owner: name
    update-owner-match: equal
    update-owner-name: [ example.net., www.example.net. ]

# Zone uses both ACLs
zone:
  - domain: example.net
    file: example.net.zone
    acl: [ ddns_updates, acme_updates ]
```

### Web Server Configuration

The Caddy configuration is managed by Ansible in `ansible/roles/web_server/templates/caddy.conf.j2`:

```caddyfile
example.net, www.example.net {
    tls {
        dns rfc2136 {
            server 192.0.2.20:53
            key_name ddns_lunacycle
            key_algorithm hmac-sha256
            key {env.DDNS_TSIG_KEY}
        }
    }
    # ... rest of config
}
```

The TSIG key is automatically configured via systemd override at `/etc/systemd/system/caddy.service.d/override.conf`.

### Security Benefits

- `update-type` - Restricts which record types each ACL can modify
- `update-owner-name` - Restricts which domain names can be updated
- `update-owner-match` - Controls subdomain matching (equal vs sub)
- Single key simplifies management while ACLs provide security

## Deployment

Deploy the DNS and web server configurations with Ansible:

```bash
# Deploy DNS server configuration
just ansible-dns

# Deploy web server configuration
just ansible-web
```

## Validation

After deployment, validate that DNS updates and ACME challenges work correctly:

```bash
# Run automated validation tests
just validate-dns
```

This playbook tests:
- Adding TXT records (simulates ACME challenge)
- Verifying TXT records exist
- Removing TXT records
- Updating A records (DDNS functionality)

The validation is safe to run repeatedly and cleans up all test records.

## Monitoring Certificate Issuance

Watch Caddy obtain certificates in real-time:

```bash
ssh root@10.0.10.10
journalctl -u caddy -f
```

You should see:
1. Caddy connects to DNS server via RFC2136
2. Creates `_acme-challenge.example.net` TXT record
3. Let's Encrypt validates the challenge
4. Certificate is issued
5. TXT record is removed

## Troubleshooting

### Automated Diagnostics

Run the validation playbook to test DNS configuration:

```bash
just validate-dns
```

If validation fails, check the output for specific error messages.

### Manual Verification

If you need to manually verify DNS configuration:

```bash
# SSH to DNS server
ssh root@192.0.2.20

# Check configuration syntax
knotc conf-check

# Check zone status
knotc zone-status example.net

# View ACL configuration
knotc conf-read | grep -A 10 acl
```

### Common Issues

**DNS Update Fails**

Check Knot logs:
```bash
ssh root@192.0.2.20
journalctl -u knot -n 50
```

Common causes:
- TSIG key mismatch (check `ansible/inventory/secrets.yml`)
- ACL restrictions too tight (review Knot configuration)
- Firewall blocking port 53 (check firewall rules)

**Certificate Not Issuing**

1. Verify DNS is publicly resolvable:
```bash
dig @8.8.8.8 example.net
```

2. Run validation tests:
```bash
just validate-dns
```

3. Check Caddy logs:
```bash
ssh root@10.0.10.10
journalctl -u caddy -n 100
```

**Testing with Let's Encrypt Staging**

To avoid rate limits during testing, edit `/etc/caddy/caddy.conf` and add:

```caddyfile
{
    acme_ca https://acme-staging-v02.api.letsencrypt.org/directory
}
```

Then reload Caddy:
```bash
systemctl reload caddy
```

## Key Management

### TSIG Secret Location

The TSIG secret is stored in `ansible/inventory/secrets.yml` (encrypted with ansible-vault):

```yaml
knot_ddns_tsig_secret: "base64secrethere=="
```

### Rotating the TSIG Key

To rotate the TSIG key:

```bash
# Generate new secret
openssl rand -base64 32

# Update in vault
ansible-vault edit ansible/inventory/secrets.yml

# Redeploy DNS and web server
just ansible-dns
just ansible-web
```

## Reference

- [Knot DNS Dynamic Updates](https://www.knot-dns.cz/docs/latest/html/operation.html#dynamic-updates)
- [RFC2136 - Dynamic Updates in DNS](https://tools.ietf.org/html/rfc2136)
- [Caddy TLS DNS Challenge](https://caddyserver.com/docs/caddyfile/directives/tls#dns)
- [Let's Encrypt DNS-01 Challenge](https://letsencrypt.org/docs/challenge-types/#dns-01-challenge)
