# DNS External (Authoritative) - Ansible Configuration

## Prerequisites

This playbook requires Ansible collections that were automatically installed by Conductor:

- `community.general` (>=8.0.0) - Required for system timezone configuration

### Manual Installation (if needed)

If running this playbook outside of Conductor, install dependencies manually:

```bash
ansible-galaxy collection install -r requirements.yml
```

### Verify Installation

```bash
ansible-galaxy collection list
```

You should see:
- community.general (version 8.0.0 or compatible)

## Running the Playbook

```bash
# Check syntax
ansible-playbook --syntax-check -i inventory playbook.yml

# Run playbook
ansible-playbook -i inventory playbook.yml
```

## Troubleshooting

**Error: "couldn't resolve module/action"**

This means required collections are missing. Reinstall with:

```bash
ansible-galaxy collection install -r requirements.yml
```

**Checksum verification failed**

Collections may be corrupted. Remove and reinstall:

```bash
# Remove corrupted collections
ansible-galaxy collection remove community.general

# Reimport module (will reinstall collections)
conductor module remove dns-external
conductor module import modules/dns-external
```
