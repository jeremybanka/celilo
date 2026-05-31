#!/usr/bin/env bash
# /usr/local/bin/celilo — installed by the celilo deb.
#
# Wraps the bun+mise invocation of @celilo/cli installed at
# $CELILO_HOME (default /var/celilo).
#
# Behavior:
#   1. Source /etc/celilo/env if present (AWS creds, overrides).
#   2. Verify $CELILO_HOME exists and is a celilo install.
#   3. If invoked as a user other than 'celilo', drop to that user
#      via sudo -u celilo (passwordless for members of the 'celilo'
#      group; see /etc/sudoers.d/celilo).
#   4. exec mise + bun + @celilo/cli with all arguments.

set -e

# 1. Load env file (best-effort; missing is fine).
if [ -f /etc/celilo/env ]; then
  set -a
  # shellcheck disable=SC1091
  . /etc/celilo/env
  set +a
fi

CELILO_HOME="${CELILO_HOME:-/var/celilo}"

# celilo's state (DB, fleet SSH key, event-bus socket) lives flat under
# CELILO_HOME — writable by the unprivileged celilo user, and the single
# location the celilo-mgmt module agrees on (its db_path defaults to
# $CELILO_HOME/celilo.db). Without this, celilo would fall back to the
# celilo user's XDG dir (~celilo/.local/share/celilo), which the module's
# /var/celilo-based paths wouldn't match. Operators can override in
# /etc/celilo/env.
export CELILO_DATA_DIR="${CELILO_DATA_DIR:-$CELILO_HOME}"

# 2. Sanity-check the install root.
if [ ! -d "$CELILO_HOME" ]; then
  echo "celilo: CELILO_HOME=$CELILO_HOME does not exist" >&2
  echo "  (re-run 'sudo apt install --reinstall celilo' to initialize)" >&2
  exit 1
fi
if [ ! -f "$CELILO_HOME/node_modules/@celilo/cli/package.json" ]; then
  echo "celilo: $CELILO_HOME does not contain a celilo install" >&2
  echo "  (expected node_modules/@celilo/cli/package.json)" >&2
  echo "  Try 'sudo apt install --reinstall celilo' to repopulate." >&2
  exit 1
fi

# 3. Drop privileges if not already the celilo user.
if [ "$(id -un)" != "celilo" ]; then
  exec sudo -u celilo "$0" "$@"
fi

# 4. Run the CLI. mise picks up .mise.toml from the cwd to put bun on
#    PATH; the @celilo/cli bin wrapper is itself bash and self-locates
#    its package dir, so we exec it directly.
cd "$CELILO_HOME"
exec mise exec -- node_modules/@celilo/cli/bin/celilo "$@"
