# celilo-apt-repo e2e fixtures

**TEST USE ONLY.** Files here are baked into e2e test runs and have no
production value.

## test-gpg-private.asc

A throwaway GPG private key generated on 2026-05-28 specifically for
the e2e test rig. The test passes it as the `gpg_private_key` secret
when deploying the celilo-apt-repo module. reprepro then uses it to
sign the in-sim apt repo's `Release` file. Test boxes import the
public half via the `/gpg` endpoint of the deployed apt-repo.

**Do not reuse this key for anything else.** It's in version control,
so its private half is effectively public. The production apt-repo
generates its own key at deploy time (via the secret store) and the
public half is hosted at `https://apt.celilo.computer/gpg`.

Re-generate with:

```bash
GNUPGHOME=$(mktemp -d) gpg --batch --generate-key <<EOF
%no-protection
Key-Type: RSA
Key-Length: 3072
Name-Real: Celilo apt-repo e2e test
Name-Email: e2e-test@celilo.computer
Expire-Date: 0
%commit
EOF
GNUPGHOME=... gpg --armor --export-secret-keys e2e-test@celilo.computer \
  > test-gpg-private.asc
```
