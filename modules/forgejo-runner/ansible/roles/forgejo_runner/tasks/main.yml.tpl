---
# Forgejo Actions runner install. Phase B of v2/FORGEJO_RUNNER.md.
#
# The runner ships a single static binary per arch. This role installs the
# binary, a dedicated system user, the config file, and the systemd unit —
# but does NOT register or start the daemon. Registration needs a token from
# the source_forge capability, which is only available in the on_install HOOK
# (the infra path runs Ansible before the hook). So the hook SSHes in, runs
# `forgejo-runner register`, then `systemctl enable --now` — see scripts/setup.ts.

- name: Update apt cache
  ansible.builtin.apt:
    update_cache: true
    cache_valid_time: 3600

# Whether this is a re-deploy of an already-registered runner. Drives the
# restart handler: on first deploy the unit isn't registered yet (the hook
# does that), so the handler must NOT restart it — it would crash-loop on a
# missing .runner.
- name: Check existing registration state
  ansible.builtin.stat:
    path: /var/lib/forgejo-runner/.runner
  register: runner_state_stat

- name: Record whether the runner is already registered
  ansible.builtin.set_fact:
    runner_already_registered: "{{ runner_state_stat.stat.exists }}"

# Light-profile toolchain. A host-mode runner executes job steps directly as the
# runner user, so the tools jobs need must be on the host. We install a minimal
# base + mise; each repo then declares its OWN toolchain (bun, node, ...) in its
# .mise.toml, which the workflow materializes with `mise install`. No celilo
# coupling, no pinned-bun straight-jacket — see
# apps/celilo/designs/FORGEJO_CI_PUBLISH.md (D1).
- name: Install base packages
  ansible.builtin.apt:
    name:
      - ca-certificates
      - curl
      - git
      - gnupg            # dearmor the mise apt signing key
      - build-essential  # native deps some toolchains + the .deb build job need
    state: present

# mise provides the per-repo toolchain: apt -> mise -> repo-pinned tools, the
# same path celilo's own boxes use. Installed GLOBALLY (/usr/bin/mise) so
# host-mode jobs running as the forgejo-runner user can call it; tools then
# materialize under each runner user's home via `mise install`.
- name: Ensure apt keyrings directory exists
  ansible.builtin.file:
    path: /etc/apt/keyrings
    state: directory
    mode: "0755"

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

# Dedicated unprivileged user. Host-mode jobs run as this user; its home is
# the work + state dir. The binary is root-owned and group-readable so a
# compromise of the runtime user can't tamper with the executable.
- name: Create forgejo-runner system user
  ansible.builtin.user:
    name: forgejo-runner
    system: true
    shell: /usr/sbin/nologin
    home: /var/lib/forgejo-runner
    create_home: false
    state: present

- name: Create forgejo-runner directories
  ansible.builtin.file:
    path: "{{ item.path }}"
    state: directory
    owner: "{{ item.owner }}"
    group: "{{ item.group }}"
    mode: "{{ item.mode }}"
  loop:
    - { path: /opt/forgejo-runner,           owner: root,           group: forgejo-runner, mode: "0750" }
    - { path: /etc/forgejo-runner,           owner: root,           group: forgejo-runner, mode: "0750" }
    - { path: /var/lib/forgejo-runner,       owner: forgejo-runner, group: forgejo-runner, mode: "0750" }
    - { path: /var/lib/forgejo-runner/work,  owner: forgejo-runner, group: forgejo-runner, mode: "0750" }
    - { path: /var/lib/forgejo-runner/cache, owner: forgejo-runner, group: forgejo-runner, mode: "0750" }

# Baseline Node.js for act_runner's JS-action runtime. act_runner executes JS
# actions (e.g. `uses: actions/checkout@v4`) by running `node` ITSELF, before any
# of a repo's workflow steps — so the runtime node can't come from the repo's
# `mise install`; it must already be on the runner ("Cannot find: node in PATH"
# otherwise). Provide node via mise (node@lts is 20+, which checkout@v4 requires)
# for the runner user; the systemd unit prepends mise's shim dir to PATH. This is
# the runner's action-runtime node, NOT a repo toolchain pin — repos still select
# their own node in .mise.toml and `mise install`, which wins over this baseline.
- name: Provide a baseline Node.js for act_runner JS actions (via mise)
  ansible.builtin.command:
    cmd: mise use -g node@lts
    creates: /var/lib/forgejo-runner/.local/share/mise/shims/node
  become: true
  become_user: forgejo-runner
  environment:
    HOME: /var/lib/forgejo-runner

# Arch mapping: ansible_architecture is "x86_64" / "aarch64";
# the runner's release naming is "amd64" / "arm64".
- name: Determine forgejo-runner binary arch
  ansible.builtin.set_fact:
    runner_arch: >-
      {{ {'x86_64': 'amd64', 'aarch64': 'arm64'}[ansible_architecture] | default('amd64') }}

# Download the pinned binary. The local filename matches the upstream asset
# name because the .sha256 body references that exact name (sha256sum -c does
# literal name matching).
- name: Download forgejo-runner binary
  ansible.builtin.get_url:
    url: "https://code.forgejo.org/forgejo/runner/releases/download/v{{ runner_version }}/forgejo-runner-{{ runner_version }}-linux-{{ runner_arch }}"
    dest: "/opt/forgejo-runner/forgejo-runner-{{ runner_version }}-linux-{{ runner_arch }}"
    mode: "0755"
    owner: root
    group: forgejo-runner
    timeout: 120
  notify: Restart forgejo-runner

- name: Download forgejo-runner SHA256SUM
  ansible.builtin.get_url:
    url: "https://code.forgejo.org/forgejo/runner/releases/download/v{{ runner_version }}/forgejo-runner-{{ runner_version }}-linux-{{ runner_arch }}.sha256"
    dest: "/opt/forgejo-runner/forgejo-runner-{{ runner_version }}-linux-{{ runner_arch }}.sha256"
    mode: "0644"
    timeout: 30

- name: Verify forgejo-runner binary checksum
  ansible.builtin.shell:
    cmd: "cd /opt/forgejo-runner && sha256sum -c forgejo-runner-{{ runner_version }}-linux-{{ runner_arch }}.sha256"
  changed_when: false  # verification is read-only

- name: Symlink active forgejo-runner binary
  ansible.builtin.file:
    src: "/opt/forgejo-runner/forgejo-runner-{{ runner_version }}-linux-{{ runner_arch }}"
    dest: /usr/local/bin/forgejo-runner
    state: link
    owner: root
    group: root
  notify: Restart forgejo-runner

# Config is written once. The .runner registration state lives alongside it;
# overwriting config on every deploy would not clobber .runner, but force:false
# keeps operator edits stable and matches the forgejo server's app.ini pattern.
- name: Deploy forgejo-runner config (first deploy only)
  ansible.builtin.template:
    src: config.yaml.j2
    dest: /etc/forgejo-runner/config.yaml
    owner: root
    group: forgejo-runner
    mode: "0640"
    force: false
  notify: Restart forgejo-runner

- name: Deploy forgejo-runner systemd unit
  ansible.builtin.template:
    src: forgejo-runner.service.j2
    dest: /etc/systemd/system/forgejo-runner.service
    owner: root
    group: root
    mode: "0644"
  notify: Restart forgejo-runner

# daemon-reload only. The unit is intentionally NOT started here — the
# on_install hook registers the runner (which writes .runner) and only then
# runs `systemctl enable --now forgejo-runner`. Starting before registration
# would just crash-loop on a missing .runner.
- name: Reload systemd
  ansible.builtin.systemd:
    daemon_reload: true
