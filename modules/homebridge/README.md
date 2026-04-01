# Homebridge Module

HomeKit bridge for smart home devices, providing iOS/macOS Home app integration for various smart home platforms.

## Supported Platforms

- **VeSync** - VeSync smart plugs and devices
- **Leviton** - Leviton Decora Smart switches
- **Lutron Caseta** - Lutron Caseta smart lighting via LEAP protocol
- **TP-Link** - TP-Link smart plugs and bulbs
- **Tuya** - Tuya/SmartLife devices

## Dependencies

**Capabilities Required:** None (simplest module!)

**Capabilities Provided:** None

## Configuration

### Container Infrastructure

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `vmid` | Yes | - | Proxmox VM ID for the container |
| `hostname` | Yes | - | Container hostname |
| `container_ip` | Yes | - | IP address (CIDR format, e.g. 192.168.0.50/24) |
| `gateway` | Yes | - | Gateway IP address |
| `vlan` | Yes | - | VLAN tag for network |
| `cores` | No | 1 | Number of CPU cores |
| `memory` | No | 1024 | Memory in MB |
| `storage` | No | datacenter | Proxmox storage backend |
| `rootfs_size` | No | 20G | Root filesystem size |

### Homebridge Configuration

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `bridge_name` | Yes | - | Homebridge bridge name |
| `bridge_username` | Yes | - | Homebridge bridge MAC address (XX:XX:XX:XX:XX:XX) |
| `bridge_port` | No | 51826 | Homebridge bridge port |
| `bridge_pin` | Yes | - | HomeKit PIN code (XXX-XX-XXX) |

### Platform Configuration

**All platform credentials are configured via the Homebridge web UI after deployment.**

Conductor deploys a minimal Homebridge configuration with only the Config UI platform enabled. Users add and configure device platforms (VeSync, Leviton, Lutron, TP-Link, Tuya) through the web interface.

**Why UI-based configuration?**
- **Idempotency**: Ansible only creates the initial config file, never overwrites user changes
- **Flexibility**: Users can add, remove, or reconfigure platforms without redeploying
- **Security**: Credentials stored locally by Homebridge, not in Conductor's database
- **Simplicity**: No need to define 10+ secrets in Conductor for platforms you may not use

## Usage

### Import Module

```bash
conductor module import ./modules/homebridge
```

### Configure

```bash
# Container infrastructure
conductor module config set homebridge vmid 2110
conductor module config set homebridge hostname iot
conductor module config set homebridge container_ip 192.168.0.110/24
conductor module config set homebridge gateway 192.168.0.254
conductor module config set homebridge vlan 192

# Homebridge settings
conductor module config set homebridge bridge_name "Home Bridge"
conductor module config set homebridge bridge_username "0E:21:4A:BC:DE:F0"
conductor module config set homebridge bridge_pin "031-45-154"
```

### Generate Templates

```bash
conductor module generate homebridge
```

Generated files will be in `/data/modules/homebridge/generated/`:
- `terraform/main.tf` - Proxmox LXC container definition
- `terraform/variables.tf` - Required Terraform variables
- `terraform/outputs.tf` - Container IP and VMID outputs
- `ansible/playbook.yml` - Ansible playbook
- `ansible/roles/homebridge/...` - Homebridge installation and configuration

### Deploy

```bash
cd /data/modules/homebridge/generated/terraform
terraform init
terraform apply

cd /data/modules/homebridge/generated/ansible
ansible-playbook -i <inventory> playbook.yml
```

## Post-Deployment

After deployment, access the Homebridge UI at:
```
http://<container_ip>:8581
```

Default credentials:
- Username: `admin`
- Password: `admin`

### Adding Device Platforms

1. Log into the Homebridge UI
2. Navigate to **Modules** tab
3. Search for and install platform modules (already pre-installed by Ansible):
   - `homebridge-tsvesync` - VeSync devices
   - `homebridge-myleviton` - Leviton Decora Smart switches
   - `homebridge-lutron-caseta-leap` - Lutron Caseta lighting
   - `homebridge-tplink-smarthome` - TP-Link devices
   - `homebridge-tuya-platform` - Tuya/SmartLife devices
4. Navigate to **Modules** → **Settings** for each platform
5. Enter your credentials and configure platform options
6. Save and restart Homebridge

**Important**: Platform configurations are stored in `/var/lib/homebridge/config.json` on the container. Ansible will not overwrite this file on subsequent runs, preserving your configuration.

## Network Configuration

The module configures:
- DNS resolver to use ISP router (192.168.0.1)
- Static route to internal networks (10.0.0.0/8) via gateway
- Avahi daemon for mDNS/HomeKit discovery

## System Variables Used

- `$system:dns.primary` - Primary DNS server (192.168.0.1)
- `$system:dns.fallback` - Fallback DNS servers (8.8.8.8 1.1.1.1)
- `$system:routing.internal_gateway` - Gateway for internal routes (192.168.0.254)
