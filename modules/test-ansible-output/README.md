# test-ansible-output

**E2E fixture module — not a real application.**

Deploys an Ansible role that runs 25 separate one-second `sleep` tasks (~25s
total). Its only purpose is to give `packages/e2e/tests-integration/ansible-output.test.ts`
a deploy whose task-level output streams over time, so the test can assert that
`[ansible:task]` markers arrive in real time (within 3s of deploy start) rather
than buffered at the end.

- Machine- and container-deployable (zone `app`), like any module.
- No celilo variables, capabilities, or secrets — the `.tpl` files are pure
  Ansible, so nothing resolves at generate time.

Run the test: `cele2e run ansible-output`.
