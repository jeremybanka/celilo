#!/usr/bin/env bash
#
# Conductor CLI - Zsh Completion Installer
#
# This script installs zsh completion for the Conductor CLI

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Completion files
COMPLETION_FILE="_conductor"
COMPLETION_DIR="$HOME/.zsh/completions"
ZSHRC="$HOME/.zshrc"

echo -e "${BLUE}🎛️  Conductor CLI - Zsh Completion Installer${NC}\n"

# Check if zsh is installed
if ! command -v zsh &> /dev/null; then
    echo -e "${RED}✗ zsh not found. Please install zsh first.${NC}"
    exit 1
fi

echo -e "${GREEN}✓${NC} zsh detected"

# Get script directory (where completion files are)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_FILE="$SCRIPT_DIR/$COMPLETION_FILE"

# Check if source file exists
if [[ ! -f "$SOURCE_FILE" ]]; then
    echo -e "${RED}✗ Completion file not found: $SOURCE_FILE${NC}"
    exit 1
fi

echo -e "${GREEN}✓${NC} Found completion script"

# Create completions directory
if [[ ! -d "$COMPLETION_DIR" ]]; then
    echo -e "${YELLOW}→${NC} Creating completions directory: $COMPLETION_DIR"
    mkdir -p "$COMPLETION_DIR"
fi

# Copy completion file
echo -e "${YELLOW}→${NC} Installing completion script..."
cp "$SOURCE_FILE" "$COMPLETION_DIR/$COMPLETION_FILE"
chmod 644 "$COMPLETION_DIR/$COMPLETION_FILE"

echo -e "${GREEN}✓${NC} Completion script installed to $COMPLETION_DIR"

# Check if .zshrc exists
if [[ ! -f "$ZSHRC" ]]; then
    echo -e "${YELLOW}⚠${NC}  No .zshrc found, creating one..."
    touch "$ZSHRC"
fi

# Check if fpath is already configured
if grep -q "fpath=.*\.zsh/completions" "$ZSHRC"; then
    echo -e "${GREEN}✓${NC} Completion directory already in fpath"
else
    echo -e "${YELLOW}→${NC} Adding completion directory to .zshrc..."

    # Check if compinit exists - if so, insert fpath BEFORE it
    if grep -qn "autoload.*compinit" "$ZSHRC"; then
        # Find the line number of the first compinit
        COMPINIT_LINE=$(grep -n "autoload.*compinit" "$ZSHRC" | head -1 | cut -d: -f1)

        # Insert fpath before compinit using sed
        # macOS sed requires -i '' for in-place editing
        sed -i '' "${COMPINIT_LINE}i\\
# Conductor CLI completions\\
fpath=(~/.zsh/completions \$fpath)\\

" "$ZSHRC"
        echo -e "${GREEN}✓${NC} Added completion directory before compinit"
    else
        # No compinit found, append both fpath and compinit at end
        echo "" >> "$ZSHRC"
        echo "# Conductor CLI completions" >> "$ZSHRC"
        echo "fpath=(~/.zsh/completions \$fpath)" >> "$ZSHRC"
        echo "autoload -Uz compinit && compinit" >> "$ZSHRC"
        echo -e "${GREEN}✓${NC} Added completion directory and compinit"
    fi
fi

# Check if compinit is configured (in case we just added it)
if ! grep -q "autoload.*compinit" "$ZSHRC"; then
    echo -e "${YELLOW}→${NC} Adding compinit to .zshrc..."
    echo "autoload -Uz compinit && compinit" >> "$ZSHRC"
    echo -e "${GREEN}✓${NC} Added compinit initialization"
else
    echo -e "${GREEN}✓${NC} compinit already configured"
fi

# Clear completion cache
if ls "$HOME"/.zcompdump* &> /dev/null; then
    echo -e "${YELLOW}→${NC} Clearing completion cache..."
    rm -rf "$HOME"/.zcompdump*
    echo -e "${GREEN}✓${NC} Cache cleared"
fi

echo ""
echo -e "${GREEN}✅ Installation complete!${NC}"
echo ""
echo "To activate completions:"
echo -e "  1. Restart your shell: ${BLUE}exec zsh${NC}"
echo -e "  2. Or reload your config: ${BLUE}source ~/.zshrc${NC}"
echo ""
echo "Try it out:"
echo -e "  ${BLUE}conductor plugin <TAB>${NC}"
echo -e "  ${BLUE}conductor system config set <TAB>${NC}"
echo ""
echo "For more information, see: completions/README.md"
