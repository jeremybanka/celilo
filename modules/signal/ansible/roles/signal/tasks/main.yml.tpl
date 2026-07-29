---
# signal-cli runs as an unprivileged user with its JSON-RPC socket bound to the
# host's own address. It is reached from celilo-mgr over the management network
# and is never exposed publicly — a transport that needed public ingress could
# not tell you the ingress was broken.

- name: Install Java runtime (signal-cli is a JVM application)
  # signal-cli {{ signal_cli_version }} ships class-file version 69, which needs
  # a Java 25 runtime. An older JRE dies at startup with
  # UnsupportedClassVersionError rather than anything self-explanatory.
  ansible.builtin.apt:
    name: "{{ java_runtime_package }}"
    state: present
    update_cache: true

- name: Install the libsignal JNI native (aarch64 only)
  # signal-cli depends on libsignal-client, whose published JAR bundles natives
  # for linux-x86_64, macOS and Windows — but NOT linux-aarch64. Without this,
  # the daemon dies with "Missing required native library dependency". We build
  # the missing native ourselves; see modules/signal/build/.
  #
  # x86_64 hosts need nothing: the JAR's own native is used.
  ansible.builtin.apt:
    deb: "{{ libsignal_deb_url }}"
    state: present
  when: ansible_architecture == 'aarch64'
  notify: restart signal-cli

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
  # The JVM distribution, deliberately NOT the "-Linux-native" build: that one
  # is a compiled x86_64 binary and cannot run on aarch64 at all. The portable
  # JAR plus a JRE plus the native above works on both architectures.
  ansible.builtin.unarchive:
    src: "{{ release_base_url }}/v{{ signal_cli_version }}/signal-cli-{{ signal_cli_version }}.tar.gz"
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

- name: Apply any pending restarts before waiting
  # Handlers normally run at the very END of the play — after the wait below.
  # Without this flush the wait succeeds against the daemon that is about to be
  # restarted, the restart then takes the port away, and the health check that
  # runs moments later finds nothing listening.
  ansible.builtin.meta: flush_handlers

- name: Wait for the daemon to accept connections
  # systemctl returns as soon as the unit is started, but a JVM takes tens of
  # seconds to come up. Without this the deploy reports success and the
  # health_check that runs moments later finds nothing listening — a failure
  # that looks like a broken transport and is really just a race.
  #
  # Polls the actual condition rather than sleeping a guessed interval.
  ansible.builtin.wait_for:
    host: "{{ target_ip }}"
    port: "{{ rpc_port }}"
    timeout: 120
