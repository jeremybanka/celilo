# Nix Setup Guide

This repository now supports **Nix flakes** for a reproducible development environment. This is an alternative to the `uv`-based setup and provides guaranteed reproducibility across machines.

## Why Nix?

- **One command:** `nix develop` gives you everything (Python, Ansible, Terraform, all tools)
- **Reproducible:** Same versions everywhere - commit `flake.lock` to git
- **No system pollution:** Tools only available in project directory
- **Cross-platform:** Works identically on macOS and Linux
- **Declarative:** All dependencies defined in `flake.nix`

## Quick Start

### 1. Install Nix

**macOS/Linux:**
```bash
# Install Nix with flakes enabled
curl --proto '=https' --tlsv1.2 -sSf -L https://install.determinate.systems/nix | sh -s -- install

# Or use the official installer with flakes
sh <(curl -L https://nixos.org/nix/install) --daemon

# Enable flakes (if using official installer)
mkdir -p ~/.config/nix
echo "experimental-features = nix-command flakes" >> ~/.config/nix/nix.conf
```

**Verify installation:**
```bash
nix --version  # Should show 2.18+ or later
```

### 2. Enter Development Environment

**Option A: Manual activation**
```bash
cd /path/to/infra
nix develop

# You're now in the environment with all tools!
just mail-manager
terraform version
ansible --version
```

**Option B: Automatic activation with direnv (recommended)**
```bash
# Install direnv
# macOS:
brew install direnv

# Linux:
curl -sfL https://direnv.net/install.sh | bash

# Add to your shell (~/.bashrc, ~/.zshrc, etc)
eval "$(direnv hook bash)"  # For bash
eval "$(direnv hook zsh)"   # For zsh

# Allow direnv in this repo
cd /path/to/infra
direnv allow

# Now the environment activates automatically when you cd here!
cd /path/to/infra  # Nix environment auto-activates
cd ~               # Nix environment deactivates
```

### 3. Verify Environment

```bash
# Check Python packages
python --version  # Python 3.11
python -c "import ansible; print(ansible.__version__)"
python -c "import textual; print(textual.__version__)"

# Check system tools
terraform version
ansible --version
wg --version
doctl version
just --version
```

## What's Included

The Nix environment provides:

### Python 3.13 with packages:
- **ansible** (9.x+) - Infrastructure automation
- **ansible-lint** - Playbook linting
- **cryptography** - Required for ansible-vault
- **textual** (0.47+) - TUI framework for Mail Manager
- **httpx** - HTTP client for Authentik API
- **pydantic** - Data validation
- **pyyaml** - YAML parsing
- **pytest** - Testing framework
- **jinja2** - Template engine
- **requests** - HTTP library

### System tools:
- **terraform** - Infrastructure as Code
- **ansible-lint** - Ansible playbook linter
- **dig, kdig** - DNS query tools
- **knot-dns** - DNS utilities (knsupdate, etc.)
- **openssh** - SSH client
- **wireguard-tools** - VPN management (wg, wg-quick)
- **doctl** - DigitalOcean CLI
- **jq** - JSON processor
- **git** - Version control
- **just** - Task runner
- **curl, netcat** - Network utilities

**Everything from Nix - fully reproducible, no additional setup needed!**

## Usage Examples

### Launch Mail Manager
```bash
nix develop
just mail-manager
```

### Deploy Infrastructure
```bash
nix develop
just deploy-dns
just deploy-mail
```

### Manage Secrets
```bash
nix develop
just manage-secrets
```

### Run Ansible Playbook
```bash
nix develop
cd ansible
ansible-playbook -i inventory/hosts.ini dns.yml
```

## Comparing Approaches

### With UV (current approach):
```bash
# Install uv
brew install uv

# Install dependencies
cd ansible
uv sync

# Activate environment
source scripts/activate-venv.sh .venv

# Run commands
just mail-manager
```

### With Nix (new approach):
```bash
# Install nix once
curl -L https://install.determinate.systems/nix | sh -s -- install

# Enter environment (or use direnv for auto-activation)
nix develop

# Run commands immediately
just mail-manager
```

**Both approaches work!** You can use either one. Nix provides stronger reproducibility guarantees.

## Updating Dependencies

### Add Python Package
Edit `flake.nix`:
```nix
pythonEnv = pkgs.python311.withPackages (ps: with ps; [
  ansible
  textual
  # ... existing packages ...

  # Add new package
  requests
]);
```

Then:
```bash
nix flake update  # Update flake.lock
nix develop       # Rebuild environment
```

### Add System Tool
Edit `flake.nix`:
```nix
buildInputs = with pkgs; [
  pythonEnv
  terraform
  # ... existing tools ...

  # Add new tool
  kubectl
];
```

## CI/CD Integration

Nix is excellent for CI/CD. Example GitHub Actions:

```yaml
name: CI
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v3
      - uses: DeterminateSystems/nix-installer-action@main
      - uses: DeterminateSystems/magic-nix-cache-action@main

      - name: Run tests
        run: |
          nix develop --command just check
          nix develop --command just ansible-lint
```

## Troubleshooting

### "Nix not found"
Make sure Nix is installed and in your PATH:
```bash
which nix
# Should show: /nix/var/nix/profiles/default/bin/nix
```

If not found, restart your shell or run:
```bash
source /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh
```

### "Experimental features not enabled"
Add to `~/.config/nix/nix.conf`:
```
experimental-features = nix-command flakes
```

### "Direnv not auto-activating"
Make sure direnv hook is in your shell config:
```bash
# Add to ~/.zshrc or ~/.bashrc
eval "$(direnv hook zsh)"  # or bash

# Then reload shell
source ~/.zshrc
```

### "Python package not found"
The Nix environment provides system Python packages, not a virtual environment. If you need additional packages not in Nixpkgs, you can:

1. **Add to flake.nix** (preferred for common packages)
2. **Use pip in the nix shell:**
   ```bash
   nix develop
   pip install --user some-package
   ```
3. **Use uv alongside Nix** (for rapid iteration on Python deps)

### Slow first activation

The first `nix develop` will download and build packages. Subsequent activations are instant because everything is cached.

To speed up:
- Use binary cache (enabled by default)
- Use `magic-nix-cache-action` in CI
- Commit `flake.lock` so others use cached builds

## Nix vs UV: When to Use Each

### Use Nix when:
- ✅ You want **maximum reproducibility** across machines
- ✅ You need **system-level tools** (terraform, wireguard, etc.)
- ✅ You're setting up CI/CD pipelines
- ✅ Multiple people work on the same codebase
- ✅ You want one-command setup

### Use UV when:
- ✅ You're **rapidly iterating** on Python dependencies
- ✅ You only need Python packages, not system tools
- ✅ You prefer the Python-native workflow
- ✅ You don't want to install Nix

### Use Both:
You can use `nix develop` for system tools (terraform, ansible, etc.) and `uv` for Python package iteration. The flake provides both `just` and `uv`, so you can mix approaches:

```bash
nix develop           # Get system tools + ansible
cd ansible
uv sync              # Manage Python deps with uv
uv run scripts/mail-manager.py
```

## Migration Path

If you're currently using UV and want to try Nix:

1. **Phase 1: Try it alongside UV**
   - Keep using `just setup-uv` for now
   - Test `nix develop` and verify it works
   - Use whichever feels better

2. **Phase 2: Update docs to show both**
   - Document both setup methods in README
   - Team members can choose their preference

3. **Phase 3: Make Nix primary (optional)**
   - Update justfile to use `nix develop` instead of venv activation
   - Keep UV setup as fallback for users without Nix

## Next Steps

Want to go deeper with Nix?

- **NixOS for LXCs:** See plan in `/Users/operator/.claude/plans/iterative-roaming-spark.md`
- **Nix overlays:** Customize package versions
- **Nix shells:** Create per-project environments
- **NixOS modules:** Declarative system configuration

## Resources

- **Nix Manual:** https://nixos.org/manual/nix/stable/
- **Nix Flakes:** https://nixos.wiki/wiki/Flakes
- **NixOS Packages:** https://search.nixos.org/packages
- **Zero to Nix:** https://zero-to-nix.com/
- **Nix Pills:** https://nixos.org/guides/nix-pills/

## Questions?

- Check `flake.nix` to see what's included
- Run `nix flake show` to see available outputs
- Run `nix develop --command which ansible` to verify tool paths
- Ask in #nix on various Slack/Discord communities

Enjoy declarative, reproducible infrastructure! 🚀
