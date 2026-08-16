# celilo-apt-repo

Debian apt repository for the `celilo` package, deployed as a celilo
module. Implements [openspec/specs/apt-package-install/spec.md](../../openspec/specs/apt-package-install/spec.md)
Phase 3.

## What it does

- Provisions a small LXC (1 CPU, 512 MB RAM, 10 GB disk) in the `app`
  zone.
- Installs `reprepro` (Debian-side) + a small Bun HTTP server.
- Imports a GPG signing key from the celilo secret store and
  configures reprepro to sign the `Release` file with it.
- Exposes itself at `https://apt.celilo.computer/` (or whatever you
  set the `hostname` variable to) via the existing Caddy
  reverse-proxy.
- Provides the `apt_publish` capability — an authenticated HTTPS
  `POST /-/publish` endpoint that:
  1. Accepts a `.deb` posted as raw bytes with `X-Filename` header. Any
     module may publish here — the name need not begin with `celilo`. It
     must match `^[a-z0-9][a-z0-9_.+~:-]*\.deb$`, which is what keeps the
     upload inside `incoming/` (no separator is in the class, and a leading
     `.` cannot appear). reprepro reads the real package identity from the
     `.deb` control block, so the on-disk name only has to be unique.
  2. Validates a `Bearer <upload_token>` from the secret store.
  3. Drops the file into `incoming/`.
  4. Runs `reprepro processincoming default`.

## Operator install flow

```bash
celilo machine add <ip> --ssh-user root --earmark celilo-apt-repo
celilo module import celilo-apt-repo
celilo module secret set celilo-apt-repo gpg_private_key "$(cat /path/to/key.asc)"
celilo module secret set celilo-apt-repo upload_token "$(openssl rand -hex 32)"
celilo module deploy celilo-apt-repo
```

## Publishing a .deb to it manually

```bash
TOKEN="<the upload_token>"
curl -X POST https://apt.celilo.computer/-/publish \
  -H "Authorization: Bearer $TOKEN" \
  -H "X-Filename: celilo_0.3.30_arm64.deb" \
  --data-binary @celilo_0.3.30_arm64.deb
```

In Phase 5 (CI publish wiring), this curl moves into
celilo-mgmt's build-bus webhook handler.

## Consuming from a fresh box

```bash
# Add mise (celilo's dep)
install -dm 755 /etc/apt/keyrings
curl -fsSL https://mise.jdx.dev/gpg-key.pub | sudo gpg --dearmor \
  -o /etc/apt/keyrings/mise.gpg
echo "deb [signed-by=/etc/apt/keyrings/mise.gpg] https://mise.jdx.dev/deb stable main" \
  | sudo tee /etc/apt/sources.list.d/mise.list

# Add celilo's apt repo
curl -fsSL https://apt.celilo.computer/gpg | sudo gpg --dearmor \
  -o /etc/apt/keyrings/celilo.gpg
echo "deb [signed-by=/etc/apt/keyrings/celilo.gpg] https://apt.celilo.computer stable main" \
  | sudo tee /etc/apt/sources.list.d/celilo.list

sudo apt update
sudo apt install -y celilo
```

## Files

```
manifest.yml                              # variable + capability declarations
celilo/types.d.ts                         # config interface (hand-written until generator runs)
ansible/
  ├── playbook.yml.tpl
  └── roles/celilo-apt-repo/
      ├── tasks/main.yml                  # reprepro + mise/bun + systemd unit
      ├── files/apt-publish-server.ts     # Bun HTTP server
      ├── templates/{distributions,options,incoming,apt-publish.service}.j2
      └── handlers/main.yml
terraform/                                # Proxmox LXC provisioning
scripts/
  └── on_install.ts                       # public_web + dns_registrar wiring
e2e/
  ├── celilo-apt-deploy.test.ts           # full deploy + install end-to-end test
  └── fixtures/test-gpg-private.asc       # throwaway GPG key for the test rig
```

## Running the e2e test

```bash
# 1. Build the celilo deb that will be uploaded during the test
bun run build:deb

# 2. Rebuild cele2e infra (this module is new + ships its own files)
cele2e build-infra

# 3. Run the test
./scripts/cele2e-run.sh celilo-apt-deploy --keep
```

Expected wall-clock: ~5-7 minutes (mise downloads bun + terraform
inside the LXC; `apt install celilo` on apt-client pulls 116 packages
from npm during postinst).

## Related

- [openspec/specs/apt-package-install/spec.md](../../openspec/specs/apt-package-install/spec.md) — design doc.
- [openspec/specs/management-server-backup/spec.md](../../openspec/specs/management-server-backup/spec.md) —
  the migration this module unblocks (Phase 4 of CELILO_APT_PACKAGE
  is P5 of the migration).
- [openspec/specs/bootstrap-meta-package/spec.md](../../openspec/specs/bootstrap-meta-package/spec.md)
  — v1.1 meta-package layered on top.
