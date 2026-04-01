#!/bin/bash
set -e

# System-wide environment for all processes (hooks, ansible, etc.)
echo 'DDNS_ENDPOINT=http://100.64.0.55:8080/update' >> /etc/environment
export DDNS_ENDPOINT="http://100.64.0.55:8080/update"

# Generate SSH keys if needed
/config/ssh/generate-keys.sh /ssh-keys

# Set up SSH
mkdir -p /root/.ssh
cp /ssh-keys/id_ed25519 /root/.ssh/id_ed25519
cp /ssh-keys/id_ed25519.pub /root/.ssh/id_ed25519.pub
chmod 700 /root/.ssh
chmod 600 /root/.ssh/id_ed25519
# Accept all host keys automatically
echo "StrictHostKeyChecking no" > /root/.ssh/config
echo "UserKnownHostsFile /dev/null" >> /root/.ssh/config
chmod 600 /root/.ssh/config

# Routing — DEFAULT_GATEWAY comes from docker-compose environment
# default: 192.168.0.1 (fw-isp), direct-internet: 192.168.0.254 (fw-main)
GATEWAY="${DEFAULT_GATEWAY:-192.168.0.1}"
ip route del default 2>/dev/null || true
ip route add default via "$GATEWAY"
ip route add 10.0.10.0/24 via 192.168.0.254    # dmz via fw-main
ip route add 10.0.20.0/24 via 192.168.0.254    # app via fw-main
ip route add 10.0.30.0/24 via 192.168.0.254    # secure via fw-main

# DNS — use the simulated resolver
echo "nameserver 100.100.0.1" > /etc/resolv.conf

# Create conductor data directory (Linux default: /var/lib/conductor/)
mkdir -p /var/lib/conductor/modules

# Dependencies come from the host bind mount (node_modules/)
# If missing, run 'cd apps/conductor && bun install' on the host first.
cd /conductor/apps/conductor
if [ ! -d node_modules/@clack ]; then
  echo "WARNING: node_modules not found. Run 'cd apps/conductor && bun install' on the host."
fi

# Generate zsh completion script from conductor
mkdir -p /root/.zsh/completions
bun run /conductor/apps/conductor/src/cli/index.ts completion zsh > /root/.zsh/completions/_conductor 2>/dev/null || true

# Shell setup: aliases and completion for zsh
cat > /root/.zshrc << 'ZSHRC'
export PATH="/root/.bun/bin:$PATH"

# Simulated network overrides
export DDNS_ENDPOINT="http://100.64.0.55:8080/update"

# History
HISTFILE=/root/.zsh_history
HISTSIZE=10000
SAVEHIST=10000
setopt SHARE_HISTORY
setopt HIST_IGNORE_DUPS
setopt HIST_IGNORE_SPACE

# Key bindings — emacs mode (ctrl-p/n for history, ctrl-a/e, etc.)
bindkey -e
bindkey '^P' up-history
bindkey '^N' down-history
bindkey '^R' history-incremental-search-backward

# Prompt
PROMPT='%F{cyan}conductor%f:%F{yellow}%~%f# '

# Commands
conductor() { bun run /conductor/apps/conductor/src/cli/index.ts "$@"; }
c() { conductor "$@"; }
alias ll='ls -la'

# Tab completion — use conductor's built-in zsh completion generator
fpath=(~/.zsh/completions $fpath)
autoload -Uz compinit && compinit -u

# Also bind `c` to the same completion
compdef _conductor c

cd /conductor/apps/conductor
ZSHRC

# Also set up bash aliases (for non-zsh shells)
cat > /root/.bashrc << 'BASHRC'
export PATH="/root/.bun/bin:$PATH"
alias conductor='bun run /conductor/apps/conductor/src/cli/index.ts'
alias c='conductor'
cd /conductor/apps/conductor
BASHRC

echo "Management machine ready"
sleep infinity
