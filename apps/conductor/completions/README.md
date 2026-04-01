# Conductor CLI Completions

This directory contains shell completion scripts for the Conductor CLI.

## Zsh Completion

### Quick Install

```bash
# From the conductor directory, run:
./completions/install-zsh-completion.sh
```

### Manual Installation

1. **Create completions directory** (if it doesn't exist):
   ```bash
   mkdir -p ~/.zsh/completions
   ```

2. **Copy completion script**:
   ```bash
   cp completions/_conductor ~/.zsh/completions/
   ```

3. **Add to your `~/.zshrc`** (if not already present):

   **IMPORTANT**: The `fpath` line MUST come BEFORE `compinit` is called:

   ```bash
   # Add custom completions directory to fpath (BEFORE compinit)
   fpath=(~/.zsh/completions $fpath)

   # Initialize completion system
   autoload -Uz compinit && compinit
   ```

   If your `.zshrc` already has `compinit`, insert the `fpath` line before it.

4. **Reload your shell**:
   ```bash
   exec zsh
   ```

### Features

**Command completion:**
```bash
conductor <TAB>
# Shows: module, system, secret, package, ipam, help
```

**Subcommand completion:**
```bash
conductor module <TAB>
# Shows: import, list, remove, audit, config, show-config, build, generate
```

**Module ID completion** (dynamic from database):
```bash
conductor module generate <TAB>
# Shows: homebridge, caddy, dns-external, etc. (from installed modules)
```

**System config key completion:**
```bash
conductor system config set <TAB>
# Shows: proxmox.api_url, network.dmz.subnet, dns.primary, etc.
```

**File path completion:**
```bash
conductor module import <TAB>
# Shows: directories and files with intelligent path completion
```

**Flag completion:**
```bash
conductor module import --<TAB>
# Shows: --target, --auto-generate-secrets
```

### How It Works

The completion script:
1. **Parses command structure** - Understands all Conductor commands and subcommands
2. **Queries database** - Dynamically fetches installed module IDs from SQLite database
3. **Provides context-aware suggestions** - Different completions based on command context
4. **Includes descriptions** - Shows helpful descriptions for each option

### Dynamic Module ID Completion

Module IDs are fetched dynamically from your Conductor database:
- **Database location**: `$CONDUCTOR_DB_PATH` or `~/Library/Application Support/conductor/conductor.db`
- **Fallback**: Shows common module names if database is not accessible
- **Performance**: Cached by zsh completion system

### Troubleshooting

**Completions not working?**

1. **Check fpath comes BEFORE compinit in `~/.zshrc`**:
   ```bash
   grep -n "fpath.*completions\|compinit" ~/.zshrc
   ```
   The `fpath` line number must be LOWER than `compinit`. If not, move it before `compinit` and reload.

2. Check that completion script is in your `$fpath`:
   ```bash
   echo $fpath | grep completions
   ```

3. Verify compinit is called in `~/.zshrc`:
   ```bash
   grep compinit ~/.zshrc
   ```

4. Rebuild completion cache:
   ```bash
   rm -rf ~/.zcompdump* && exec zsh
   ```

5. Check for errors:
   ```bash
   autoload -Uz compinit && compinit -C
   ```

**Module IDs not showing?**

- Ensure database exists and is readable
- Check `CONDUCTOR_DB_PATH` environment variable
- Verify sqlite3 is installed: `which sqlite3`

### Customization

You can customize the completion behavior by editing `~/.zsh/completions/_conductor`:

**Add custom module-specific config keys:**
```zsh
_conductor_config_keys() {
  local config_keys=(
    # Add your module's config keys here
    'custom_key:Custom configuration value'
  )
  _describe 'config key' config_keys
}
```

**Change database location:**
```zsh
# In your ~/.zshrc before completion loads:
export CONDUCTOR_DB_PATH="/custom/path/to/conductor.db"
```

## Future Completions

- **Bash completion** - Coming soon
- **Fish completion** - Planned

## Development

### Testing Completions

```bash
# Test completion for specific command
_conductor module <TAB>

# Debug completion
zsh -f  # Start clean zsh
autoload -Uz compinit && compinit
source completions/_conductor
conductor module <TAB>
```

### Adding New Commands

When adding new commands to Conductor:

1. Update `_conductor_commands()` for top-level commands
2. Add command-specific function (e.g., `_conductor_newcommand()`)
3. Update the main switch statement in `_conductor()`
4. Add config keys, if applicable, to dynamic completion functions

## Contributing

Improvements to completion scripts are welcome! Consider:
- More intelligent context-aware completions
- Caching strategies for better performance
- Support for additional shells
- Better error handling for database queries
