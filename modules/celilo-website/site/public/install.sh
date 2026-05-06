#!/usr/bin/env bash
# Celilo installer — https://celilo.computer
#
# Usage:
#   curl -fsSL https://celilo.computer/install.sh | bash
#
# What it does (non-interactive — safe to run from CI / cloud-init):
#   1. Installs Bun (https://bun.sh) if it's missing
#   2. Installs @celilo/cli, @celilo/event-bus, @celilo/e2e as global Bun packages
#   3. Prints next steps (PATH, `celilo system init`, optional event-bus daemon)
#
# It does NOT run `celilo system init` (interactive — needs you at the keyboard).
# It does NOT install the event-bus daemon. Both are listed in the next-steps
# block at the end so you can run them when you're ready.

set -euo pipefail

# ---------- options ----------
# Lenient by design: this is the user's first contact with Celilo, and a
# hard-exit on a stale flag (e.g. someone copy-pastes an old curl-pipe from
# the docs that still has --skip-init) is a worse first impression than
# warning and continuing. We only recognize -h/--help; anything else gets
# a soft warning. If we add behavior-changing flags later, document the
# tradeoff at that time.
for arg in "$@"; do
  case "$arg" in
    -h|--help)
      cat <<'EOF'
Celilo installer — https://celilo.computer

Usage:
  curl -fsSL https://celilo.computer/install.sh | bash

The installer is non-interactive. It installs Bun, the Celilo CLI, the event
bus library, and the e2e harness, then prints next steps.

Options:
  -h, --help      Show this help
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

info() { printf '%s[celilo]%s %s\n' "$BLUE"  "$RESET" "$*"; }
ok()   { printf '%s[celilo]%s %s\n' "$GREEN" "$RESET" "$*"; }
warn() { printf '%s[celilo]%s %s\n' "$YELLOW" "$RESET" "$*"; }
fail() { printf '%s[celilo]%s %s\n' "$RED"   "$RESET" "$*" >&2; exit 1; }

# ---------- preflight ----------
case "$(uname -s)" in
  Darwin|Linux) ;;
  *) fail "Unsupported OS: $(uname -s). Celilo runs on macOS and Linux." ;;
esac

if ! command -v curl >/dev/null 2>&1; then
  fail "Missing required command: curl. Install it and re-run."
fi

# ---------- 1. Bun ----------
export BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
export PATH="$BUN_INSTALL/bin:$PATH"

if ! command -v bun >/dev/null 2>&1; then
  # Bun's installer ships its release as a .zip, so we need unzip — but only
  # when Bun is actually missing. If Bun is already installed, no unzip needed.
  if ! command -v unzip >/dev/null 2>&1; then
    case "$(uname -s)" in
      Linux)
        if   command -v apt-get >/dev/null 2>&1; then hint="sudo apt-get install unzip"
        elif command -v dnf     >/dev/null 2>&1; then hint="sudo dnf install unzip"
        elif command -v yum     >/dev/null 2>&1; then hint="sudo yum install unzip"
        elif command -v pacman  >/dev/null 2>&1; then hint="sudo pacman -S unzip"
        elif command -v apk     >/dev/null 2>&1; then hint="sudo apk add unzip"
        else hint="install 'unzip' via your package manager"
        fi
        ;;
      Darwin) hint="brew install unzip  (or use macOS's bundled unzip from /usr/bin)" ;;
      *)      hint="install 'unzip' via your package manager" ;;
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

# ---------- 2. Celilo packages ----------
info "Installing @celilo/cli, @celilo/event-bus, @celilo/e2e (global)…"
bun add -g @celilo/cli @celilo/event-bus @celilo/e2e

if ! command -v celilo >/dev/null 2>&1; then
  fail "Celilo install finished, but 'celilo' is not on PATH. Add $BUN_INSTALL/bin to PATH and re-run."
fi

ok "Celilo CLI installed: $(celilo --version 2>/dev/null || echo '<version check failed>')"

# ---------- 3. PATH advisory ----------
RC_FILE=""
case "${SHELL:-}" in
  */zsh) RC_FILE="$HOME/.zshrc" ;;
  */bash)
    if   [ -f "$HOME/.bashrc" ];       then RC_FILE="$HOME/.bashrc"
    elif [ -f "$HOME/.bash_profile" ]; then RC_FILE="$HOME/.bash_profile"
    fi
    ;;
  */fish) RC_FILE="$HOME/.config/fish/config.fish" ;;
esac

PATH_LINE='export PATH="$HOME/.bun/bin:$PATH"'
PATH_NEEDS_RC=0
if [ -n "$RC_FILE" ] && [ -f "$RC_FILE" ] && grep -qs '\.bun/bin' "$RC_FILE"; then
  : # already set up by Bun's installer — nothing to do
else
  PATH_NEEDS_RC=1
fi

# ---------- 4. summary / next steps ----------
echo
ok "Celilo is installed."
echo
echo "Next steps:"
STEP=1
if [ "$PATH_NEEDS_RC" = "1" ]; then
  RC_TARGET="${RC_FILE:-your shell rc}"
  printf "  %d. Add Bun to your PATH so 'celilo' works in new shells:\n" "$STEP"
  printf "       echo %s >> %s\n" "'$PATH_LINE'" "$RC_TARGET"
  printf "       exec \$SHELL\n"
  STEP=$((STEP + 1))
fi
printf '  %d. Initialize the Celilo database and network config (interactive):\n' "$STEP"
printf '       celilo system init\n'
STEP=$((STEP + 1))
printf '  %d. (Optional) Install the event-bus daemon to stream deploy progress\n' "$STEP"
printf '     through a persistent system service:\n'
printf '       celilo events install-daemon\n'
STEP=$((STEP + 1))
printf '  %d. Add an infrastructure provider (Proxmox, Digital Ocean, ...):\n' "$STEP"
printf '       celilo service add\n'
STEP=$((STEP + 1))
printf '  %d. Full walkthrough: https://celilo.computer/docs\n' "$STEP"
