---
- name: Test ansible output streaming
  hosts: test-ansible-output
  become: true
  # No facts to gather (the role just sleeps) — skipping fact-gathering lets the
  # first task marker stream out promptly, which is the whole point of the test
  # (assert [ansible:task] output arrives in real time, not buffered).
  gather_facts: false

  roles:
    - test-ansible-output
