# Lunacycle Branding Assets

This directory contains branding assets for the Authentik identity management system.

## Theme: Moon Motif

The Lunacycle branding uses a moon-inspired design with:
- **Color Palette**: Deep blues, silvers, and subtle glows
- **Primary Color**: Moon Blue (#4a90e2)
- **Accent Color**: Moon Glow (#6ba3ff)
- **Background**: Dark gradient (#0f0f1e → #1a1a2e → #16213e)

## Required Assets

### Logo (`lunacycle-logo.png`)
- **Format**: PNG with transparency
- **Size**: 200x60px (or similar 3:1 ratio)
- **Content**: "Lunacycle" text with moon icon
- **Background**: Transparent
- **Colors**: White/silver text with blue moon accent

### Favicon (`lunacycle-favicon.ico`)
- **Format**: ICO (multi-size: 16x16, 32x32, 48x48)
- **Content**: Crescent moon icon
- **Colors**: Blue on transparent

## ASCII Art Reference

```
  ╔═══════════════════════════════════════╗
  ║                                       ║
  ║     🌙  L U N A C Y C L E             ║
  ║                                       ║
  ║          Identity Management          ║
  ║                                       ║
  ╚═══════════════════════════════════════╝
```

## Crescent Moon Icon (ASCII)

```
      ___
   .-'   '-.
  /         \
 |           |
 |    🌙     |
  \         /
   '-.___.─'
```

## Deployment

### Manual Deployment

```bash
# Upload assets to Authentik server
scp lunacycle-logo.png root@10.0.20.30:/opt/authentik/media/branding/
scp lunacycle-favicon.ico root@10.0.20.30:/opt/authentik/media/branding/

# Ensure correct ownership
ssh root@10.0.20.30 'chown -R authentik:authentik /opt/authentik/media/branding/'

# Verify assets
ssh root@10.0.20.30 'ls -la /opt/authentik/media/branding/'
```

### Automated Deployment (Future)

Add to Ansible playbook:

```yaml
- name: Create branding directory
  ansible.builtin.file:
    path: /opt/authentik/media/branding
    state: directory
    owner: authentik
    group: authentik
    mode: '0755'

- name: Deploy branding assets
  ansible.builtin.copy:
    src: "{{ item }}"
    dest: /opt/authentik/media/branding/
    owner: authentik
    group: authentik
    mode: '0644'
  loop:
    - branding/lunacycle-logo.png
    - branding/lunacycle-favicon.ico
```

## Creating Assets

### Option 1: Use Existing Logo

If you have an existing Lunacycle logo, resize and optimize it:

```bash
# Resize logo to 200x60
convert existing-logo.png -resize 200x60 lunacycle-logo.png

# Create favicon from logo
convert lunacycle-logo.png -resize 48x48 lunacycle-favicon.ico
```

### Option 2: Generate Simple Text Logo

Use ImageMagick to create a simple text-based logo:

```bash
# Create logo with moon emoji and text
convert -size 200x60 xc:transparent \
  -font Arial-Bold -pointsize 24 -fill '#c0c0d0' \
  -gravity west -annotate +10+0 '🌙 Lunacycle' \
  lunacycle-logo.png

# Create favicon from moon emoji
convert -size 48x48 xc:transparent \
  -font Arial -pointsize 32 -fill '#4a90e2' \
  -gravity center -annotate +0+0 '🌙' \
  lunacycle-favicon.ico
```

### Option 3: Use Online Tools

- **Canva**: Create custom logo with moon graphics
- **Figma**: Design moon-themed branding
- **Favicon.io**: Generate favicons from emoji or text

## Color Reference

```css
/* Copy these colors for design tools */

Moon Blue:    #4a90e2
Moon Glow:    #6ba3ff
Moon Silver:  #c0c0d0
Moon Dark:    #1a1a2e
Moon Darker:  #0f0f1e
Night Sky:    #16213e
```

## Preview

Once deployed, view the branding at:
- **Login Page**: https://auth.example.net
- **Admin Interface**: https://admin.example.net/if/admin

## Testing

```bash
# Test that assets are accessible
curl -I https://auth.example.net/media/branding/lunacycle-logo.png
curl -I https://auth.example.net/media/branding/lunacycle-favicon.ico

# Should return 200 OK
```

## Notes

- Assets are stored in `/opt/authentik/media/branding/` on the Authentik server
- This directory persists across container restarts
- If you change assets, clear browser cache to see updates
- Terraform references assets by path, doesn't upload them
- Consider adding branding assets to backup procedures
