# Prerequisite Detection

## Context

A fresh management box that has run `curl https://celilo.computer/install.sh | bash`
and `celilo system init` should not silently let the operator reach
`celilo module install <X>` and *then* fail with a child_process exit
127 backtrace because Ansible isn't installed. This is what just
happened on celilo-mgmt:

```
[celilo] Installing Ansible collections...
■  Error: Failed to install community.general
   error: Command failed: ansible-galaxy collection install ...
   /bin/sh: 1: ansible-galaxy: not found
```

The Ansible/Terraform binaries are runtime dependencies of any
non-trivial celilo deployment, but today we never check for them.
The failure is buried two layers deep — a user-friendly CLI calls
into Ansible-collection-install code which shells out to
`ansible-galaxy`, and a missing binary surfaces as Bun's child-process
error, not as "Ansible isn't installed."

This doc designs the four-pronged fix for that:

1. `celilo system doctor` lists prereqs with versions and per-OS
   install hints for missing ones.
2. `celilo system init` surfaces missing prereqs at the natural
   "first contact" moment.
3. The runtime invokers of `ansible-galaxy` / `terraform` / etc.
   catch missing-binary errors and rewrite them into actionable
   guidance.
4. `install.sh` adds prereq install commands to its post-install
   next-steps block when it detects missing tools.

It also nails down the **module platform contract** — what tools
modules can rely on — so the prereq list isn't growing organically
as modules drift in new dependencies.

## Module platform contract

The platform that celilo provides to modules has two layers. This
doc owns the first; the second is referenced for completeness.

### Layer 1: Operator-installed tools (enforced by this doc)

Tools the operator installs on the management server. Modules
may invoke them via shell from hook scripts, Ansible templates,
or Terraform configs.

| Tool             | Used for                                           |
| ---------------- | -------------------------------------------------- |
| `bun`            | Celilo runtime. Required for the CLI itself.       |
| `ansible`        | Configures hosts. Used by every module that runs   |
|                  | a playbook.                                        |
| `ansible-galaxy` | Installs Ansible collection deps. Bundled with     |
|                  | `ansible` but worth checking separately —          |
|                  | partial installs do happen.                        |
| `terraform`      | Provisions container infrastructure (Proxmox,      |
|                  | DigitalOcean). Required even if you only deploy    |
|                  | to existing machines today — keeps the platform    |
|                  | predictable.                                       |
| `ssh`            | Reaches managed machines.                          |
| `git`            | Stale-version checks, module build scripts.        |
| `curl`           | install.sh, module hooks that fetch HTTP resources.|
| `unzip`          | Bun's installer (only at bootstrap).               |

These are the tools that go in `PREREQUISITES`. **All are
required**, no tiers — the platform is the platform. An operator
who currently only deploys to existing machines still installs
terraform; eliminates the "did I forget a prereq for the module
I just added?" surprise later.

### Layer 2: POSIX-standard utilities (assumed, not checked)

Modules can use these without declaring them; they ship with any
reasonable Linux distro and macOS:

`bash`, `sh`, `sed`, `awk`, `grep`, `cut`, `tr`, `sort`, `uniq`,
`find`, `xargs`, `tar`, `mkdir`, `rm`, `cp`, `mv`, `ls`, `echo`,
`printf`, `cat`, `test`/`[`, `command -v`.

We don't check these. If they're missing, the box isn't a real
Linux/macOS box and other things will break first.

### Out of contract

Tools that **modules must not invoke**:

`jq`, `yq`, `docker`, `podman`, `nc`, `nmap`, `python`, `pip`,
`pipx`, `npm`, `yarn`, `node`, cloud-vendor CLIs (`aws`, `gcloud`,
`az`, `do`, `pveproxy`), `wget`.

These have legitimate alternatives inside the contract:

- JSON parsing → Ansible's `from_json` filter or hook scripts'
  TypeScript code (Bun has native JSON).
- YAML parsing → Ansible's native YAML or hook scripts'
  `import { parse } from 'yaml'`.
- Container orchestration → Ansible community.docker collection or
  Terraform providers (don't shell to docker directly).
- Cloud APIs → Terraform providers (don't shell to vendor CLIs).
- HTTP fetches → `curl` (in contract) or hook scripts'
  `Bun.fetch()`.

If a module genuinely needs a tool not in the contract, the right
path is to propose adding it to `PREREQUISITES` (and updating this
doc), not to silently introduce it. Phase 2 of this work adds a
`celilo module verify` lint pass that flags out-of-contract
invocations and refuses the verify; for Phase 1 it's an honor
system, audited via grep before each release.

### Layer 3 (separate doc): runtime capabilities

Module hook scripts run on Bun and have access to typed capabilities
via `ctx.capabilities` (see `TECHNICAL_DESIGN_MODULE_LIFECYCLE.md` and
the `@celilo/capabilities` package). That's a separate contract from
the OS-tool surface and isn't enforced here.

## Detection strategy

Two-step check per tool:

1. **Presence**: `command -v <tool>`. Cheap and reliable across
   shells; the same primitive `install.sh` already uses.
2. **Version (if presence passes)**: `<tool> --version` parsed via a
   tool-specific regex. Cache the result for the lifetime of the
   CLI process.

A check returns a typed result:

```ts
type PrereqCheck = {
  name: string;
  present: boolean;
  version: string | null;            // raw version string or null
  meetsMinimum: boolean;             // true if no minimum or if version >= minimum
  installHint: string | null;        // OS-aware hint, or null on macOS-default
};
```

Failures (binary missing, version-parse fails, version below
minimum) are non-throwing — the check returns the appropriate
`PrereqCheck` shape. Callers decide what to do (block / warn /
re-write a downstream error).

### Version constraints

Most checks are presence-only. Where minimums matter:

- **Ansible**: 2.15+ (collection-install behavior stabilized;
  community.general 8.0+ requires it). Below this the system is
  considered unsupported — same treatment as a missing binary.
- **Terraform**: 1.6+ (matches the version the modules' lockfiles
  pin against; older Terraform may produce confusing plan diffs).

Versions are documented in a single source of truth:
`apps/celilo/src/system/prereqs.ts` exports a `PREREQUISITES`
constant that `system doctor`, `system init`, and the runtime guards
all consume. Updating a minimum version is a one-file edit.

### PATH gotcha

A common pitfall: ansible installed via pipx lives in
`~/.local/bin/`, which may not be in the Bun-spawned subshell's
PATH. The detection primitive should run with the same env Bun's
`exec()` will use, not a clean root environment. Probably
inherits-from-parent-shell out of the box, but we add a smoke test
in CI that asserts the prereq check sees the same `ansible` that a
later `Bun.spawn('ansible', [...])` does.

## Where checks fire

### 1. `celilo system doctor`

This command is renamed from `celilo doctor` to `celilo system
doctor` to fit alongside `system init`, `system audit`, `system
config`. Doctor is logically about the host — prereq state, version
drift, install state — so the `system` namespace is its natural
home. Phase 0 has no LTS commitment, so we rename outright with
no alias — the old `celilo doctor` is removed.

Today (under the old name) the command checks `@celilo/*` version
drift only. Extends to list every prerequisite with its detected
state. Output shape:

```
celilo system doctor
==================================================

System prerequisites
  ✓ bun           1.3.3
  ✓ ansible       2.16.3
  ✓ ansible-galaxy 2.16.3
  ✗ terraform     not installed
                  install: brew install terraform
  ✓ ssh           OpenSSH 9.6p1
  ✓ git           2.45.2

@celilo/* package versions
  ✓ @celilo/cli@0.3.16 matches workspace
  ...

Workspace
  ...
```

Exit code:

- `0` if every prereq is present and meets minimum.
- `1` if anything is missing or below minimum.

This makes `celilo system doctor && <action>` a viable preflight
idiom in scripts.

### 2. `celilo system init`

Runs the same prereq check at the top of init. If anything is
missing:

```
■  System prerequisites missing — cannot continue with init.

  ✗ ansible      not installed
                  install: sudo apt-get install ansible

  ✗ terraform    not installed
                  install: see https://developer.hashicorp.com/terraform/install

Install the missing tools, then re-run:  celilo system init
```

System init **blocks** on any missing prereq. Init writes critical
config; pretending we can defer the prereq check until module-install
would let users build a half-configured system. Block early, and
since every tool in the table is required, there's no "warn and
prompt" path — it's pass-or-block.

### 3. Runtime invokers (`module install`, `module deploy`, etc.)

When `ansible-galaxy collection install` (or `terraform init`, etc.)
fails with exit code 127 or "command not found" stderr, the calling
code rewrites the error into actionable guidance. Affected sites
(audited from the codebase):

- `apps/celilo/src/ansible/dependencies.ts:772` — `ansible-galaxy`
  invocations.
- `apps/celilo/src/ansible/runner.ts` (TBD audit) — `ansible-playbook`
  invocations.
- `apps/celilo/src/terraform/runner.ts` (TBD audit) — `terraform`
  invocations.

Wrapper helper:

```ts
async function execWithPrereqGuard(
  cmd: string,
  args: string[],
  opts: ExecOpts,
  prereqName: 'ansible' | 'ansible-galaxy' | 'terraform' | 'ssh' | 'git',
): Promise<ExecResult> {
  try {
    return await exec(cmd, args, opts);
  } catch (err) {
    if (looksLikeMissingBinary(err)) {
      throw new MissingPrerequisiteError(prereqName, getInstallHint(prereqName));
    }
    throw err;
  }
}
```

The display layer renders `MissingPrerequisiteError` as a clean
panel — no stack trace — with the install hint inline. Same UX
shape as the (1) doctor check, just lazily reached via a runtime
failure.

This is the safety net: even if (1) and (2) miss something — operator
overrode the warning, doctor wasn't run — the error landed-on still
points the operator at the fix.

### 4. `install.sh` post-install hints

The script already detects the package manager when warning about
missing `unzip`. Same machinery extends to ansible/terraform/git:

```
Next steps:
  1. Add Bun to your PATH so 'celilo' works in new shells:
       echo 'export PATH="$HOME/.bun/bin:$PATH"' >> ~/.bashrc
       exec $SHELL
  2. Install required runtime tools:
       sudo apt-get install ansible git
       (Terraform: see https://developer.hashicorp.com/terraform/install)
  3. Initialize the Celilo database and network config (interactive):
       celilo system init
  ...
```

Detection rule: for each tool in `PREREQUISITES`, if `command -v
<tool>` returns 0, **omit** that tool from step 2. We only surface
install instructions for tools the operator is actually missing. If
all are present, step 2 is omitted entirely.

For Terraform specifically, the apt path requires the HashiCorp
third-party repo dance — a five-line snippet too long for a
next-steps bullet. The script links to HashiCorp's official install
docs instead of inlining the recipe. (Reasonable: terraform setup
is once-per-box, the official docs are stable, and inlining stale
GPG-key import commands is a recipe for footguns.)

## Per-OS install hints

The same package-manager-detection pattern install.sh already uses:

| Detected           | ansible install                      | terraform install                                          | git install                          |
| ------------------ | ------------------------------------ | ---------------------------------------------------------- | ------------------------------------ |
| `apt-get` (Linux)  | `sudo apt-get install ansible`       | `(see https://developer.hashicorp.com/terraform/install)`  | `sudo apt-get install git`           |
| `dnf` (RHEL/Fedora)| `sudo dnf install ansible`           | `(see https://developer.hashicorp.com/terraform/install)`  | `sudo dnf install git`               |
| `yum` (older RHEL) | `sudo yum install ansible`           | `(see https://developer.hashicorp.com/terraform/install)`  | `sudo yum install git`               |
| `pacman` (Arch)    | `sudo pacman -S ansible`             | `sudo pacman -S terraform`                                 | `sudo pacman -S git`                 |
| `apk` (Alpine)     | `sudo apk add ansible`               | `sudo apk add terraform`                                   | `sudo apk add git`                   |
| `brew` (macOS)     | `brew install ansible`               | `brew install terraform`                                   | `brew install git`                   |
| (none detected)    | "install via your package manager"   | "see HashiCorp's install docs"                             | "install via your package manager"   |

apt is the default everywhere it's available — distro-packaged
versions of ansible are stable enough for celilo's needs, and
"do what apt would do" is the simplest mental model. If we ever hit
a CRITICAL ansible feature we can't live without and the apt
version's too old, we'll revisit (and document the migration path
to pipx as a one-shot).

Stored as a static map in `apps/celilo/src/system/prereqs.ts`. No
network call — this is just lookup data.

## Open questions

1. **Ubuntu apt's `terraform` package availability.** Ubuntu's main
   repos don't ship terraform; the HashiCorp repo dance is the
   canonical path. Should we ship a `celilo-install-terraform.sh`
   helper that does the GPG-key + apt-source + install dance for
   Debian/Ubuntu boxes? Considered for Phase 2 — it's adjacent to
   the OS_PACKAGE_DISTRIBUTION work, where we'd own a celilo apt
   repo anyway and could point users at HashiCorp's via the same
   bootstrap.

## Implementation order

1. Create `apps/celilo/src/system/prereqs.ts` with the
   `PREREQUISITES` table, presence-check primitive, version-parsing,
   and per-OS install-hint lookup.
2. Move and rename: `apps/celilo/src/cli/commands/doctor.ts` →
   `apps/celilo/src/cli/commands/system-doctor.ts`. Update
   `command-registry.ts` to put `doctor` under `system`'s
   subcommands. Update `index.ts` dispatch. Delete the top-level
   `doctor` command entry. Extend the command body to include
   prereq checks.
3. Add the runtime-invoker guard (`execWithPrereqGuard` or
   equivalent) and audit `ansible/dependencies.ts`,
   `ansible/runner.ts`, `terraform/runner.ts` to use it.
4. Add the system-init prereq block at the top — block on any
   missing.
5. Update `modules/celilo-website/site/public/install.sh` to
   detect missing tools and add install commands to the next-steps
   block.
6. Tests for each (presence detection, version parsing, the
   PATH-gotcha smoke test, the runtime-guard rewrite of 127
   errors).

## Critical files

**New:**
- `apps/celilo/src/system/prereqs.ts` — `PREREQUISITES` table +
  check primitives + per-OS hint lookup.
- `apps/celilo/src/system/prereqs.test.ts` — tests.
- `apps/celilo/src/errors/missing-prereq.ts` — typed error class
  rendered nicely by the display layer.
- `apps/celilo/src/cli/commands/system-doctor.ts` — renamed from
  `doctor.ts`, extended to include prereq checks.

**Removed:**
- `apps/celilo/src/cli/commands/doctor.ts` — content moves to
  `system-doctor.ts`.

**Modified:**
- `apps/celilo/src/cli/index.ts` — drop top-level `doctor`
  dispatch; add `system doctor` to the subcommand router.
- `apps/celilo/src/cli/command-registry.ts` — move the `doctor`
  command entry under `system`'s `subcommands`.
- `apps/celilo/src/cli/commands/system-init.ts` — add the preflight
  block at the top.
- `apps/celilo/src/ansible/dependencies.ts` — wrap
  `ansible-galaxy` invocations.
- `apps/celilo/src/ansible/runner.ts` — wrap `ansible-playbook`
  invocations.
- `apps/celilo/src/terraform/runner.ts` — wrap `terraform`
  invocations.
- `modules/celilo-website/site/public/install.sh` — detect missing
  tools and add install lines to the next-steps block.
- `apps/celilo/src/cli/display/*` — render `MissingPrerequisiteError`
  cleanly.
- `apps/celilo/completions/install-zsh-completion.sh` and the
  generated `_celilo` completion — `doctor` is no longer a
  top-level command; `system` gains a `doctor` subcommand.

## Follow-ups (separate design docs)

- **Module verify lint** — `celilo module verify` (or `module
  publish` pre-flight) scans hook scripts and Ansible templates for
  invocations of out-of-contract tools (`jq`, `docker`, etc.) and
  refuses the publish. Closes the platform-contract honor system.
- **OS package distribution** — see `OS_PACKAGE_DISTRIBUTION.md`.
  Once celilo is itself an apt/brew package, the prereq problem
  shifts onto the OS package manager (`Depends: ansible, terraform,
  git`), and this doc's runtime checks become belt-and-suspenders
  rather than the primary defense.

## References

- The same `command -v` + per-OS-package-manager pattern is already
  in `install.sh` for `unzip` detection. Reuse the matrix.
- `MODULE_PACKAGE_SIGNING.md` shares the layered-contract model
  (operator-installed tools / Bun runtime / capabilities) — keep
  the language consistent.
