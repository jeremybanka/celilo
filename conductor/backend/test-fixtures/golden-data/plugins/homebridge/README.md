# Homebridge Plugin

HomeKit bridge for smart home devices, providing iOS/macOS Home app integration for various smart home platforms.

## Supported Platforms

- **VeSync** - VeSync smart plugs and devices
- **Leviton** - Leviton Decora Smart switches
- **Lutron Caseta** - Lutron Caseta smart lighting via LEAP protocol
- **TP-Link** - TP-Link smart plugs and bulbs
- **Tuya** - Tuya/SmartLife devices

## Dependencies

**Capabilities Required:** None (simplest plugin!)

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

### Secrets

Device platform credentials (all optional, configure via Homebridge UI after deployment):

- `vesync_username` - VeSync account email
- `vesync_password` - VeSync account password
- `leviton_email` - Leviton account email
- `leviton_password` - Leviton account password
- `lutron_bridge_id` - Lutron Caseta bridge ID
- `lutron_ca_cert` - Lutron CA certificate (PEM format)
- `lutron_client_cert` - Lutron client certificate (PEM format)
- `lutron_client_key` - Lutron client private key (PEM format)
- `lutron_bridge_username` - Lutron bridge MAC address
- `lutron_bridge_port` - Lutron bridge port
- `tuya_access_id` - Tuya Cloud API access ID
- `tuya_access_key` - Tuya Cloud API access key

## Usage

### Import Plugin

```bash
conductor plugin import ./plugins/homebridge
```

### Configure

```bash
# Container infrastructure
conductor plugin config set homebridge vmid 2110
conductor plugin config set homebridge hostname iot
conductor plugin config set homebridge container_ip 192.168.0.110/24
conductor plugin config set homebridge gateway 192.168.0.254
conductor plugin config set homebridge vlan 192

# Homebridge settings
conductor plugin config set homebridge bridge_name "Home Bridge"
conductor plugin config set homebridge bridge_username "0E:21:4A:BC:DE:F0"
conductor plugin config set homebridge bridge_pin "031-45-154"
```

### Set Secrets (Optional)

```bash
# VeSync
conductor secret set homebridge vesync_username "user@example.com"
conductor secret set homebridge vesync_password "password123"

# Leviton
conductor secret set homebridge leviton_email "user@example.com"
conductor secret set homebridge leviton_password "password123"

# Additional platform secrets as needed...
```

### Generate Templates

```bash
conductor plugin generate homebridge
```

Generated files will be in `/data/plugins/homebridge/generated/`:
- `terraform/main.tf` - Proxmox LXC container definition
- `terraform/variables.tf` - Required Terraform variables
- `terraform/outputs.tf` - Container IP and VMID outputs
- `ansible/playbook.yml` - Ansible playbook
- `ansible/roles/homebridge/...` - Homebridge installation and configuration

### Deploy

```bash
cd /data/plugins/homebridge/generated/terraform
terraform init
terraform apply

cd /data/plugins/homebridge/generated/ansible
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

Configure additional platform credentials through the web UI if not set via secrets.

## Network Configuration

The plugin configures:
- DNS resolver to use ISP router (192.168.0.1)
- Static route to internal networks (10.0.0.0/8) via gateway
- Avahi daemon for mDNS/HomeKit discovery

## System Variables Used

- `$system:dns.primary` - Primary DNS server (192.168.0.1)
- `$system:dns.fallback` - Fallback DNS servers (8.8.8.8 1.1.1.1)
- `$system:routing.internal_gateway` - Gateway for internal routes (192.168.0.254)
