---
- name: Update apt cache
  ansible.builtin.apt:
    update_cache: true
    cache_valid_time: 3600

- name: Install base packages
  ansible.builtin.apt:
    name:
      - ca-certificates  # required for the cache to fetch from upstream over HTTPS
    state: present

# Dedicated system user. The cache serves on an unprivileged port (3000)
# and all persistent state lives under /var/lib/npm-cache — no reason
# the binary needs root. A hypothetical RCE is confined to this user's
# write scope.
- name: Create npm-cache-node system user
  ansible.builtin.user:
    name: npm-cache-node
    system: true
    shell: /usr/sbin/nologin
    home: /var/lib/npm-cache
    create_home: false
    state: present

- name: Create cache data directory
  ansible.builtin.file:
    path: /var/lib/npm-cache
    state: directory
    owner: npm-cache-node
    group: npm-cache-node
    mode: "0750"

- name: Create install directory
  ansible.builtin.file:
    path: /opt/npm-cache-node
    state: directory
    owner: root
    group: npm-cache-node
    mode: "0750"

# Single-file bun binary — the module build step produces one per arch
# (linux-x86_64 + linux-aarch64); copy the matching variant based on
# the target machine's architecture. No bun runtime or node_modules needed.
# Binary is root-owned and npm-cache-node-executable (0750) — the
# service user can run it but not modify it.
- name: Install npm-cache server binary
  ansible.builtin.copy:
    src: "npm-cache-server-linux-{{ ansible_architecture }}"
    dest: /opt/npm-cache-node/npm-cache-server
    owner: root
    group: npm-cache-node
    mode: "0750"
  notify: Restart npm-cache-node

# Env file holds runtime config. No secrets in Phase 1 — those land
# in Phase 3 when write-through publish gets the upstream npmjs token.
- name: Deploy environment file
  ansible.builtin.template:
    src: npm-cache-node.env.j2
    dest: /etc/npm-cache-node.env
    owner: root
    group: npm-cache-node
    mode: "0640"
  notify: Restart npm-cache-node

- name: Deploy systemd service
  ansible.builtin.template:
    src: npm-cache-node.service.j2
    dest: /etc/systemd/system/npm-cache-node.service
    owner: root
    group: root
    mode: "0644"
  notify: Restart npm-cache-node

- name: Enable and start npm-cache-node
  ansible.builtin.systemd:
    name: npm-cache-node
    enabled: true
    state: started
    daemon_reload: true
