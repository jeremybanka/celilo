---
- name: Update apt cache
  ansible.builtin.apt:
    update_cache: true
    cache_valid_time: 3600

- name: Install required packages
  ansible.builtin.apt:
    name:
      - curl
      - wget
      - vim
      - git
      - avahi-daemon
      - avahi-utils
      - libavahi-compat-libdnssd-dev
      - build-essential
      - ifupdown
      - iproute2
    state: present

- name: Create resolved.conf.d directory
  ansible.builtin.file:
    path: /etc/systemd/resolved.conf.d
    state: directory
    mode: '0755'

- name: Configure DNS to use ISP router
  ansible.builtin.copy:
    dest: /etc/systemd/resolved.conf.d/dns.conf
    mode: '0644'
    content: |
      [Resolve]
      DNS={{ dns_primary }}
      FallbackDNS={{ dns_fallback }}
  notify: Restart systemd-resolved

# Optional internal-routing: only add the 10.0.0.0/8 route when an internal
# gateway is configured. `routing_internal_gateway` is not a declared module
# variable, so it's undefined for a plain deploy — guard rather than fail
# (a homebridge that doesn't need to reach a separate IoT subnet shouldn't
# require it). When set, both tasks add the persistent + live route.
- name: Add persistent static route via systemd-networkd
  ansible.builtin.copy:
    dest: /etc/systemd/network/10-eth0-route.network
    mode: '0644'
    content: |
      [Match]
      Name=eth0

      [Route]
      Destination=10.0.0.0/8
      Gateway={{ routing_internal_gateway }}
  notify: Restart systemd-networkd
  when: routing_internal_gateway is defined

- name: Apply static route immediately
  ansible.builtin.command:
    cmd: ip route add 10.0.0.0/8 via {{ routing_internal_gateway }} dev eth0
  register: homebridge_route_add
  failed_when: false
  changed_when: homebridge_route_add.rc == 0
  when: routing_internal_gateway is defined

- name: Add NodeSource GPG key
  ansible.builtin.apt_key:
    url: https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key
    state: present

- name: Add NodeSource repository (Node.js 24 LTS)
  ansible.builtin.apt_repository:
    repo: "deb https://deb.nodesource.com/node_24.x nodistro main"
    state: present

- name: Install Node.js
  ansible.builtin.apt:
    name: nodejs
    state: present
    update_cache: true

- name: Install homebridge globally
  community.general.npm:
    name: homebridge
    global: true
    state: present

- name: Install homebridge-config-ui-x (web interface)
  community.general.npm:
    name: homebridge-config-ui-x
    global: true
    state: present

- name: Install homebridge plugins
  community.general.npm:
    name: "{{ item }}"
    global: true
    state: present
  loop:
    - homebridge-tsvesync  # VeSync devices
    - homebridge-myleviton  # Leviton Decora Smart
    - homebridge-lutron-caseta-leap
    - homebridge-tplink-smarthome
    - homebridge-tuya-platform  # Tuya/SmartLife devices
  ignore_errors: true  # Continue even if optional plugins fail
  register: homebridge_plugin_install

- name: Create homebridge user
  ansible.builtin.user:
    name: homebridge
    system: true
    shell: /usr/sbin/nologin
    home: /var/lib/homebridge
    create_home: true

- name: Create homebridge config directory
  ansible.builtin.file:
    path: /var/lib/homebridge
    state: directory
    owner: homebridge
    group: homebridge
    mode: '0755'

- name: Deploy homebridge configuration (initial only)
  ansible.builtin.template:
    src: config.json.j2
    dest: /var/lib/homebridge/config.json
    owner: homebridge
    group: homebridge
    mode: '0600'
    # Initial-only: never overwrite an existing config. `template`/`copy` do NOT
    # support the `creates` arg (that's command/shell only) — `force: false` is
    # the correct idempotent "write once" guard.
    force: false
  notify: Restart homebridge

- name: Install homebridge as systemd service
  ansible.builtin.command:
    cmd: hb-service install --user homebridge
    creates: /etc/systemd/system/homebridge.service

- name: Ensure avahi-daemon is enabled and started
  ansible.builtin.service:
    name: avahi-daemon
    state: started
    enabled: true

- name: Reload systemd daemon
  ansible.builtin.systemd:
    daemon_reload: true

- name: Ensure homebridge service is enabled and started
  ansible.builtin.service:
    name: homebridge
    state: started
    enabled: true
