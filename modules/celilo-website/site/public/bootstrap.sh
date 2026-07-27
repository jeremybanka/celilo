#!/usr/bin/env bash
# Celilo bootstrap — https://celilo.computer
#
# ⚠ PREFER apt. On Debian/Ubuntu the recommended way to stand up a
#   management server is a single, zero-prompt command:
#
#     sudo apt install -y celilo-bootstrap
#
#   That installs the celilo CLI (as the celilo user, state under
#   /var/celilo) AND deploys the celilo-mgmt module to the box itself —
#   no manual machine-add / config / deploy steps. See
#   https://celilo.computer/docs#install.
#
#   This script is the FALLBACK for boxes without apt (or a quick
#   bun-based setup on macOS): it installs the CLI via Bun and primes
#   the box, but leaves the final machine-add / config / deploy to you.
#
# Usage:
#   curl -fsSL https://celilo.computer/bootstrap.sh | bash
#
# What this does (non-interactive — safe to run from CI / cloud-init):
#   1. Installs Bun (https://bun.sh) if it's missing.
#   2. Installs @celilo/cli as a global Bun package.
#   3. Initializes the celilo DB with defaults so subsequent commands
#      have somewhere to write.
#   4. Imports the celilo-mgmt module from the celilo.computer registry
#      so the operator can finish setup with a single
#      `celilo module deploy celilo-mgmt`.
#   5. Prints the remaining (interactive) steps the operator needs to
#      run to finish standing up a management server.
#
# Why this is a different script from install.sh: install.sh is the
# bare CLI-on-a-laptop install (bun + the three @celilo/* packages,
# no module orchestration). bootstrap.sh is the "I want a celilo
# management server" path — it primes the box for the celilo-mgmt
# module's deploy to take over from there.
#
# openspec/specs/management-as-module/spec.md Phase 3.

set -euo pipefail

# ---------- options ----------
# Same lenient policy as install.sh: this is the operator's first
# contact, soft-warn on unknown flags rather than hard-exit.
for arg in "$@"; do
  case "$arg" in
    -h|--help)
      cat <<'EOF'
Celilo bootstrap — https://celilo.computer

Usage:
  curl -fsSL https://celilo.computer/bootstrap.sh | bash

Bootstraps a fresh box into a celilo management server. Non-interactive;
finishes by printing the (operator-driven) commands to deploy the
celilo-mgmt module.

Options:
  -h, --help      Show this help

Related:
  https://celilo.computer/install.sh — install just the CLI (no module
                                       orchestration). Use this if you
                                       want celilo as a client tool
                                       rather than as a management
                                       server.
EOF
      exit 0
      ;;
    *) printf 'warning: ignoring unknown option: %s\n' "$arg" >&2 ;;
  esac
done

# ---------- output helpers ----------
if [ -t 1 ]; then
  RED=$'\033[31m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'
  BLUE=$'\033[34m'; BOLD=$'\033[1m'; RESET=$'\033[0m'
else
  RED=""; GREEN=""; YELLOW=""; BLUE=""; BOLD=""; RESET=""
fi

info() { printf '%s[celilo bootstrap]%s %s\n' "$BLUE"   "$RESET" "$*"; }
ok()   { printf '%s[celilo bootstrap]%s %s\n' "$GREEN"  "$RESET" "$*"; }
warn() { printf '%s[celilo bootstrap]%s %s\n' "$YELLOW" "$RESET" "$*"; }
fail() { printf '%s[celilo bootstrap]%s %s\n' "$RED"    "$RESET" "$*" >&2; exit 1; }

# ---------- preflight ----------
case "$(uname -s)" in
  Darwin|Linux) ;;
  *) fail "Unsupported OS: $(uname -s). celilo-mgmt currently supports macOS and Linux." ;;
esac

if ! command -v curl >/dev/null 2>&1; then
  fail "Missing required command: curl. Install it and re-run."
fi

# Linux distro detection — gates the celilo-mgmt module's Ansible
# role, which today supports apt (Debian/Ubuntu) and brew (macOS). If
# the operator is on Arch / Fedora / Alpine, the CLI install still
# works but the celilo-mgmt deploy will fail at the Ansible role's
# OS check. Surface that upfront.
if [ "$(uname -s)" = "Linux" ]; then
  if command -v apt-get >/dev/null 2>&1; then
    warn "This box has apt — the recommended one-command setup is:"
    warn "    sudo apt install -y celilo-bootstrap"
    warn "  which installs the CLI AND deploys celilo-mgmt for you (zero prompts)."
    warn "  See https://celilo.computer/docs#install. Continuing with the"
    warn "  bun-based fallback below."
    echo
  else
    warn "Detected a non-Debian/Ubuntu Linux. The CLI will install, but"
    warn "  'celilo module deploy celilo-mgmt' currently only ships Ansible"
    warn "  tasks for apt-based distros and macOS. Track support for your"
    warn "  distro in openspec/specs/management-as-module/spec.md (open question on OS coverage)."
  fi
fi

# macOS bootstrap depends on Homebrew for the eventual module deploy
# (docker cask, terraform, ansible) — flag if it's missing so the
# operator installs brew before reaching the deploy step.
if [ "$(uname -s)" = "Darwin" ]; then
  if ! command -v brew >/dev/null 2>&1; then
    warn "Homebrew not detected. Install it from https://brew.sh before"
    warn "  running 'celilo module deploy celilo-mgmt' — the deploy's"
    warn "  Ansible role needs brew to install docker + terraform + ansible."
  fi
fi

# ---------- 1. Bun ----------
export BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
export PATH="$BUN_INSTALL/bin:$PATH"

if ! command -v bun >/dev/null 2>&1; then
  # Bun's installer ships as .zip — needs unzip.
  if ! command -v unzip >/dev/null 2>&1; then
    case "$(uname -s)" in
      Linux)
        if   command -v apt-get >/dev/null 2>&1; then hint="sudo apt-get install -y unzip"
        elif command -v dnf     >/dev/null 2>&1; then hint="sudo dnf install -y unzip"
        elif command -v pacman  >/dev/null 2>&1; then hint="sudo pacman -S unzip"
        elif command -v apk     >/dev/null 2>&1; then hint="sudo apk add unzip"
        else hint="install 'unzip' via your package manager"
        fi
        ;;
      Darwin) hint="brew install unzip  (macOS ships an unzip in /usr/bin too)" ;;
    esac
    fail "Missing 'unzip' (needed to install Bun). Try: $hint"
  fi
  info "Bun not found — installing from https://bun.sh"
  curl -fsSL https://bun.sh/install | bash
  if ! command -v bun >/dev/null 2>&1; then
    fail "Bun install completed but 'bun' is still not on PATH. Open a new shell, ensure $BUN_INSTALL/bin is on \$PATH, and re-run."
  fi
  ok "Bun installed: $(bun --version)"
else
  ok "Bun already installed: $(bun --version)"
fi

# ---------- 2. @celilo/cli ----------
# Just the CLI — the celilo-mgmt module's deploy pulls in
# @celilo/event-bus and the rest as transitive deps. Keeping this
# minimal saves a download + lets celilo-mgmt's own version
# constraints decide what gets installed at deploy time.
# Alpha iteration: track the @alpha dist-tag (the refactored stack lives
# there; @latest is still the prior release). Drop the @alpha suffix at
# graduation. See feedback_alpha_publishes.
info "Installing @celilo/cli@alpha (global)…"
bun add -g @celilo/cli@alpha

if ! command -v celilo >/dev/null 2>&1; then
  fail "Celilo install finished, but 'celilo' is not on PATH. Add $BUN_INSTALL/bin to PATH and re-run."
fi
ok "Celilo CLI installed: $(celilo --version 2>/dev/null || echo '<version check failed>')"

# ---------- 3. Initialize the celilo DB ----------
# The next steps (machine add, module import) all write to the
# celilo DB; create it with defaults so they have somewhere to land.
# The operator can re-configure values later via 'celilo system
# config set' or by re-running 'celilo system apply-config'.
if celilo system config get >/dev/null 2>&1; then
  ok "Celilo DB already initialized; leaving config alone."
else
  info "Initializing celilo DB with defaults…"
  celilo system init --accept-defaults >/dev/null
  ok "Celilo DB initialized."
fi

# ---------- 4. Import the celilo-mgmt module ----------
# Pulls the module artifact from celilo.computer's registry into the
# local module store. After this, 'celilo module list' shows it as
# IMPORTED — the next step (operator-driven) is to earmark a
# machine and deploy.
if celilo module list 2>/dev/null | grep -q '^celilo-mgmt'; then
  ok "celilo-mgmt module already imported."
else
  info "Importing celilo-mgmt module from celilo.computer…"
  if ! celilo module import celilo-mgmt; then
    fail "Could not import celilo-mgmt from the registry. Check connectivity to celilo.computer."
  fi
  ok "celilo-mgmt module imported."
fi

# ---------- 5. Next steps ----------
HOSTNAME_GUESS="$(hostname -s 2>/dev/null || hostname 2>/dev/null || echo my-mgmt-box)"
echo
ok "Bootstrap complete. Celilo CLI + celilo-mgmt module are ready."
echo
echo "Next steps (operator-driven; the bootstrap can't run these for you):"
echo
printf "  %s1.%s Add a PATH line if your shell does not already have %s\$HOME/.bun/bin%s:\n" \
  "$BOLD" "$RESET" "$BOLD" "$RESET"
printf "       %sexport PATH=\"\$HOME/.bun/bin:\$PATH\"%s\n" "$BOLD" "$RESET"
echo
printf "  %s2.%s Register this host in the celilo machine pool:\n" "$BOLD" "$RESET"
printf "       %scelilo machine add --hostname %s --ip 127.0.0.1 --ssh-user \$USER \\\\%s\n" "$BOLD" "$HOSTNAME_GUESS" "$RESET"
printf "       %s  --ssh-key-file ~/.ssh/id_ed25519.pub%s\n" "$BOLD" "$RESET"
echo
printf "  %s3.%s Earmark this host for the celilo-mgmt module:\n" "$BOLD" "$RESET"
printf "       %scelilo machine earmark %s celilo-mgmt%s\n" "$BOLD" "$HOSTNAME_GUESS" "$RESET"
echo
printf "  %s4.%s Configure module variables (subnets, DNS, SSH key):\n" "$BOLD" "$RESET"
printf "       %scelilo module config celilo-mgmt%s\n" "$BOLD" "$RESET"
echo
printf "  %s5.%s Deploy:\n" "$BOLD" "$RESET"
printf "       %scelilo module deploy celilo-mgmt%s\n" "$BOLD" "$RESET"
echo
printf "Full walkthrough:  https://celilo.computer/docs/management-server\n"
