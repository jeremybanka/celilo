---
# Forgejo install + systemd unit. Phase 1.1 of openspec/specs/forgejo-runner/spec.md.
#
# Forgejo ships a single static binary per arch; no runtime
# (Go embeds everything). We install the copy bundled in this module
# package, drop a system user, write app.ini, enable systemd, and
# Forgejo is up on port 3000.

- name: Update apt cache
  ansible.builtin.apt:
    update_cache: true
    cache_valid_time: 3600

- name: Install base packages
  ansible.builtin.apt:
    name:
      - ca-certificates
      - curl
      - git
      - sqlite3
      - xz-utils  # expands the bundled forgejo binary (shipped .xz to keep the package small)
    state: present

# Dedicated system user. Forgejo runs as this user; git data lives
# under its home (/var/lib/forgejo). The binary itself is owned by
# root and group-readable by `forgejo` so a compromise of the runtime
# user can't tamper with the executable.
- name: Create forgejo system user
  ansible.builtin.user:
    name: forgejo
    system: true
    shell: /bin/bash  # Forgejo SSH dispatches need a real shell (1.5 enables this)
    home: /var/lib/forgejo
    create_home: false
    state: present

# Directory layout — matches Forgejo's upstream binary-install docs.
#   /opt/forgejo/forgejo     - the binary (root:forgejo 0750)
#   /etc/forgejo/app.ini     - config + secrets (root:forgejo 0640)
#   /var/lib/forgejo/        - data dir (forgejo:forgejo 0750)
#     ├── data/              - SQLite, attachments, LFS
#     ├── log/
#     ├── custom/
#     └── repositories/      - git repos
- name: Create forgejo directories
  ansible.builtin.file:
    path: "{{ item.path }}"
    state: directory
    owner: "{{ item.owner }}"
    group: "{{ item.group }}"
    mode: "{{ item.mode }}"
  loop:
    - { path: /opt/forgejo,                 owner: root,    group: forgejo, mode: "0750" }
    - { path: /etc/forgejo,                 owner: root,    group: forgejo, mode: "0750" }
    - { path: /var/lib/forgejo,             owner: forgejo, group: forgejo, mode: "0750" }
    - { path: /var/lib/forgejo/data,        owner: forgejo, group: forgejo, mode: "0750" }
    - { path: /var/lib/forgejo/log,         owner: forgejo, group: forgejo, mode: "0750" }
    - { path: /var/lib/forgejo/custom,      owner: forgejo, group: forgejo, mode: "0750" }
    - { path: /var/lib/forgejo/repositories, owner: forgejo, group: forgejo, mode: "0750" }

# Arch mapping: ansible_architecture is "x86_64" / "aarch64";
# Forgejo's release naming is "amd64" / "arm64".
- name: Determine Forgejo binary arch
  ansible.builtin.set_fact:
    forgejo_arch: >-
      {{ {'x86_64': 'amd64', 'aarch64': 'arm64'}[ansible_architecture] | default('amd64') }}

# The binary ships INSIDE the module package — it is fetched once at publish
# time by manifest.yml's `build:` step, not here. A redeploy therefore needs no
# network access to codeberg.org (celilo#733: a codeberg asset-delivery outage
# blocked `module unpause forgejo` on the box hosting this very repository).
# The fetch moved to publish time because a publish happens with a human
# watching and is trivially retryable; a deploy happens during an incident.
#
# `copy` is checksum-idempotent: a re-deploy of the same module version is a
# no-op, so `forgejo_binary_installed.changed` means "a genuinely different
# binary arrived" — which is what the stop/migrate/start gate below keys on.
# The dest filename MUST stay the same as the bundled filename. The .sha256
# body names the file it covers and `sha256sum -c` matches that name literally,
# so renaming the archive on the way in breaks verification — the check fails
# with "No such file or directory", not with a hash mismatch. The pre-bundling
# code carried this same warning about renaming on download; it applies just as
# much to renaming on copy.
- name: Install bundled Forgejo binary
  ansible.builtin.copy:
    src: "forgejo-linux-{{ forgejo_arch }}.xz"
    dest: "/opt/forgejo/forgejo-linux-{{ forgejo_arch }}.xz"
    mode: "0640"
    owner: root
    group: forgejo
  register: forgejo_binary_installed

- name: Install bundled Forgejo checksum
  ansible.builtin.copy:
    src: "forgejo-linux-{{ forgejo_arch }}.xz.sha256"
    dest: "/opt/forgejo/forgejo-linux-{{ forgejo_arch }}.xz.sha256"
    mode: "0644"
    owner: root
    group: forgejo

# Still verified on the target, not just at publish time — being local is not
# being intact. The hash is upstream Forgejo's, shipped verbatim; only the
# filename it labels was rewritten at build time, from the upstream asset name
# to the bundled name this task installs under.
#
# Be precise about what this does and does not prove, because celilo#735 (the
# interim fix this supersedes) argued the point and was right on its own terms:
# checking an on-disk artifact against a checksum on the SAME disk is no defence
# against anyone who can write there — they can replace both. What it catches is
# corruption: a bad copy from the package to the target, or bit rot. The
# ANTI-TAMPER guarantee comes from somewhere stronger — the .netapp's own signed
# checksums.json covers these files and is verified at import, so the bundle
# cannot be altered between publish and install without failing that signature.
# Which is why the check is worth keeping here but is not what is holding the
# line: it is the cheap corruption catch behind a real signature.
- name: Verify bundled Forgejo binary checksum
  ansible.builtin.shell:
    cmd: "cd /opt/forgejo && sha256sum -c forgejo-linux-{{ forgejo_arch }}.xz.sha256"
  changed_when: false  # verification is read-only

# Decompress only when the archive actually changed, so routine same-version
# re-deploys neither spend time on a 113MB expansion nor bounce the service.
#
# Expand to a temp path and rename: writing directly over /opt/forgejo/forgejo
# while forgejo is running fails with ETXTBSY ("Text file busy"). A rename
# swaps the directory entry and leaves the running process on its old inode,
# which is what lets the stop/migrate/start sequence below stay orderly.
- name: Decompress Forgejo binary
  ansible.builtin.shell:
    cmd: "cd /opt/forgejo && xz -dc forgejo-linux-{{ forgejo_arch }}.xz > forgejo.new && mv forgejo.new forgejo"
  when: forgejo_binary_installed is changed
  notify: Restart forgejo

- name: Set Forgejo binary ownership
  ansible.builtin.file:
    path: /opt/forgejo/forgejo
    mode: "0750"
    owner: root
    group: forgejo

# Config file. Secrets land here, so mode 0640 (root + forgejo only).
#
# IMPORTANT: `creates:` makes this task one-shot — the template is
# written on FIRST deploy only. Subsequent deploys leave app.ini
# alone so runtime mutations by the forgejo CLI (specifically the
# [oauth2_provider_authentik] section the Phase 1.4 setup hook
# writes via `forgejo admin auth add-oauth`) survive re-deploys.
#
# Per-key updates from manifest variables go through `ini_file`
# tasks instead (see the Phase 1.4 block below). The tradeoff per
# design Decision 8: an operator who edits a manifest variable
# whose only consumer is the template (e.g., ROOT_URL) must
# either edit /etc/forgejo/app.ini directly or `rm` it before
# the next deploy. Trading off mutability for OAuth persistence
# is the right call — losing the auth source on every re-deploy
# would lock the operator out of SSO.
# mode 0660 (not 0640) because Forgejo persists auto-generated
# internal secrets like [oauth2] JWT_SECRET back into app.ini on
# first run. The daemon runs as group `forgejo` (file group), so
# group-write is required. Binary owner stays root for security.
- name: Deploy initial app.ini (first deploy only)
  ansible.builtin.template:
    src: app.ini.j2
    dest: /etc/forgejo/app.ini
    owner: root
    group: forgejo
    mode: "0660"
    force: false   # equivalent to `creates:` for template — write only if missing
  notify: Restart forgejo

# Phase 1.4 of openspec/specs/forgejo-runner/spec.md. Per-key edits to app.ini for the
# OIDC settings. ini_file is idempotent + leaves other sections
# (including the runtime-managed [oauth2_provider_*] block written
# by `forgejo admin auth add-oauth`) untouched.
- name: Enable OIDC auto-registration on first SSO login
  community.general.ini_file:
    path: /etc/forgejo/app.ini
    section: oauth2_client
    option: ENABLE_AUTO_REGISTRATION
    value: "true"
    owner: root
    group: forgejo
    mode: "0660"
  notify: Restart forgejo

- name: Disable legacy OpenID sign-in (use OIDC, not OpenID 2.0)
  community.general.ini_file:
    path: /etc/forgejo/app.ini
    section: openid
    option: ENABLE_OPENID_SIGNIN
    value: "false"
    owner: root
    group: forgejo
    mode: "0660"
  notify: Restart forgejo

- name: Disable legacy OpenID sign-up
  community.general.ini_file:
    path: /etc/forgejo/app.ini
    section: openid
    option: ENABLE_OPENID_SIGNUP
    value: "false"
    owner: root
    group: forgejo
    mode: "0660"
  notify: Restart forgejo

# Phase 1.5 of openspec/specs/forgejo-runner/spec.md — flip Forgejo's built-in SSH server
# on. firewall.exposeService (called by the setup hook) DNATs the
# public port to the LXC's port; Forgejo's SSH server listens on
# that same port inside the LXC.
#
# Why this is in ini_file rather than the template: see the comment
# on the app.ini template task above. The template is write-once
# (force=false) so runtime mutations survive re-deploys; per-key
# flips like these go through ini_file.
- name: Enable Forgejo's built-in SSH server
  community.general.ini_file:
    path: /etc/forgejo/app.ini
    section: server
    option: DISABLE_SSH
    value: "false"
    owner: root
    group: forgejo
    mode: "0660"
  notify: Restart forgejo

- name: Start the built-in SSH server alongside the web server
  community.general.ini_file:
    path: /etc/forgejo/app.ini
    section: server
    option: START_SSH_SERVER
    value: "true"
    owner: root
    group: forgejo
    mode: "0660"
  notify: Restart forgejo

- name: Set SSH_LISTEN_PORT to match the externally-exposed port
  community.general.ini_file:
    path: /etc/forgejo/app.ini
    section: server
    option: SSH_LISTEN_PORT
    value: "{{ ssh_external_port }}"
    owner: root
    group: forgejo
    mode: "0660"
  notify: Restart forgejo

# Forgejo's built-in SSH server validates the SSH "fake username"
# component (the `git@` part of `git@host:repo.git`) against
# BUILTIN_SSH_SERVER_USER, which defaults to RUN_USER. Our RUN_USER
# is `forgejo` (the unprivileged Unix account that owns the install),
# but clone URLs across the entire ecosystem use `git@` — that's
# what GitHub/GitLab/Gitea/Forgejo all advertise, what users have
# muscle memory for, and what setup.ts prints in the success
# message. Pin BUILTIN_SSH_SERVER_USER=git so the SSH protocol gate
# accepts `git@` while the process keeps running as the `forgejo`
# Unix user. Without this, the SSH server logs "Invalid SSH username
# git - must use forgejo for all git operations via ssh" and
# rejects every clone/push.
- name: Use 'git' as the SSH protocol username (decouple from RUN_USER)
  community.general.ini_file:
    path: /etc/forgejo/app.ini
    section: server
    option: BUILTIN_SSH_SERVER_USER
    value: "git"
    owner: root
    group: forgejo
    mode: "0660"
  notify: Restart forgejo

- name: Deploy systemd unit
  ansible.builtin.template:
    src: forgejo.service.j2
    dest: /etc/systemd/system/forgejo.service
    owner: root
    group: root
    mode: "0644"
  notify: Restart forgejo

# Forgejo's `web` command does NOT auto-apply pending DB migrations: a binary
# whose schema is ahead of the on-disk DB refuses to serve, and the post-start
# `forgejo admin` CLI tasks below run the NEW binary against the OLD schema and
# fail ("no such column: ..."). On a version change we must therefore stop the
# old process, run `forgejo migrate` explicitly, then start the new binary on
# the migrated schema. Gated on the binary symlink actually changing so routine
# same-version re-deploys stay a no-op (zero downtime). The migrate is run as
# the forgejo user so the DB + WAL files keep forgejo:forgejo ownership.
# @psbanka 2026-06 — ISS-0167 (verified: 15.0.0 `web` never serves a 9.0.0-schema DB).
- name: Stop Forgejo before migrating (binary/version change only)
  ansible.builtin.systemd:
    name: forgejo
    state: stopped
  when: forgejo_binary_installed is changed

- name: Run Forgejo DB migrations before starting the new binary (binary/version change only)
  ansible.builtin.command:
    cmd: /opt/forgejo/forgejo --config /etc/forgejo/app.ini migrate
  become: true
  become_user: forgejo
  environment:
    GITEA_WORK_DIR: /var/lib/forgejo
  changed_when: true
  when: forgejo_binary_installed is changed

- name: Enable and start forgejo
  ansible.builtin.systemd:
    name: forgejo
    enabled: true
    state: started
    daemon_reload: true

# Smoke test — the deploy verification step from the spec.
# /api/v1/version is the lightest Forgejo endpoint that proves the
# server's up + the DB is reachable.
- name: Wait for Forgejo API to come up
  ansible.builtin.uri:
    url: "http://127.0.0.1:3000/api/v1/version"
    status_code: 200
  register: forgejo_smoke
  retries: 30
  delay: 2
  until: forgejo_smoke is succeeded

# Phase 1.3 of openspec/specs/forgejo-runner/spec.md — bootstrap admin user.
#
# Forgejo's first-run web wizard wants to create the admin
# interactively (and would let any visitor do so, since the box
# is publicly reachable after Phase 1.2). We side-step the wizard
# with INSTALL_LOCK=true in app.ini + a CLI invocation here that
# creates the admin from manifest-supplied credentials.
#
# Idempotency: `forgejo admin user list` enumerates the user table;
# we grep for our username and skip the create when it's already there.
# Re-deploys are a no-op past this point. To rotate the password,
# the operator runs `celilo module secret rotate forgejo
# bootstrap_admin_password` and `forgejo admin user change-password`
# (a future hook can automate the rotation; out of scope for 1.3).
#
# `--must-change-password=false` keeps this account usable as a
# break-glass after Phase 1.4 wires Authentik OIDC — without that
# flag, the next login through Authentik would still pass-through
# but a direct login via username/password (rare, only when
# Authentik is down) would force a forced reset, which we don't
# want for a break-glass account.
- name: List existing Forgejo admin users
  ansible.builtin.command:
    cmd: /opt/forgejo/forgejo --config /etc/forgejo/app.ini admin user list
  become: true
  become_user: forgejo
  environment:
    GITEA_WORK_DIR: /var/lib/forgejo
  register: forgejo_user_list
  changed_when: false

- name: Create bootstrap admin user
  ansible.builtin.command:
    cmd: >-
      /opt/forgejo/forgejo --config /etc/forgejo/app.ini admin user create
      --admin
      --username {{ forgejo_admin_username }}
      --email {{ forgejo_admin_email }}
      --password {{ forgejo_bootstrap_admin_password | quote }}
      --must-change-password=false
  become: true
  become_user: forgejo
  environment:
    GITEA_WORK_DIR: /var/lib/forgejo
  # Grep the user-list output for our username. The list format has
  # one row per user with the username as the first non-ID column;
  # a simple substring search is sufficient (usernames are
  # kebab-case so no ambiguity with column headers).
  when: forgejo_admin_username not in forgejo_user_list.stdout
  no_log: true   # password lives in the command — keep it out of logs
