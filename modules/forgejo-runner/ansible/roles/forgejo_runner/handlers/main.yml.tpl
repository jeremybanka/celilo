---
# Only restart a runner that is ALREADY registered + running (re-deploys that
# changed the binary or config). On first deploy the unit has no .runner state
# file yet — the on_install hook (scripts/setup.ts) registers and starts it, so
# restarting here would just crash-loop on a missing registration.
- name: Restart forgejo-runner
  ansible.builtin.systemd:
    name: forgejo-runner
    state: restarted
    daemon_reload: true
  when: runner_already_registered | default(false) | bool
