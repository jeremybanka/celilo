---
# 25 separate sleep tasks (NOT a loop): the e2e asserts on the count of
# distinct [ansible:task] markers streaming in real time, so each sleep
# must be its own task. ~25s total runtime.
- name: Sleep step 01
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 02
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 03
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 04
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 05
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 06
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 07
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 08
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 09
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 10
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 11
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 12
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 13
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 14
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 15
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 16
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 17
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 18
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 19
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 20
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 21
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 22
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 23
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 24
  ansible.builtin.command: sleep 1
  changed_when: false

- name: Sleep step 25
  ansible.builtin.command: sleep 1
  changed_when: false

