---
- name: Create lunacycle system group
  ansible.builtin.group:
    name: "{{ lunacycle_group }}"
    system: true

- name: Create lunacycle system user
  ansible.builtin.user:
    name: "{{ lunacycle_user }}"
    group: "{{ lunacycle_group }}"
    system: true
    shell: /usr/sbin/nologin
    home: "{{ lunacycle_data_dir }}"
    create_home: false

- name: Create data directory
  ansible.builtin.file:
    path: "{{ lunacycle_data_dir }}"
    state: directory
    owner: "{{ lunacycle_user }}"
    group: "{{ lunacycle_group }}"
    mode: "0755"

- name: Create install directory
  ansible.builtin.file:
    path: "{{ lunacycle_install_dir }}"
    state: directory
    owner: "{{ lunacycle_user }}"
    group: "{{ lunacycle_group }}"
    mode: "0755"

- name: Deploy server binary
  ansible.builtin.copy:
    src: "{{ build_artifacts_dir }}/dist/server"
    dest: "{{ lunacycle_install_dir }}/server"
    owner: "{{ lunacycle_user }}"
    group: "{{ lunacycle_group }}"
    mode: "0755"
  notify: Restart lunacycle

- name: Deploy systemd service
  ansible.builtin.template:
    src: lunacycle.service.j2
    dest: /etc/systemd/system/lunacycle.service
    mode: "0644"
  notify: Restart lunacycle

- name: Enable and start lunacycle service
  ansible.builtin.systemd:
    name: lunacycle
    enabled: true
    state: started
    daemon_reload: true
