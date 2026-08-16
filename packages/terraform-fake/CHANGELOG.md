# @celilo/terraform-fake

## 0.2.0

### Minor Changes

- 391f5bd: New package: a fake Proxmox API you can point a real Terraform provider at.

  Not a mock that returns 200. It holds state, so an `apply` creates, a second
  `apply` reports no changes, and a `destroy` removes — the part that catches
  bugs, because a fake that always says yes lets a broken plan look like a working
  one. Verified end to end against `telmate/proxmox@3.0.2-rc07` and Terraform
  1.7.1.

  The endpoint list is not a reading of the API docs; it is what the provider and
  one production consumer were observed to call across a full lifecycle, captured
  by pointing the real provider at a logging server. That found four things no
  amount of reading would have:

  - the LXC config read-back must be re-typed, because the provider type-asserts
    without the comma-ok form and a verbatim echo panics the plugin;
  - `cpulimit` is semantically a number but read as a string, so "coerce anything
    numeric-looking" panics the other way;
  - `/cluster/resources` must honour `?type=`, since the provider reads `vmid` as
    a float on every row and a node row has none;
  - the provider's first call is `/access/users`, not `/version`, and it looks up
    its own token's user there.

  Provisioning is a caller-supplied callback, so the package stays free of
  environment-specific machinery — Docker, networks, SSH keys and naming
  conventions belong to the consumer.
