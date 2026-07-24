## 1. Playbook scaffold

- [ ] 1.1 Create `bootstrap/` with an Ansible playbook and an inventory targeting an existing Ubuntu/macOS host
- [ ] 1.2 Take Proxmox connection as an API key (no network/VLAN/LXC tasks)

## 2. Provision the management server

- [ ] 2.1 Install runtime dependencies on the target host
- [ ] 2.2 Install the Celilo application
- [ ] 2.3 Initialize the SQLite database (run migrations)
- [ ] 2.4 Generate `CELILO_SECRET_KEY` and an admin password; write the env file
- [ ] 2.5 Create the initial admin user
- [ ] 2.6 Install a systemd service that runs the server and serves the UI over HTTP

## 3. Completion output

- [ ] 3.1 Print the management URL, one-time admin credentials, and next steps
- [ ] 3.2 Ensure credentials are written once and not re-displayed on re-run

## 4. Idempotency & verification

- [ ] 4.1 Make each task idempotent (skip already-complete steps; safe to re-run)
- [ ] 4.2 Run the playbook against a clean test host and confirm the server starts and the UI answers over HTTP
- [ ] 4.3 Re-run the playbook and confirm no destructive changes and no duplicate admin
