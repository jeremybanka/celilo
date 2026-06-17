---
# Only restart if already registered — same pattern as forgejo-runner. On first
# deploy the unit has no .runner state file yet; the on_install hook registers
# and starts it. Restarting here before registration would crash-loop on a
# missing .runner.
- name: Restart forgejo-builder
  ansible.builtin.systemd:
    name: forgejo-builder
    state: restarted
    daemon_reload: true
  when: builder_already_registered | default(false) | bool
