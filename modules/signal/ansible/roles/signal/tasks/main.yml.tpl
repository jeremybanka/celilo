---
# signal-cli runs as an unprivileged user with its JSON-RPC socket bound to the
# host's own address. It is reached from celilo-mgr over the management network
# and is never exposed publicly — a transport that needed public ingress could
# not tell you the ingress was broken.

- name: Install Java runtime (signal-cli is a JVM application)
  ansible.builtin.apt:
    name: openjdk-21-jre-headless
    state: present
    update_cache: true

- name: Create signal-cli service user
  ansible.builtin.user:
    name: signal-cli
    system: true
    home: "{{ signal_data_dir }}"
    create_home: true
    shell: /usr/sbin/nologin

- name: Check installed signal-cli version
  ansible.builtin.command: /opt/signal-cli/bin/signal-cli --version
  register: signal_cli_installed
  changed_when: false
  failed_when: false

- name: Download signal-cli
  ansible.builtin.unarchive:
    src: "https://github.com/AsamK/signal-cli/releases/download/v{{ signal_cli_version }}/signal-cli-{{ signal_cli_version }}-Linux-native.tar.gz"
    dest: /opt
    remote_src: true
    owner: root
    group: root
  when: signal_cli_version not in (signal_cli_installed.stdout | default(''))
  notify: restart signal-cli

- name: Link the versioned directory to a stable path
  ansible.builtin.file:
    src: "/opt/signal-cli-{{ signal_cli_version }}"
    dest: /opt/signal-cli
    state: link
  notify: restart signal-cli

- name: Ensure the data directory exists
  # This directory IS the device identity — see scripts/backup.ts.
  ansible.builtin.file:
    path: "{{ signal_data_dir }}"
    state: directory
    owner: signal-cli
    group: signal-cli
    mode: '0700'

- name: Install the signal-cli daemon unit
  ansible.builtin.template:
    src: signal-cli.service.j2
    dest: /etc/systemd/system/signal-cli.service
    mode: '0644'
  notify: restart signal-cli

- name: Enable and start signal-cli
  ansible.builtin.systemd:
    name: signal-cli
    enabled: true
    state: started
    daemon_reload: true
