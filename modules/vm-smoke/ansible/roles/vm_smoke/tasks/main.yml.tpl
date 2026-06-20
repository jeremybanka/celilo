---
# Single-task role: prove celilo reached the VM over SSH after cloud-init.
# No packages, no services — success here means template-clone → cloud-init
# (SSH key + static network) → Ansible reach all worked, which is the entire
# point of vm-smoke (ISS-0129 D1 / FORGEJO_BUILDER_VM.md). If this role runs,
# the generic type:vm deploy path is proven.

- name: Confirm Ansible reached the VM
  ansible.builtin.command: echo "vm-smoke reached this VM"
  changed_when: false

- name: Write a marker proving cloud-init + Ansible succeeded
  ansible.builtin.copy:
    dest: /etc/vm-smoke-ok
    content: "celilo vm-smoke VERIFIED on {{ inventory_hostname }}\n"
    owner: root
    group: root
    mode: "0644"
