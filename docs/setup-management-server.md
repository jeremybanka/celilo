# Setup Guide for Management Machine (beso)

This guide covers setting up the Ubuntu management machine that runs Ansible and Terraform.

## Initial Setup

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

## Using the DDNS Update Script

The dynamic DNS update script requires `knsupdate` (installed by setup):

```bash
# Update DNS with current public IP (easiest method)
just ddns-update

# Or call the script directly
./ansible/scripts/ddns_update.sh

# Or with custom settings
DNS_SERVER=192.0.2.20 OWNER=home.example.net. just ddns-update
```

This script extracts the TSIG secret from Ansible vault automatically, detects your current public IP, and updates the DNS record if it has changed.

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

1. Check that `config_options.defaults.remote_tmp` is set in `ansible/tests/molecule/knot_authoritative/molecule.yml`
2. Make sure you're using a Docker image that supports Ansible (like `geerlingguy/docker-ubuntu2404-ansible`)
3. Try running with `-vvv` for more details: `cd ansible/tests && molecule test -s knot_authoritative -- -vvv`

### Ansible vault password issues

Create a `.vault_pass` file in the repo root to avoid password prompts:

```bash
echo "your-vault-password" > .vault_pass
chmod 600 .vault_pass
```

Then uncomment the `vault_password_file` line in `ansible/ansible.cfg`. Without this, you'll need to use `--ask-vault-pass` when running Ansible commands.
