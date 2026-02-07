# Common Operations

## Mail Server

```bash
# Create new mail user
# 1. Create in Authentik UI: https://auth.example.net
# 2. Verify LDAP query works
ssh root@10.0.10.20 "postmap -q user@example.net ldap:/etc/postfix/ldap-users.cf"

# Check mail logs
just mail-logs
just mail-logs-follow  # Real-time

# Check envelope senders (verify sender_canonical)
just mail-check-envelope

# Check mail queue
just mail-queue
just mail-flush  # Retry queue
```

## VPN Tunnel

```bash
# Test Wireguard tunnel
just test-vpn

# Check tunnel status
ssh root@192.168.0.254 'wg show wg1'
ssh root@192.0.2.20 'wg show wg1'
```

## Deployment

```bash
# Deploy specific services
just ansible-dns        # DNS servers
just ansible-mail       # Mail server
just ansible-web        # Web server
just ansible-authentik  # Authentik
just ansible-firewall   # Firewall (briq)

# Deploy everything
just deploy-all
```

## Secrets Management

```bash
# Manage secrets (generate, update, validate)
just manage-secrets

# Edit secrets manually
cd ansible
ansible-vault edit inventory/secrets.yml --vault-password-file .vault_pass
```