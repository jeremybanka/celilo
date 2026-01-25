# Testing with Molecule

This guide explains how to test Ansible roles locally using Molecule.

## What is Molecule?

Molecule is a testing framework for Ansible roles that:
- Creates isolated test environments (Docker containers, VMs, etc.)
- Applies your Ansible roles
- Runs verification tests
- Cleans up after testing

Think of it as "unit tests for infrastructure code."

## Prerequisites

1. **Docker installed and running**
   ```bash
   # Check if Docker is available
   docker --version
   docker ps
   ```

2. **Python environment with Molecule**
   ```bash
   # Already installed via setup target
   source .venv/bin/activate
   molecule --version
   ```

## Test Structure

Each Molecule scenario has:

```
tests/molecule/knot_authoritative/
├── molecule.yml      # Configuration (driver, platforms)
├── converge.yml      # Playbook that applies roles
└── verify.yml        # Tests to validate the result
```

### molecule.yml
Defines the test environment:
- **driver**: Docker (or Vagrant, Podman, etc.)
- **platforms**: Ubuntu 24.04 container
- **provisioner**: Ansible

### converge.yml
Applies your roles just like a real deployment:
```yaml
- name: Converge
  hosts: all
  roles:
    - knot_authoritative
    - knot_zones
```

### verify.yml
Validates the deployment:
- Check Knot config is valid
- Verify zones load correctly
- Test DNS queries work
- Assert expected records exist

## Running Tests

### Quick Test

```bash
# Run all tests
just molecule-test

# Or directly
cd ansible
molecule test -s knot_authoritative
```

This runs the full test cycle:
1. Creates Docker container
2. Applies roles
3. Runs verification tests
4. Destroys container

### Step-by-Step Testing

For debugging, run steps individually:

```bash
cd ansible

# Create test container
molecule create -s knot_authoritative

# Apply roles (without destroying)
molecule converge -s knot_authoritative

# Run verification tests
molecule verify -s knot_authoritative

# Login to test container for debugging
molecule login -s knot_authoritative

# Destroy when done
molecule destroy -s knot_authoritative
```

### Useful Molecule Commands

```bash
# List all scenarios
molecule list

# Run specific scenario
molecule test -s knot_authoritative

# Keep container after test (for debugging)
molecule test -s knot_authoritative --destroy=never

# Run only verify step
molecule verify -s knot_authoritative

# View logs
molecule --debug test -s knot_authoritative
```

## What Gets Tested

The `knot_authoritative` scenario tests:

1. **Installation** - Knot DNS package installs correctly
2. **Configuration** - Config file renders and validates
3. **Zone Files** - Zone files are created with correct permissions
4. **Service** - Knot DNS service starts and runs
5. **DNS Queries** - DNS server responds to queries
6. **Records** - Expected DNS records are present

## Writing New Tests

### Adding Tests to verify.yml

```yaml
- name: Check something new
  ansible.builtin.command: your-test-command
  register: result
  changed_when: false

- name: Assert result
  ansible.builtin.assert:
    that:
      - "'expected' in result.stdout"
    fail_msg: "Test failed: {{ result.stdout }}"
```

### Common Test Patterns

**Check service is running:**
```yaml
- name: Verify service status
  ansible.builtin.systemd:
    name: knot
    state: started
  check_mode: true
  register: service_status
  failed_when: service_status.changed
```

**Check file exists:**
```yaml
- name: Check config file
  ansible.builtin.stat:
    path: /etc/knot/knot.conf
  register: config_file

- name: Assert config exists
  ansible.builtin.assert:
    that:
      - config_file.stat.exists
      - config_file.stat.mode == '0644'
```

**Test DNS resolution:**
```yaml
- name: Query DNS
  ansible.builtin.command: dig @127.0.0.1 example.com A +short
  register: dns_result

- name: Verify response
  ansible.builtin.assert:
    that:
      - dns_result.stdout | length > 0
```

## Continuous Integration

Add to your CI pipeline:

```yaml
# .github/workflows/test.yml
name: Test
on: [push, pull_request]
jobs:
  molecule:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v3
      - uses: actions/setup-python@v4
        with:
          python-version: '3.11'
      - name: Install dependencies
        run: |
          python -m pip install --upgrade pip
          pip install molecule molecule-plugins[docker] ansible
      - name: Run Molecule
        run: |
          cd ansible
          molecule test
```

## Troubleshooting

### Docker Not Running

```bash
# Start Docker
sudo systemctl start docker

# Add user to docker group (logout/login required)
sudo usermod -aG docker $USER
```

### Container Won't Start

```bash
# Check Docker logs
molecule --debug create

# Try pulling image manually
docker pull ubuntu:24.04

# Check Docker daemon
docker info
```

### Tests Failing

```bash
# Run with debug output
molecule --debug test

# Keep container for investigation
molecule converge
molecule login

# Inside container:
systemctl status knot
journalctl -u knot -n 50
knotc conf-check
```

### Molecule Command Not Found

```bash
# Activate venv
source .venv/bin/activate

# Verify installation
pip list | grep molecule
```

### Permission Denied Errors

The container runs privileged to allow systemd:
```yaml
platforms:
  - name: test
    privileged: true  # Required for systemd
```

## Best Practices

1. **Test in isolation** - Each scenario should be independent
2. **Test real behavior** - Verify actual service functionality, not just file presence
3. **Keep tests fast** - Use lightweight containers, minimal data
4. **Test edge cases** - Invalid configs, missing files, etc.
5. **Clean up** - Always destroy test containers when done

## Example: Testing a New Role

```bash
# Create new role with Molecule scenario
cd ansible/roles
molecule init role new_role --driver-name docker

# This creates:
# new_role/
# ├── defaults/
# ├── handlers/
# ├── tasks/
# ├── molecule/
# │   └── default/
# │       ├── converge.yml
# │       ├── molecule.yml
# │       └── verify.yml
# └── ...

# Test the new role
cd new_role
molecule test
```

## Advanced: Testing Multiple Platforms

```yaml
# molecule.yml
platforms:
  - name: ubuntu-2404
    image: ubuntu:24.04
  - name: ubuntu-2204
    image: ubuntu:22.04
  - name: debian-12
    image: debian:12
```

## Advanced: Using Different Drivers

### Docker (default)
Fast, lightweight, good for most cases.

### Vagrant
Full VMs, slower but more realistic:
```yaml
driver:
  name: vagrant
platforms:
  - name: ubuntu
    box: ubuntu/jammy64
```

### Podman
Rootless container alternative:
```yaml
driver:
  name: podman
```

## Resources

- [Molecule Documentation](https://molecule.readthedocs.io/)
- [Molecule Plugins](https://github.com/ansible-community/molecule-plugins)
- [Testing Ansible Roles](https://www.ansible.com/blog/testing-ansible-roles-with-molecule)
- [Docker Driver](https://molecule.readthedocs.io/en/latest/configuration.html#docker)

## Next Steps

1. Run the existing tests: `just molecule-test`
2. Explore test results and container behavior
3. Add more verification tests as you enhance roles
4. Create test scenarios for the `common` role
5. Set up CI/CD to run tests automatically
