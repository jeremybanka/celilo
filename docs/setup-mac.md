# Setup on macOS

Quick guide to set up Molecule testing on your Mac laptop.

## Prerequisites

### 1. Install Homebrew (if not already installed)

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
```

### 2. Install Just

```bash
brew install just
```

### 3. Install Python 3

```bash
# Check if already installed
python3 --version

# If not, install via Homebrew
brew install python@3.11
```

### 4. Install Docker

You have two options on Mac:

**Option 1: Colima (Recommended - Lightweight)**

```bash
# Install Colima
brew install colima docker

# Start Colima
colima start

# Verify it's running
docker ps
```

**Option 2: Docker Desktop**

Download and install from: https://docs.docker.com/desktop/install/mac-install/

Or via Homebrew:

```bash
brew install --cask docker
```

**Important:** Open Docker Desktop and let it start. You should see the Docker icon in your menu bar.

---

**Note:** The justfile automatically detects Colima and sets up the correct Docker socket path.

## Setup Ansible & Molecule

From the project root:

```bash
# One command to set up everything for testing
just setup-ansible
```

This will:
- Create a Python virtual environment (`.venv/`)
- Install Ansible, Molecule, and related tools
- Verify Docker is available

## Run Tests

```bash
# Run Molecule tests
just molecule-test

# Or step-by-step
cd ansible
source ../.venv/bin/activate
molecule test -s knot_authoritative
```

## What You Can Do on Mac

✅ **You CAN:**
- Run Molecule tests (`just molecule-test`)
- Lint Ansible code (`just ansible-lint`)
- Edit and test Ansible roles locally
- Develop and test without affecting production

❌ **You CANNOT:**
- Run Terraform commands (no Proxmox access from Mac)
- Deploy infrastructure (`just deploy-dns` won't work)
- Run Ansible against real servers (need to be on the management network)

## Workflow

Typical Mac workflow for developing Ansible roles:

```bash
# 1. Make changes to roles
vim ansible/roles/knot_authoritative/tasks/main.yml

# 2. Test locally with Molecule
just molecule-test

# 3. If tests pass, commit and push
git add -A
git commit -m "Update Knot role"
git push

# 4. On your Linux management machine (beso), pull and deploy
# (on beso)
git pull
just deploy-dns
```

## Troubleshooting

### Docker Not Running

```bash
# Check Docker status
docker ps

# If error, make sure Docker Desktop is running
open -a Docker
```

### Python Version Issues

If you get Python errors:

```bash
# Check Python version (need 3.8+)
python3 --version

# If too old, install newer version
brew install python@3.11
```

### Virtual Environment Issues

```bash
# Remove and recreate venv
rm -rf .venv
just setup-ansible
```

### Molecule Tests Failing

```bash
# Run with debug output
cd ansible
source ../.venv/bin/activate
molecule --debug test -s knot_authoritative

# Keep container for debugging
molecule converge -s knot_authoritative
molecule login -s knot_authoritative
```

## IDE Setup

### VS Code

Recommended extensions:
- Ansible (Red Hat)
- YAML
- Docker

Settings for workspace:

```json
{
  "python.defaultInterpreterPath": "${workspaceFolder}/.venv/bin/python",
  "ansible.python.interpreterPath": "${workspaceFolder}/.venv/bin/python"
}
```

### PyCharm

1. Go to Preferences → Project → Python Interpreter
2. Add interpreter → Existing environment
3. Select `.venv/bin/python`

## Next Steps

See [testing.md](testing.md) for detailed Molecule documentation.
