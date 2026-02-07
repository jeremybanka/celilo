# Setup on macOS

Quick guide to set up Ansible development and Molecule testing on your Mac laptop.

**For full deployment setup**, see [`ansible/SETUP.md`](../ansible/SETUP.md).

This guide focuses on Mac-specific development tasks:
- Testing Ansible roles with Molecule
- Linting and validation
- Local development workflow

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

## Setup Ansible & Dependencies

From the project root:

```bash
# Install uv and Python dependencies (modern approach)
just setup-uv
```

This will:
- Install `uv` (modern Python package manager)
- Install all dependencies from `pyproject.toml`:
  - ansible
  - ansible-lint
  - molecule (for testing)
  - pydantic (for secrets validation)
- Verify Docker is available

## Run Tests

```bash
# Run Molecule tests
just molecule-test

# Or step-by-step with uv
cd ansible
uv run molecule test -s knot_authoritative
```

**Note**: No need to activate a virtualenv - `uv run` handles dependencies automatically!

## What You Can Do on Mac

✅ **You CAN:**
- Run Molecule tests (`just molecule-test`)
- Lint Ansible code (`just ansible-lint`)
- Edit and test Ansible roles locally
- Develop and test without affecting production
- Manage secrets (`just manage-secrets` if you have the vault password)
- Run local Ansible tasks

❌ **You CANNOT (typically):**
- Run Terraform commands (requires Proxmox access)
- Deploy infrastructure (`just deploy-dns` requires network access to Proxmox/DO)
- Deploy to real servers (unless you have VPN access to management network)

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

### uv or Dependency Issues

```bash
# Reinstall uv
curl -LsSf https://astral.sh/uv/install.sh | sh

# Reinstall dependencies
cd ansible
rm -rf .venv
uv sync
```

### Molecule Tests Failing

```bash
# Run with debug output
cd ansible
uv run molecule --debug test -s knot_authoritative

# Keep container for debugging
uv run molecule converge -s knot_authoritative
uv run molecule login -s knot_authoritative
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
