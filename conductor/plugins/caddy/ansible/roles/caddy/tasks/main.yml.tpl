---
- name: Create caddy user
  ansible.builtin.user:
    name: "{{ caddy_user }}"
    system: true
    create_home: false
    shell: /usr/sbin/nologin
    state: present

- name: Create caddy directories
  ansible.builtin.file:
    path: "{{ item }}"
    state: directory
    owner: "{{ caddy_user }}"
    group: "{{ caddy_group }}"
    mode: "0755"
  loop:
    - "{{ caddy_config_dir }}"
    - "{{ caddy_data_dir }}"
    - "{{ caddy_data_dir }}/.local/share/caddy"

- name: Deploy custom Caddy binary with RFC2136 support
  ansible.builtin.copy:
    src: "{{ caddy_binary_path }}"
    dest: "{{ caddy_install_path }}"
    owner: root
    group: root
    mode: "0755"
  notify: Restart caddy

- name: Verify Caddy binary
  ansible.builtin.command: "{{ caddy_install_path }} version"
  register: caddy_version_output
  changed_when: false

- name: Display Caddy version
  ansible.builtin.debug:
    msg: "{{ caddy_version_output.stdout }}"

- name: Create Caddyfile configuration
  ansible.builtin.template:
    src: Caddyfile.j2
    dest: "{{ caddy_config_dir }}/Caddyfile"
    owner: "{{ caddy_user }}"
    group: "{{ caddy_group }}"
    mode: "0644"
  notify: Reload caddy

- name: Create systemd service
  ansible.builtin.template:
    src: caddy.service.j2
    dest: /etc/systemd/system/caddy.service
    owner: root
    group: root
    mode: "0644"
  notify: Restart caddy

- name: Enable and start caddy service
  ansible.builtin.systemd:
    name: caddy
    enabled: true
    state: started
    daemon_reload: true
