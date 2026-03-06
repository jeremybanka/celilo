# Technical Design: Bootstrap & Initial Setup

## Status
🚧 **DRAFT** - Not yet reviewed

<!-- COMMENT
We are going to defer this work for now. We have a working management server. This is not a high priority at the moment.
-->

## Document Purpose

This document defines how Conductor goes from nothing to a working system - the "Phase 0" problem.

Starting state: You have Proxmox installed and want to set up Conductor.
Ending state: Conductor management server is running and ready to install plugins.

## Related Documents
- [Plugin Lifecycle](./TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md) - What happens after bootstrap
- [Security Model](./TECHNICAL_DESIGN_SECURITY_MODEL.md) - Security setup during bootstrap
- Phase 0 docs in `docs/PHASE0_*.md` - Previous work on this problem

## Bootstrap Philosophy

**Self-Hosting**: Conductor should manage its own infrastructure as much as possible.
**Minimal Manual Steps**: Automate everything that can be automated.
**Idempotent**: Can re-run bootstrap safely if something fails.
**Transparent**: User can see and understand what's happening.

## Bootstrap Approaches (Choose One)

### Option A: Ansible Playbook (External Bootstrap)

User runs Ansible playbook from their laptop:
```bash
git clone https://github.com/yourusername/conductor.git
cd conductor/bootstrap
ansible-playbook bootstrap.yml -i inventory.yml
```

**Pros**:
- Proven approach (you've done this before)
- Clear separation: bootstrap vs managed state
- Easy to version control bootstrap process

**Cons**:
- Requires Ansible on user's machine
- Not self-contained

### Option B: Bootstrap Container (Self-Contained)

User downloads a bootstrap script and runs it:
```bash
curl -fsSL https://conductor.dev/bootstrap.sh | bash
# Or: wget -qO- https://conductor.dev/bootstrap.sh | bash
```

The script:
1. Validates Proxmox is accessible
2. Creates a temporary "bootstrap" LXC container
3. Bootstrap container runs Ansible to set up management server
4. Bootstrap container deletes itself

**Pros**:
- Self-contained, minimal dependencies
- One-command setup
- Bootstrap infrastructure lives in Proxmox from the start

**Cons**:
- More complex (bootstrap container needs to manage itself)
- "Curl pipe bash" has security concerns

### Option C: Manual LXC + Web UI First-Run Wizard

User manually creates an LXC container, installs Conductor, then:
1. Access http://conductor:3000
2. First-run wizard guides through setup
3. Wizard configures Proxmox connection, networks, etc.

**Pros**:
- User-friendly web UI
- Clear step-by-step process
- Good for less technical users

**Cons**:
- Manual LXC creation is error-prone
- More code to write (wizard UI)

**DECISION NEEDED**: Which approach do we want?

<!-- COMMENT
Option A for now. Perfectly simple and low-effort for this phase..
-->

## Bootstrap Steps (High-Level)

Regardless of approach, these steps must happen:

### 1. Prerequisites Validation
- Proxmox is reachable
- User has Proxmox credentials (root password or API token)
- Required Proxmox features available (LXC, networks)
- Storage pool exists and has space

### 2. Network Configuration
- Create VLANs in Proxmox (or verify they exist)
  - Home: 192.168.0.0/24
  - DMZ: 10.0.10.0/24
  - App: 10.0.20.0/24
  - Secure: 10.0.30.0/24
- Configure firewall rules (initial restrictive set)
- Set up routing between VLANs

<!-- COMMENT
Firewall rules will be handled by a plugin. This is not a setup step.
-->

### 3. Management Server LXC Creation
- Create LXC container in Home network
- Assign static IP (e.g., 192.168.0.10)
- Configure resources (CPU, memory, disk)
- Set up SSH access

<!-- COMMENT
Management server is not an LXC. Management server is independent of proxmox. At least at this time. It will run on OSX or an Ubuntu machine.
-->

### 4. Management Server Software Installation
- Install system dependencies (Docker, Bun, Ansible, Terraform, etc.)
- Install Conductor application
- Initialize database (SQLite)
- Generate secrets (CONDUCTOR_SECRET_KEY, admin password)

<!-- COMMENT
Yes.
-->

### 5. Initial Security Configuration
- Generate TLS certificate for management UI (self-signed for now)
- Create initial admin user
- Lock down SSH (key-based auth only)
- Configure firewall on management server

<!-- COMMENT
http and not https for now. probably not even running on port 80, since this is bun doing the serving. Not configuring firewall.
-->

### 6. Bootstrap Completion
- Display admin credentials to user (one-time only)
- Show management UI URL
- Provide next steps (e.g., "Install the DNS plugin first")

<!-- COMMENT
Great
-->

## Detailed Bootstrap Flow

### Phase 0.1: User Input & Validation

<!-- COMMENT
So far we have been using an API key for proxmox. Let's keep it with that for now.
-->

**Required Information**:
```yaml
proxmox:
  api_endpoint: "https://proxmox.home.lab:8006"
  username: "root@pam"
  password: "***"  # Or API token
  node: "pve"      # Proxmox node name
  storage: "local-lvm"

networks:
  home:
    subnet: "192.168.0.0/24"
    gateway: "192.168.0.1"
  dmz:
    subnet: "10.0.10.0/24"
  app:
    subnet: "10.0.20.0/24"
  secure:
    subnet: "10.0.30.0/24"

management_server:
  hostname: "conductor"
  ip: "192.168.0.10"
  cpu: 4
  memory: 8192  # MB
  disk: 100     # GB
```

<!-- COMMENT
remove management_server section since this is on an ubuntu machine that's already up
-->

<!-- COMMENT
Note that the home network is between the internet router and the firewall that connects to the home-lab (10-nets). So any VM that is installed on the home network will need a separate route to the 10-net through the home-lab fireall (192.168.0.254).
-->

**Validation**:
- Test Proxmox API connection
- Verify storage pool exists and has enough space
- Check network ranges don't conflict with existing networks
- Ensure management IP is available

### Phase 0.2: Network Setup

<!-- COMMENT
This is fine. But this stuff is all phase-2. These machines are set up already and I don't want to work on starting from a blank slate until later.
-->

**Create VLANs in Proxmox**:
```bash
# Create Linux bridges for each VLAN
pvesh create /nodes/pve/network -iface vmbr1 -type bridge -bridge_ports enp2s0.10 -comments "DMZ"
pvesh create /nodes/pve/network -iface vmbr2 -type bridge -bridge_ports enp2s0.20 -comments "App"
pvesh create /nodes/pve/network -iface vmbr3 -type bridge -bridge_ports enp2s0.30 -comments "Secure"

# Apply network configuration
ifreload -a
```

**Firewall Rules** (initial restrictive set):
- Management server can reach all VLANs (SSH only)
- All other traffic denied by default
- Firewall rules will be refined when plugins are installed

### Phase 0.3: Management Server Creation

<!-- COMMENT
Management server is online already
-->

**Create LXC Container**:
```bash
# Download Ubuntu LXC template
pveam download local ubuntu-22.04-standard_22.04-1_amd64.tar.zst

# Create container
pct create 100 local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst \
  --hostname conductor \
  --memory 8192 \
  --cores 4 \
  --rootfs local-lvm:100 \
  --net0 name=eth0,bridge=vmbr0,ip=192.168.0.10/24,gw=192.168.0.1 \
  --unprivileged 1 \
  --features nesting=1  # Required for Docker

# Start container
pct start 100
```

**Initial Configuration**:
```bash
# Wait for container to boot
sleep 10

# Update packages
pct exec 100 -- apt-get update
pct exec 100 -- apt-get upgrade -y

# Set root password (temporary, will be disabled later)
pct exec 100 -- passwd
```

### Phase 0.4: Software Installation

<!-- COMMENT
Software is installed already. blank-slate install is deferred.
-->

**Install Dependencies**:
```bash
#!/bin/bash
# This runs inside the management server container

# Install system dependencies
apt-get install -y \
  curl \
  git \
  openssh-server \
  ca-certificates \
  gnupg \
  lsb-release

# Install Docker
curl -fsSL https://get.docker.com | sh

# Install Bun
curl -fsSL https://bun.sh/install | bash

# Install Terraform
wget -O- https://apt.releases.hashicorp.com/gpg | gpg --dearmor -o /usr/share/keyrings/hashicorp-archive-keyring.gpg
echo "deb [signed-by=/usr/share/keyrings/hashicorp-archive-keyring.gpg] https://apt.releases.hashicorp.com $(lsb_release -cs) main" | tee /etc/apt/sources.list.d/hashicorp.list
apt-get update && apt-get install -y terraform

# Install Ansible
apt-get install -y software-properties-common
add-apt-repository --yes --update ppa:ansible/ansible
apt-get install -y ansible

# Create conductor user
useradd -m -s /bin/bash conductor
usermod -aG docker conductor
```

**Install Conductor Application**:
```bash
# Clone Conductor repo (or download release)
cd /opt
git clone https://github.com/yourusername/conductor.git
cd conductor

# Install dependencies
bun install

# Build frontend
bun run build

# Initialize database
bun run db:migrate

# Generate secrets
export CONDUCTOR_SECRET_KEY=$(openssl rand -base64 32)
echo "CONDUCTOR_SECRET_KEY=$CONDUCTOR_SECRET_KEY" > /etc/conductor/conductor.env

# Generate admin password
ADMIN_PASSWORD=$(openssl rand -base64 16)
echo "Admin password: $ADMIN_PASSWORD" | tee /root/conductor_admin_password.txt
chmod 600 /root/conductor_admin_password.txt

# Create admin user in database
bun run scripts/create-admin-user.ts --username admin --password "$ADMIN_PASSWORD"
```

**Create Systemd Service**:
```ini
# /etc/systemd/system/conductor.service
[Unit]
Description=Conductor Management Server
After=network.target

[Service]
Type=simple
User=conductor
WorkingDirectory=/opt/conductor
EnvironmentFile=/etc/conductor/conductor.env
ExecStart=/home/conductor/.bun/bin/bun run start
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
```

```bash
systemctl daemon-reload
systemctl enable conductor
systemctl start conductor
```

### Phase 0.5: Security Configuration

**Generate TLS Certificate**:
```bash
# Self-signed certificate for now
# Later, users can install ACME plugin for Let's Encrypt
openssl req -x509 -newkey rsa:4096 -keyout /etc/conductor/tls.key -out /etc/conductor/tls.crt -days 365 -nodes -subj "/CN=conductor"

chmod 600 /etc/conductor/tls.key
chmod 644 /etc/conductor/tls.crt
```

**Lock Down SSH**:
```bash
# Disable password auth, require keys
sed -i 's/#PasswordAuthentication yes/PasswordAuthentication no/' /etc/ssh/sshd_config
sed -i 's/#PubkeyAuthentication yes/PubkeyAuthentication yes/' /etc/ssh/sshd_config
systemctl restart sshd
```

**Configure Firewall**:
```bash
# Install and configure ufw
apt-get install -y ufw

# Allow SSH from home network only
ufw allow from 192.168.0.0/24 to any port 22

# Allow HTTPS for management UI
ufw allow from 192.168.0.0/24 to any port 443

# Enable firewall
ufw --force enable
```

### Phase 0.6: Bootstrap Completion

**Display Credentials**:
```
========================================
Conductor Bootstrap Complete!
========================================

Management UI: https://192.168.0.10
Username: admin
Password: <generated-password>

IMPORTANT: Save this password! It won't be shown again.

Next Steps:
1. Access the management UI
2. Change the admin password
3. Install the DNS plugin first (required for other plugins)
4. Install the web plugin (reverse proxy)
5. Install the IDP plugin (authentication)

Documentation: https://conductor.dev/docs/getting-started
========================================
```

## Configuration File Format

**bootstrap-config.yaml**:
```yaml
# Conductor Bootstrap Configuration

proxmox:
  api_endpoint: "https://proxmox.home.lab:8006"
  username: "root@pam"
  # Option 1: Password
  password: "your-password"
  # Option 2: API token (more secure)
  # api_token_id: "root@pam!mytoken"
  # api_token_secret: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"

  node: "pve"
  storage: "local-lvm"

networks:
  home:
    subnet: "192.168.0.0/24"
    gateway: "192.168.0.1"
    vlan_id: null  # No VLAN tag (native)
  dmz:
    subnet: "10.0.10.0/24"
    vlan_id: 10
  app:
    subnet: "10.0.20.0/24"
    vlan_id: 20
  secure:
    subnet: "10.0.30.0/24"
    vlan_id: 30

management_server:
  hostname: "conductor"
  ip: "192.168.0.10"
  resources:
    cpu_cores: 4
    memory_mb: 8192
    disk_gb: 100
  ssh_public_key: "ssh-rsa AAAAB3NzaC1yc2EA... your-key-here"

options:
  skip_network_setup: false  # Set true if VLANs already exist
  skip_proxmox_validation: false  # Dangerous! Only for testing
```

## Error Handling & Recovery

### What Can Go Wrong?

1. **Proxmox connection fails**: Network issue, wrong credentials
2. **Storage full**: Not enough space for LXC container
3. **Network conflict**: VLAN IDs or IP ranges already in use
4. **Container creation fails**: Permissions issue, resource constraints
5. **Software installation fails**: Package download issues, dependency conflicts
6. **Service won't start**: Port already in use, configuration error

### Recovery Strategies

**Idempotent Operations**:
- Check if resource already exists before creating
- Skip steps that are already complete
- Safe to re-run bootstrap script

**Partial Cleanup**:
```bash
# If bootstrap fails, user can clean up:
conductor-bootstrap --cleanup

# This removes:
# - Management server LXC container
# - Created VLANs (if safe to remove)
# - Configuration files
```

**Logging**:
- Bootstrap process logs everything to `/var/log/conductor-bootstrap.log`
- User can review logs to diagnose issues

### Testing Bootstrap

**Test Environment**:
- Virtual Proxmox instance
- Automated tests that run bootstrap in clean environment
- Verify all services start correctly

## Open Questions

1. **Bootstrap Approach**: Which of the three options (Ansible, Container, Wizard)?
2. **Network Pre-Existence**: What if VLANs already exist? How do we detect and use them?
3. **Proxmox Permissions**: What's the minimum permissions needed? Can we avoid root@pam?
4. **Storage Selection**: How does user choose which storage pool to use?
5. **Multi-Node Proxmox**: How do we handle Proxmox clusters?
6. **Backup During Bootstrap**: Should we backup existing configs before modifying?
7. **Certificate Management**: Self-signed cert for now, but how do we transition to Let's Encrypt later?

## Next Steps

1. Choose bootstrap approach
2. Write bootstrap script/playbook
3. Test in clean Proxmox environment
4. Document troubleshooting steps
5. Create video tutorial showing bootstrap process
