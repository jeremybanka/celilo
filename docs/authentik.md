<!-- TODO: This is missing QUITE A LOT of documentation -->
# Setting up Authentik

1. What is it?
2. How does it work (briefly)
3. Detailed configuration

## Detailed configuration

### Access Web UI and do

1. Point your browser at https://auth/first-time and go through the wizard to create a new 

(question for claude: is "first-time" the correct path?)

2. **Initial Setup**: Create admin user (first login)

(question for claude: There are many more steps here. Can you outline them? Any chance we can get some screen-shots in here?)

3. **Configure LDAP Outpost**:
   - Go to Admin → Outposts
   - Configure LDAP provider
   - Set Base DN: `dc=ldap,dc=lunacycle,dc=net`

4. **Create Users/Groups**: For mail server authentication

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
