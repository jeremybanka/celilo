#!/usr/bin/env bash
# Celilo installer — https://celilo.computer
#
# Usage:
#   curl -fsSL https://celilo.computer/install.sh | bash
#   curl -fsSL https://celilo.computer/install.sh | bash -s -- --yes
#   curl -fsSL https://celilo.computer/install.sh | bash -s -- --skip-init --skip-daemon
#
# What it does:
#   1. Installs Bun (https://bun.sh) if it's missing
#   2. Installs @celilo/cli, @celilo/event-bus, @celilo/e2e as global Bun packages
#   3. Points out the line to add to your shell rc so $PATH stays right
#   4. Runs `celilo system init`            (interactive — skip with --skip-init)
#   5. Runs `celilo events install-daemon`  (interactive — skip with --skip-daemon)

set -euo pipefail

# ---------- options ----------
SKIP_INIT=0
SKIP_DAEMON=0
ASSUME_YES=0
for arg in "$@"; do
  case "$arg" in
    --skip-init)   SKIP_INIT=1 ;;
    --skip-daemon) SKIP_DAEMON=1 ;;
    -y|--yes)      ASSUME_YES=1 ;;
    -h|--help)
      cat <<'EOF'
Celilo installer — https://celilo.computer

Usage:
  curl -fsSL https://celilo.computer/install.sh | bash
  curl -fsSL https://celilo.computer/install.sh | bash -s -- [options]

Options:
  --skip-init     Skip 'celilo system init'
  --skip-daemon   Skip 'celilo events install-daemon'
  -y, --yes       Assume yes to confirmation prompts
  -h, --help      Show this help
EOF
      exit 0
      ;;
    *) printf 'Unknown option: %s\n' "$arg" >&2; exit 1 ;;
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

# ---------- tty detection ----------
# When this script is piped from curl, bash's stdin is the script itself,
# not the user's terminal. Read prompts from /dev/tty when available so
# the interactive `celilo` commands at the end still work.
HAS_TTY=0
if : </dev/tty >/dev/null 2>&1; then
  HAS_TTY=1
fi

confirm() {
  local prompt="$1"
  if [ "$ASSUME_YES" = "1" ]; then return 0; fi
  if [ "$HAS_TTY" != "1" ]; then return 1; fi
  local reply=""
  printf '%s[celilo]%s %s [Y/n] ' "$BLUE" "$RESET" "$prompt" >&2
  read -r reply </dev/tty || reply=""
  case "$reply" in
    ""|y|Y|yes|YES|Yes) return 0 ;;
    *) return 1 ;;
  esac
}

# ---------- preflight ----------
case "$(uname -s)" in
  Darwin|Linux) ;;
  *) fail "Unsupported OS: $(uname -s). Celilo runs on macOS and Linux." ;;
esac

for cmd in curl unzip; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    fail "Missing required command: $cmd. Install it and re-run."
  fi
done

# ---------- 1. Bun ----------
export BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
export PATH="$BUN_INSTALL/bin:$PATH"

if ! command -v bun >/dev/null 2>&1; then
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
if [ -n "$RC_FILE" ] && [ -f "$RC_FILE" ] && grep -qs '\.bun/bin' "$RC_FILE"; then
  : # already set up by Bun's installer
elif [ -n "$RC_FILE" ]; then
  warn "Add this line to $RC_FILE so 'celilo' is on your PATH in new shells:"
  printf '      %s\n' "$PATH_LINE"
else
  warn "Add this line to your shell init so 'celilo' is on your PATH:"
  printf '      %s\n' "$PATH_LINE"
fi

# ---------- 4. celilo system init ----------
echo
if [ "$SKIP_INIT" = "1" ]; then
  info "Skipping 'celilo system init' (--skip-init)."
elif [ "$HAS_TTY" != "1" ] && [ "$ASSUME_YES" != "1" ]; then
  warn "No terminal detected — skipping 'celilo system init'. Run it manually:"
  warn "  celilo system init"
elif confirm "Run 'celilo system init' now? (sets up the Celilo database & network config)"; then
  info "Running 'celilo system init'…"
  if [ "$HAS_TTY" = "1" ]; then
    celilo system init </dev/tty
  else
    celilo system init --accept-defaults
  fi
else
  warn "Skipped. Run it manually when ready:  celilo system init"
fi

# ---------- 5. celilo events install-daemon ----------
echo
if [ "$SKIP_DAEMON" = "1" ]; then
  info "Skipping 'celilo events install-daemon' (--skip-daemon)."
elif [ "$HAS_TTY" != "1" ] && [ "$ASSUME_YES" != "1" ]; then
  warn "No terminal detected — skipping 'celilo events install-daemon'. Run it manually:"
  warn "  celilo events install-daemon"
elif confirm "Install the Celilo event-bus daemon now?"; then
  info "Installing the Celilo event-bus daemon…"
  if [ "$HAS_TTY" = "1" ]; then
    celilo events install-daemon </dev/tty
  else
    celilo events install-daemon
  fi
else
  warn "Skipped. Run it manually when ready:  celilo events install-daemon"
fi

# ---------- summary ----------
echo
ok "Celilo is installed."
echo
echo "Next steps:"
echo "  • Open a new terminal (or run 'exec \$SHELL') so PATH picks up Bun."
echo "  • celilo --version          # confirm install"
echo "  • celilo service add        # add Proxmox or another container host"
echo "  • https://celilo.computer/docs   # full walkthrough"
