# Setup Guide for Management Machine (beso)

This guide covers setting up the Ubuntu management machine that runs Ansible and Terraform.

## Initial Setup

### 1. Install Base Tools

Run the full setup script to install all required packages:

```bash
just setup
```

This installs:
- Base system packages (git, jq, curl, etc.)
- Python 3 and virtualenv
- dnsutils (for `dig`)
- **knot-dnsutils** (for `knsupdate` - required by ddns_update.sh)
- Terraform
- **Docker** (for Molecule tests)
- Ansible and Molecule in a Python virtualenv

After setup, you need to pick up the docker group membership:

```bash
# Option 1: Log out and log back in
logout

# Option 2: Start a new shell with docker group (quicker)
newgrp docker
```

Then verify Docker is working:

```bash
docker ps
docker --version
```

### 2. Configure Vault Password

Create a `.vault_pass` file in the repo root:

```bash
echo "your-vault-password" > .vault_pass
chmod 600 .vault_pass
```

This is required for the DDNS update script to access the TSIG secret from the encrypted vault.

### 3. Set Up Local Services

Configure the automatic DDNS update timer:

```bash
just ansible-local
```

This sets up a systemd user timer that runs every 5 minutes to keep your external DNS updated with your current public IP.

## Verify Setup

Check all tools are available:

```bash
# Activate the Python virtualenv
source .venv/bin/activate

# Check versions
terraform --version
ansible --version
molecule --version
knsupdate -V
docker --version
```

## Running Tests

Once everything is set up:

```bash
# Run molecule tests (requires Docker)
just molecule-test

# Run linting
just ansible-lint

# Run Terraform validation
just tf-validate
```

## Configure Automatic DDNS Updates

After initial setup, configure automatic DNS updates with a systemd timer:

```bash
# Set up systemd timer (runs every 5 minutes)
just ansible-local
```

This creates a systemd user timer that automatically updates your external DNS with your current public IP every 5 minutes.

**Manage the timer:**

```bash
# Check timer status
systemctl --user status ddns-update.timer

# View recent updates
journalctl --user -u ddns-update.service -n 20

# Manually trigger an update
systemctl --user start ddns-update.service
```

**Manual updates:**

You can also update DNS manually:

```bash
# Update DNS with current public IP
just ddns-update

# Or call the script directly
./ansible/scripts/ddns_update.sh

# Or with custom settings
DNS_SERVER=192.0.2.20 OWNER=home.example.net. just ddns-update
```

The script extracts the TSIG secret from Ansible vault automatically using `.vault_pass`, detects your current public IP, and updates the DNS records if they have changed.

## Troubleshooting

### knsupdate not found

```bash
sudo apt-get install knot-dnsutils
```

### Docker permission denied

```bash
# Make sure you're in the docker group
groups | grep docker

# If not, add yourself and reload
sudo usermod -aG docker $USER
newgrp docker
```

### Molecule can't find scenarios

Make sure you're running `just molecule-test` from the repo root, not from within the ansible directory. The justfile handles the correct paths.

### Molecule fails with "Failed to create temporary directory"

If you see errors about creating temporary directories in `~/.ansible/tmp`, this is because Docker containers don't have proper home directories set up. The molecule.yml should already be configured to use `/tmp` instead, but if you see this error:

1. Check that `config_options.defaults.remote_tmp` is set in `ansible/tests/molecule/dns_authoritative/molecule.yml`
2. Make sure you're using a Docker image that supports Ansible (like `geerlingguy/docker-ubuntu2404-ansible`)
3. Try running with `-vvv` for more details: `cd ansible/tests && molecule test -s dns_authoritative -- -vvv`

### Ansible vault password issues

You have three options for providing the vault password:

**Option 1: Vault password file (Recommended)**

Create a `.vault_pass` file in the repo root:

```bash
echo "your-vault-password" > .vault_pass
chmod 600 .vault_pass
```

This is used automatically by the DDNS script and can be configured in `ansible/ansible.cfg` by uncommenting `vault_password_file = ../.vault_pass`.

**Option 2: Environment variable**

Set the `ANSIBLE_VAULT_PASSWORD` environment variable:

```bash
export ANSIBLE_VAULT_PASSWORD="your-vault-password"
echo 'export ANSIBLE_VAULT_PASSWORD="your-vault-password"' >> ~/.bashrc
```

**Option 3: Prompt each time**

Use `--ask-vault-pass` flag when running Ansible commands:

```bash
ansible-playbook dns.yml --ask-vault-pass
```
