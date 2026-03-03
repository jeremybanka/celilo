#!/usr/bin/env bash
#
# Create Lunacycle branding assets
# Requires: ImageMagick (convert command)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Check for ImageMagick
if ! command -v convert &> /dev/null; then
    echo "Error: ImageMagick is not installed"
    echo ""
    echo "Install with:"
    echo "  macOS:  brew install imagemagick"
    echo "  Linux:  sudo apt-get install imagemagick"
    exit 1
fi

echo "Creating Lunacycle branding assets..."

# Colors
MOON_BLUE="#4a90e2"
MOON_SILVER="#c0c0d0"
MOON_GLOW="#6ba3ff"

# Create logo (200x60px)
echo "Creating logo..."
convert -size 200x60 xc:none \
  -font "Arial-Bold" -pointsize 22 -fill "$MOON_SILVER" \
  -gravity west -annotate +45+0 "Lunacycle" \
  -font "Arial" -pointsize 32 -fill "$MOON_BLUE" \
  -gravity west -annotate +5+0 "🌙" \
  "$SCRIPT_DIR/lunacycle-logo.png"

echo "✓ Created lunacycle-logo.png"

# Create favicon (48x48px, 32x32px, 16x16px)
echo "Creating favicon..."
convert -size 48x48 xc:none \
  -font "Arial" -pointsize 36 -fill "$MOON_BLUE" \
  -gravity center -annotate +0+0 "🌙" \
  "$SCRIPT_DIR/lunacycle-favicon-48.png"

convert "$SCRIPT_DIR/lunacycle-favicon-48.png" \
  \( -clone 0 -resize 48x48 \) \
  \( -clone 0 -resize 32x32 \) \
  \( -clone 0 -resize 16x16 \) \
  -delete 0 "$SCRIPT_DIR/lunacycle-favicon.ico"

rm "$SCRIPT_DIR/lunacycle-favicon-48.png"

echo "✓ Created lunacycle-favicon.ico"

# Create sample background (optional, for reference)
echo "Creating sample background..."
convert -size 800x600 \
  gradient:"#0f0f1e-#1a1a2e" \
  "$SCRIPT_DIR/sample-background.png"

echo "✓ Created sample-background.png"

echo ""
echo "Assets created successfully!"
echo ""
echo "Next steps:"
echo "  1. Review assets in branding/ directory"
echo "  2. Deploy to Authentik server:"
echo "     scp lunacycle-logo.png root@10.0.20.30:/opt/authentik/media/branding/"
echo "     scp lunacycle-favicon.ico root@10.0.20.30:/opt/authentik/media/branding/"
echo "  3. Set permissions:"
echo "     ssh root@10.0.20.30 'chown -R authentik:authentik /opt/authentik/media/branding/'"
echo "  4. Apply Terraform branding config:"
echo "     just tf-authentik-apply"
echo ""
echo "Preview:"
echo "  https://auth.example.net"
