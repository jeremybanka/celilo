---
# Forgejo install + systemd unit. Phase 1.1 of v2/CI_PIPELINE.md.
#
# Forgejo ships a single static binary per arch; no runtime
# (Go embeds everything). We download it, drop a system user,
# write app.ini, enable systemd, and Forgejo is up on port 3000.

# ISS-0095: Forgejo's OIDC auto-discover + back-channel reach auth.<domain>
# server-side from the app zone. The shared internal resolver answers natIp
# (for LAN devices), which the app zone can't route to. Pin auth.<domain> to
# caddy's DMZ ingress IP locally so the reverse proxy (which terminates TLS
# for that name) is reachable. Skipped cleanly if idp data wasn't provided.
- name: Derive auth hostname from the idp issuer URL (ISS-0095)
  ansible.builtin.set_fact:
    idp_auth_host: "{{ idp_auth_url | urlsplit('hostname') }}"
  when: idp_auth_url | default('') | length > 0

- name: Pin auth hostname to caddy's DMZ ingress in /etc/hosts (ISS-0095)
  ansible.builtin.lineinfile:
    path: /etc/hosts
    regexp: '\s{{ idp_auth_host }}$'
    line: "{{ idp_dmz_ip }} {{ idp_auth_host }}"
    state: present
    # /etc/hosts is a bind mount in containers (cele2e sim + some real
    # runtimes), so the atomic tmp-then-rename fails with EBUSY. unsafe_writes
    # falls back to an in-place write; on a regular file the atomic path is
    # still used. Same idiom as the dns-client-config aspect's resolv.conf task.
    unsafe_writes: true
  when:
    - idp_dmz_ip | default('') | length > 0
    - idp_auth_host | default('') | length > 0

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

# Download the binary if not already present at the requested version.
# `creates:` makes this idempotent — a re-deploy with the same version
# is a no-op. Forgejo publishes SHA256SUM files alongside each release;
# we verify the checksum before installing.
#
# Local filename matches the upstream release-asset name
# (forgejo-X.Y.Z-linux-<arch>) because the .sha256 file's body
# references that exact filename — `sha256sum -c` does literal name
# matching, so renaming on download breaks verification.
- name: Download Forgejo binary
  ansible.builtin.get_url:
    url: "https://codeberg.org/forgejo/forgejo/releases/download/v{{ forgejo_version }}/forgejo-{{ forgejo_version }}-linux-{{ forgejo_arch }}"
    dest: "/opt/forgejo/forgejo-{{ forgejo_version }}-linux-{{ forgejo_arch }}"
    mode: "0750"
    owner: root
    group: forgejo
    timeout: 120
  notify: Restart forgejo

- name: Download Forgejo SHA256SUM
  ansible.builtin.get_url:
    url: "https://codeberg.org/forgejo/forgejo/releases/download/v{{ forgejo_version }}/forgejo-{{ forgejo_version }}-linux-{{ forgejo_arch }}.sha256"
    dest: "/opt/forgejo/forgejo-{{ forgejo_version }}-linux-{{ forgejo_arch }}.sha256"
    mode: "0644"
    timeout: 30

- name: Verify Forgejo binary checksum
  ansible.builtin.shell:
    cmd: "cd /opt/forgejo && sha256sum -c forgejo-{{ forgejo_version }}-linux-{{ forgejo_arch }}.sha256"
  changed_when: false  # verification is read-only

- name: Symlink active Forgejo binary
  ansible.builtin.file:
    src: "/opt/forgejo/forgejo-{{ forgejo_version }}-linux-{{ forgejo_arch }}"
    dest: /opt/forgejo/forgejo
    state: link
    owner: root
    group: forgejo
  register: forgejo_binary_link
  notify: Restart forgejo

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

# Phase 1.4 of v2/CI_PIPELINE.md. Per-key edits to app.ini for the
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

# Phase 1.5 of v2/CI_PIPELINE.md — flip Forgejo's built-in SSH server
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
  when: forgejo_binary_link is changed

- name: Run Forgejo DB migrations before starting the new binary (binary/version change only)
  ansible.builtin.command:
    cmd: /opt/forgejo/forgejo --config /etc/forgejo/app.ini migrate
  become: true
  become_user: forgejo
  environment:
    GITEA_WORK_DIR: /var/lib/forgejo
  changed_when: true
  when: forgejo_binary_link is changed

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

# Phase 1.3 of v2/CI_PIPELINE.md — bootstrap admin user.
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
