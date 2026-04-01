# Conductor CLI - Completion Examples

This document shows examples of tab completion in action.

## Installation

```bash
# Quick install
./completions/install-zsh-completion.sh

# Then reload shell
exec zsh
```

## Completion Examples

### Main Commands

```bash
$ conductor <TAB>
help    -- Show help information
ipam    -- IP address management (allocate, reserve, release)
package -- Create module packages (.netapp files)
module  -- Manage modules (import, generate, configure)
secret  -- Manage module secrets
system  -- System configuration and initialization
```

### Module Management

**Module subcommands:**
```bash
$ conductor module <TAB>
audit       -- Verify module integrity
build       -- Execute module build scripts
config      -- Get or set module configuration
generate    -- Generate infrastructure code
import      -- Import module from directory or package
list        -- List all installed modules
remove      -- Remove a module and its data
show-config -- Show all configuration including derived values
show-zone   -- Show module network zone and config
```

**Module IDs (dynamic from database):**
```bash
$ conductor module generate <TAB>
caddy        -- Reverse proxy module
dns-external -- External DNS module
homebridge   -- IoT bridge module
```

**Import with flags:**
```bash
$ conductor module import --<TAB>
--auto-generate-secrets -- Auto-generate capability secrets
--target                -- Target directory

$ conductor module import ./modules/<TAB>
[Shows directories and .netapp files]
```

**Module config:**
```bash
$ conductor module config <TAB>
get -- Get configuration value
set -- Set configuration value

$ conductor module config set homebridge <TAB>
bridge_name     -- Bridge name
bridge_pin      -- Bridge PIN
bridge_port     -- Bridge port
bridge_username -- Bridge username
container_ip    -- Container IP address
cores           -- CPU cores
gateway         -- Network gateway
hostname        -- Container hostname
memory          -- Memory in MB
rootfs_size     -- Root filesystem size
storage         -- Storage location
target_node     -- Proxmox target node
vlan            -- VLAN ID
vmid            -- Proxmox VM ID
```

### System Configuration

**System subcommands:**
```bash
$ conductor system <TAB>
config         -- Get or set system configuration
init           -- Initialize system configuration
secret         -- Get or set system secrets
vault-password -- Display Ansible vault password
```

**System config keys:**
```bash
$ conductor system config set <TAB>
admin.email                    -- Administrator email
dns.fallback                   -- Fallback DNS servers
dns.primary                    -- Primary DNS server
network.app.gateway            -- App gateway IP
network.app.subnet             -- App subnet
network.app.vlan               -- App VLAN ID
network.bridge                 -- Network bridge name
network.dmz.gateway            -- DMZ gateway IP
network.dmz.subnet             -- DMZ subnet
network.dmz.vlan               -- DMZ VLAN ID
network.internal.gateway       -- Internal gateway IP
network.internal.subnet        -- Internal subnet
network.secure.gateway         -- Secure gateway IP
network.secure.subnet          -- Secure subnet
network.secure.vlan            -- Secure VLAN ID
primary_domain                 -- Primary domain name
proxmox.api_url                -- Proxmox API URL
proxmox.default_target_node    -- Default Proxmox node
proxmox.lxc_template           -- LXC container template
routing.internal_gateway       -- Internal gateway IP
ssh.public_key                 -- SSH public key
```

**System init:**
```bash
$ conductor system init --<TAB>
--defaults -- Use default values without prompting
```

### Secrets Management

**Module secrets:**
```bash
$ conductor secret set <TAB>
caddy        -- Reverse proxy module
dns-external -- External DNS module
homebridge   -- IoT bridge module

$ conductor secret set homebridge <TAB>
[Prompts for secret key name]
```

**System secrets:**
```bash
$ conductor system secret set <TAB>
proxmox.root_password -- Proxmox root password
```

### Package Management

```bash
$ conductor package <TAB>
[Shows directories]

$ conductor package ./modules/homebridge --<TAB>
--output -- Output file path
```

### IPAM (IP Address Management)

```bash
$ conductor ipam <TAB>
allocate -- Allocate VMID and IP for module
release  -- Release allocated resources
reserve  -- Reserve specific VMID and IP
show     -- Show allocations for subnet

$ conductor ipam allocate <TAB>
caddy        -- Reverse proxy module
dns-external -- External DNS module
homebridge   -- IoT bridge module
```

## Workflow Examples

### Complete Module Import Workflow

```bash
# Import module
$ conductor module import ./modules/homebridge<TAB>
./modules/homebridge/ [auto-completed]

# Configure module
$ conductor module config set homebridge<TAB> hostname<TAB> iot

# Set secrets
$ conductor secret set homebridge<TAB> api_key mykey123

# Generate infrastructure
$ conductor module generate homebridge<TAB>
```

### System Configuration Workflow

```bash
# Initialize system
$ conductor system init --defaults<TAB>

# Set DNS
$ conductor system config set dns.primary<TAB> 1.1.1.1

# Set Proxmox URL
$ conductor system config set proxmox.api_url<TAB> https://proxmox.local:8006

# Set secrets
$ conductor system secret set proxmox.root_password<TAB> [prompted securely]
```

## Tips

1. **Tab twice** to see all options if there are many completions
2. **Type prefix + tab** to filter: `conductor module g<TAB>` → `generate`
3. **Use flags anywhere**: `conductor module import <TAB> --target ~/custom`
4. **Context-aware**: Completions change based on previous arguments
5. **Descriptions included**: See what each option does inline

## Dynamic Completions

Some completions are **dynamic** (fetched from your database):

- **Module IDs**: Shows your actually installed modules
- **Config keys**: Module-specific keys based on manifest
- **Secret keys**: Available secrets for each module

These require:
- SQLite database accessible at `$CONDUCTOR_DB_PATH` or default location
- `sqlite3` command available
- Database permissions (readable by your user)

If database is not accessible, completions fall back to common/example values.

## Performance

Completions are **fast** because:
- Zsh caches completion results
- Database queries are simple SELECT statements
- Only queries when actually completing module IDs
- Fallback to static completions if database is slow/unavailable

Typical completion time: **< 50ms** even with database queries.

## Customization

You can customize completions by editing `~/.zsh/completions/_conductor`:

```zsh
# Add your own module config keys
_conductor_config_keys() {
  local config_keys=(
    'hostname:Container hostname'
    'my_custom_key:My custom configuration'  # Add here
  )
  _describe 'config key' config_keys
}
```

## Troubleshooting

**No completions showing?**
1. Run: `exec zsh` to reload shell
2. Check: `echo $fpath | grep completions`
3. Rebuild: `rm -f ~/.zcompdump && exec zsh`

**Wrong completions?**
1. Update script: `cp completions/_conductor ~/.zsh/completions/`
2. Clear cache: `rm -f ~/.zcompdump`
3. Reload: `exec zsh`

**Slow completions?**
1. Check database location: `ls -lh "$CONDUCTOR_DB_PATH"`
2. Verify sqlite3: `time sqlite3 "$CONDUCTOR_DB_PATH" "SELECT id FROM modules;"`
3. If slow, disable dynamic completions (see customization)

## See Also

- [Zsh Completion System](http://zsh.sourceforge.net/Doc/Release/Completion-System.html)
- [Writing Zsh Completions](https://github.com/zsh-users/zsh-completions/blob/master/zsh-completions-howto.org)
