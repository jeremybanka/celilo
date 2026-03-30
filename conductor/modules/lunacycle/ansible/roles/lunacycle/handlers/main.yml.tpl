---
- name: Restart lunacycle
  ansible.builtin.systemd:
    name: lunacycle
    state: restarted
    daemon_reload: true
