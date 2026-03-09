#!/bin/bash
# Install git hooks for the conductor backend project
# Usage: ./scripts/install-hooks.sh (from conductor/backend directory)

set -e

# Find the git repository root
GIT_ROOT=$(git rev-parse --show-toplevel 2>/dev/null)
if [ -z "$GIT_ROOT" ]; then
  echo "❌ Error: Not in a git repository"
  exit 1
fi

# Get the directory where this script is located (should be conductor/backend/scripts)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOOKS_SOURCE_DIR="$SCRIPT_DIR/hooks"
GIT_HOOKS_DIR="$GIT_ROOT/.git/hooks"

echo "Installing git hooks..."
echo "  Git root: $GIT_ROOT"
echo "  Hooks source: $HOOKS_SOURCE_DIR"

# Create .git/hooks directory if it doesn't exist
mkdir -p "$GIT_HOOKS_DIR"

# Install pre-commit hook
if [ -f "$HOOKS_SOURCE_DIR/pre-commit" ]; then
  echo "  → Installing pre-commit hook..."
  cp "$HOOKS_SOURCE_DIR/pre-commit" "$GIT_HOOKS_DIR/pre-commit"
  chmod +x "$GIT_HOOKS_DIR/pre-commit"
  echo "    ✓ pre-commit hook installed to: $GIT_HOOKS_DIR/pre-commit"
else
  echo "  ⚠ Warning: pre-commit hook not found at $HOOKS_SOURCE_DIR/pre-commit"
  exit 1
fi

echo ""
echo "✅ Git hooks installed successfully"
echo ""
echo "To bypass hooks (not recommended):"
echo "  git commit --no-verify"
echo ""
echo "To uninstall hooks:"
echo "  rm $GIT_HOOKS_DIR/pre-commit"
