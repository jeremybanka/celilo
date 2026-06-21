---
# Forgejo Actions builder VM install. Step 6 of apps/celilo/designs/VM_INFRA_TYPE.md.
#
# The builder is the Docker-capable sibling of forgejo-runner. Key additions over
# the light runner role:
#   1. Docker CE (daemon + CLI) installed via the official apt repo.
#   2. The forgejo-builder system user is in the `docker` group so job steps
#      executed as that user can call Docker without root.
#   3. Paths / service name are builder-specific (/var/lib/forgejo-builder, etc.).
#
# As with forgejo-runner: Ansible installs + configures but does NOT register or
# start the daemon. Registration requires a token from the source_forge capability,
# available only in the on_install hook (scripts/setup.ts), which SSHes in, runs
# `forgejo-runner register`, then `systemctl enable --now forgejo-builder`.

- name: Update apt cache
  ansible.builtin.apt:
    update_cache: true
    cache_valid_time: 3600

- name: Check existing registration state
  ansible.builtin.stat:
    path: /var/lib/forgejo-builder/.runner
  register: runner_state_stat

- name: Record whether the builder is already registered
  ansible.builtin.set_fact:
    builder_already_registered: "{{ runner_state_stat.stat.exists }}"

# ── Base packages ─────────────────────────────────────────────────────────────

- name: Install base packages
  ansible.builtin.apt:
    name:
      - ca-certificates
      - curl
      - git
      - gnupg
      - build-essential
    state: present

# ── Docker CE ─────────────────────────────────────────────────────────────────
# Official Docker apt repo (docs.docker.com/engine/install/debian/).
# Installed globally; the forgejo-builder user is added to the `docker` group.

- name: Ensure apt keyrings directory exists
  ansible.builtin.file:
    path: /etc/apt/keyrings
    state: directory
    mode: "0755"

- name: Add Docker apt signing key
  ansible.builtin.shell:
    cmd: >
      set -o pipefail &&
      curl -fsSL https://download.docker.com/linux/{{ ansible_distribution | lower }}/gpg |
      gpg --dearmor -o /etc/apt/keyrings/docker.gpg
    creates: /etc/apt/keyrings/docker.gpg
  args:
    executable: /bin/bash

- name: Determine dpkg architecture
  ansible.builtin.command: dpkg --print-architecture
  register: dpkg_arch
  changed_when: false

- name: Determine OS codename
  ansible.builtin.command: lsb_release -cs
  register: os_codename
  changed_when: false

- name: Add Docker apt repository
  ansible.builtin.apt_repository:
    repo: >-
      deb [arch={{ dpkg_arch.stdout }} signed-by=/etc/apt/keyrings/docker.gpg]
      https://download.docker.com/linux/{{ ansible_distribution | lower }} {{ os_codename.stdout }} stable
    filename: docker
    state: present

- name: Install Docker CE
  ansible.builtin.apt:
    name:
      - docker-ce
      - docker-ce-cli
      - containerd.io
      - docker-buildx-plugin
      - docker-compose-plugin
    state: present
    update_cache: true

- name: Enable and start Docker daemon
  ansible.builtin.systemd:
    name: docker
    enabled: true
    state: started

# ── mise (per-repo toolchain — same as the light runner) ──────────────────────

- name: Add mise apt signing key
  ansible.builtin.shell:
    cmd: set -o pipefail && curl -fsSL https://mise.jdx.dev/gpg-key.pub | gpg --dearmor -o /etc/apt/keyrings/mise.gpg
    creates: /etc/apt/keyrings/mise.gpg
  args:
    executable: /bin/bash

- name: Add mise apt repository
  ansible.builtin.apt_repository:
    repo: "deb [signed-by=/etc/apt/keyrings/mise.gpg] https://mise.jdx.dev/deb stable main"
    filename: mise
    state: present

- name: Install mise
  ansible.builtin.apt:
    name: mise
    state: present
    update_cache: true

# ── System user + directories ──────────────────────────────────────────────────
# The forgejo-builder user is in the `docker` group so job steps running as this
# user can invoke the Docker daemon.

- name: Create forgejo-builder system user
  ansible.builtin.user:
    name: forgejo-builder
    system: true
    shell: /usr/sbin/nologin
    home: /var/lib/forgejo-builder
    create_home: false
    groups:
      - docker
    append: true
    state: present

- name: Create forgejo-builder directories
  ansible.builtin.file:
    path: "{{ item.path }}"
    state: directory
    owner: "{{ item.owner }}"
    group: "{{ item.group }}"
    mode: "{{ item.mode }}"
  loop:
    - { path: /opt/forgejo-builder,           owner: root,             group: forgejo-builder, mode: "0750" }
    - { path: /etc/forgejo-builder,           owner: root,             group: forgejo-builder, mode: "0750" }
    - { path: /var/lib/forgejo-builder,       owner: forgejo-builder,  group: forgejo-builder, mode: "0750" }
    - { path: /var/lib/forgejo-builder/work,  owner: forgejo-builder,  group: forgejo-builder, mode: "0750" }
    - { path: /var/lib/forgejo-builder/cache, owner: forgejo-builder,  group: forgejo-builder, mode: "0750" }

# ── forgejo-runner binary (shared with the light runner) ──────────────────────

- name: Determine forgejo-runner binary arch
  ansible.builtin.set_fact:
    runner_arch: >-
      {{ {'x86_64': 'amd64', 'aarch64': 'arm64'}[ansible_architecture] | default('amd64') }}

- name: Download forgejo-runner binary
  ansible.builtin.get_url:
    url: "https://code.forgejo.org/forgejo/runner/releases/download/v{{ runner_version }}/forgejo-runner-{{ runner_version }}-linux-{{ runner_arch }}"
    dest: "/opt/forgejo-builder/forgejo-runner-{{ runner_version }}-linux-{{ runner_arch }}"
    mode: "0755"
    owner: root
    group: forgejo-builder
    timeout: 120
  notify: Restart forgejo-builder

- name: Download forgejo-runner SHA256SUM
  ansible.builtin.get_url:
    url: "https://code.forgejo.org/forgejo/runner/releases/download/v{{ runner_version }}/forgejo-runner-{{ runner_version }}-linux-{{ runner_arch }}.sha256"
    dest: "/opt/forgejo-builder/forgejo-runner-{{ runner_version }}-linux-{{ runner_arch }}.sha256"
    mode: "0644"
    timeout: 30

- name: Verify forgejo-runner binary checksum
  ansible.builtin.shell:
    cmd: "cd /opt/forgejo-builder && sha256sum -c forgejo-runner-{{ runner_version }}-linux-{{ runner_arch }}.sha256"
  changed_when: false

- name: Symlink active forgejo-runner binary
  ansible.builtin.file:
    src: "/opt/forgejo-builder/forgejo-runner-{{ runner_version }}-linux-{{ runner_arch }}"
    dest: /usr/local/bin/forgejo-runner
    state: link
    owner: root
    group: root
  notify: Restart forgejo-builder

# ── Config + systemd unit ──────────────────────────────────────────────────────

- name: Deploy forgejo-builder config (first deploy only)
  ansible.builtin.template:
    src: config.yaml.j2
    dest: /etc/forgejo-builder/config.yaml
    owner: root
    group: forgejo-builder
    mode: "0640"
    force: false
  notify: Restart forgejo-builder

- name: Deploy forgejo-builder systemd unit
  ansible.builtin.template:
    src: forgejo-builder.service.j2
    dest: /etc/systemd/system/forgejo-builder.service
    owner: root
    group: root
    mode: "0644"
  notify: Restart forgejo-builder

- name: Reload systemd
  ansible.builtin.systemd:
    daemon_reload: true
