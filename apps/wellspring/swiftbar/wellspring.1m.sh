#!/bin/bash
# <swiftbar.title>wellspring</swiftbar.title>
# <swiftbar.version>v1.0</swiftbar.version>
# <swiftbar.desc>Network diagnosis as a ladder: what to fix first, and what it explains.</swiftbar.desc>
# <swiftbar.dependencies>wellspring</swiftbar.dependencies>
# <swiftbar.abouturl>https://git.celilo.computer/celilo/celilo</swiftbar.abouturl>
# <swiftbar.refreshOnOpen>true</swiftbar.refreshOnOpen>
# <swiftbar.hideAbout>true</swiftbar.hideAbout>
# <swiftbar.hideRunInTerminal>true</swiftbar.hideRunInTerminal>
# <swiftbar.hideLastUpdated>true</swiftbar.hideLastUpdated>
# <swiftbar.hideDisablePlugin>true</swiftbar.hideDisablePlugin>
#
# The filename's `1m` sets the scheduled interval; `refreshOnOpen` re-runs this
# before the menu is presented. EVERY run — tick or open — is the quick tier:
#
#   any refresh  ->  `ws --menubar --quick`   local reads only, ~0.2s
#
# The menu USED to run the full ladder on open. It was measured at 5s on a
# healthy network and up to the whole 30s budget on a broken one — because a
# broken network means every probe runs to its timeout, and a broken network is
# exactly when you click the icon. A menu that takes 20s to appear is not a
# diagnostic, so the expensive rungs are opt-in: "Run the full ladder" in the
# menu, which refreshes this when it finishes.
#
# The cheap tier catches every fault this tool has actually found, because
# those were all configuration disagreements.

set -u

# Find an INSTALLED `ws`. SwiftBar runs plugins with a minimal PATH, so a bare
# `command -v` is not enough on its own — and this must never assume a git
# checkout, since the plugin lives in SwiftBar's folder, not in the repo.
WS="$(command -v ws 2>/dev/null || true)"
if [ -z "$WS" ]; then
  for candidate in /usr/local/bin/ws /opt/homebrew/bin/ws "$HOME/.bun/bin/ws"; do
    if [ -x "$candidate" ]; then
      WS="$candidate"
      break
    fi
  done
fi

if [ -z "$WS" ]; then
  # Fail LEGIBLY, in the menu, saying where it looked. A plugin that just exits
  # non-zero gets SwiftBar's own generic error, which tells the operator
  # nothing about what to do.
  echo "⚠"
  echo "---"
  echo "wellspring (ws) is not installed | color=red"
  echo "Looked on \$PATH, /usr/local/bin, /opt/homebrew/bin, ~/.bun/bin"
  echo "Install it and refresh | refresh=true"
  exit 0
fi

# Nothing SwiftBar can ask for — Schedule, MenuOpen, FirstLaunch, WakeFromSleep,
# a refresh after an action — makes this pay for a probe. The icon says
# `partial` most of the time as a result, which is what it should say.
OUTPUT="$("$WS" --menubar --quick 2>/dev/null)"

# VERIFY WE GOT A MENU, rather than trusting that we did.
#
# A `ws` predating `--menubar` ignores the flag and prints its ordinary report,
# exiting 0 — so an exit code proves nothing. Found live: a stale
# /usr/local/bin/ws did exactly this, which in a plugin means the full ladder
# every minute AND an unreadable menu, with nothing saying why.
#
# SwiftBar's format guarantees a line of exactly `---` separating title from
# menu. Its absence means whatever we ran is not speaking this protocol.
if ! printf '%s\n' "$OUTPUT" | grep -qx -- '---'; then
  echo "⚠"
  echo "---"
  echo "$WS does not support --menubar | color=red"
  echo "It is probably an older build. Rebuild and reinstall it, then refresh."
  echo "Refresh | refresh=true"
  exit 0
fi

printf '%s\n' "$OUTPUT"
