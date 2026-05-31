#!/bin/bash
# deploy-once.sh — deploy the celilo management server, OUTSIDE any dpkg
# transaction.
#
# celilo-bootstrap's postinst cannot deploy synchronously: the celilo-mgmt
# deploy runs Ansible whose apt tasks invoke apt-get, and a postinst runs
# *inside* the `apt install celilo-bootstrap` dpkg transaction — the nested
# apt re-enters the half-configured package and dpkg aborts (Debian policy:
# maintainer scripts must not invoke apt/dpkg). So the postinst defers to
# this script, which first waits for the dpkg/apt locks to clear (i.e. for
# the triggering apt run to finish) and only then deploys.
#
# Invoked two ways (see postinst):
#   - systemd oneshot (celilo-bootstrap-deploy.service) on systemd boxes;
#   - a detached `setsid` background process where systemd is absent.

set -e

CELILO=/usr/local/bin/celilo

# Wait (up to ~2 min) for the dpkg/apt locks to free. fuser exits 0 while a
# process holds the lock; once both are free we're outside the transaction.
for _ in $(seq 1 120); do
  if ! fuser /var/lib/dpkg/lock-frontend >/dev/null 2>&1 &&
     ! fuser /var/lib/dpkg/lock >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

echo "celilo-bootstrap: deploying the management server..."
"$CELILO" module deploy celilo-mgmt
echo "celilo-bootstrap: management server ready."
