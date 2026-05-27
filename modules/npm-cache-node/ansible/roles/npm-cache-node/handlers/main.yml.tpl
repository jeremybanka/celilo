---
- name: Restart npm-cache-node
  ansible.builtin.systemd:
    name: npm-cache-node
    state: restarted
    daemon_reload: true
