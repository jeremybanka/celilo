# Reference: wiring a celilo app into the build bus

How a celilo-hosted app gets full CI/CD — a merged PR builds, publishes to
celilo-registry, and reaches the fleet automatically. This is the **reference
other celilo apps copy** (build-bus Phase 4, reference app CI/CD workflow, celilo#210). lunacycle is the first.

Read [BUILD_BUS.md](./BUILD_BUS.md) for the architecture; this is the recipe.

## The shape

```
 app repo (forge CI)                celilo-registry            celilo-mgr (poll CD)
 ┌───────────────────┐   publish    ┌───────────────┐  poll   ┌──────────────────┐
 │ PR → validate     │   (scoped    │ .netapp +     │ ◀────── │ timer.tick →     │
 │ merge → e2e →     │    token)    │ sparse index  │         │ module upgrade   │
 │   version →       │ ───────────▶ │               │ ──────▶ │ (fast/safe by    │
 │   package →       │              │               │         │  semver delta)   │
 │   publish         │              └───────────────┘         └──────────────────┘
 └───────────────────┘
```

celilo never commits to your repo. You own your `.forgejo/workflows`; celilo
provisions the publish token + repo settings, holds the artifact, and polls.

## 1. The app module requires the two capabilities

Your app ships as a celilo module. Its manifest requires the forge + registry
capabilities and declares two static facts — the repo path on the forge and the
single package this repo may publish:

```yaml
# modules/<your-app>/manifest.yml
requires:
  capabilities:
    - name: source_forge      # the forge configures your repo (forgejo provides)
      version: 1.0.0
    - name: registry_publish  # the registry mints your scoped token (celilo-registry provides)
      version: 1.0.0

variables:
  owns:
    - name: forge_repo        # repo path on the celilo-managed forge
      type: string
      source: user
      default: "celilo/your-app"
    - name: publishes         # the ONE registry package this repo may publish
      type: string
      source: user
      default: "your-app"
```

> The decided design (BUILD_BUS.md) is a dedicated `source_forge: { repo,
> publishes }` manifest block; carrying the same two facts as config variables
> works today with no manifest-schema change. The hook below reads whichever you
> use.

## 2. A deploy hook registers the repo

A deploy hook mints the scoped token and registers the repo. It re-runs on every
deploy and every call is idempotent (mint rotates, secret upserts, branch
protection create-or-updates) — so the deploy IS the reconcile; no separate
aspect needed.

```typescript
// modules/<your-app>/scripts/register-forge.ts
import { defineHook } from '@celilo/capabilities';

export default defineHook<
  { forge_repo: string; publishes: string },
  ['source_forge', 'registry_publish'],
  [],
  'on_install'
>({
  hook: 'on_install',
  requires: ['source_forge', 'registry_publish'],
  run: async ({ config, capabilities, logger }) => {
    const repo = config.forge_repo;
    // Mint a token scoped to THIS app's package (least privilege — it can never
    // publish another module).
    const { token } = await capabilities.registry_publish.mintScopedToken({
      repo,
      scope: config.publishes,
    });
    // Set it as the repo's CELILO_PUBLISH_TOKEN Actions secret + apply standard
    // repo settings (branch protection). celilo writes NO workflow files.
    const result = await capabilities.source_forge.registerRepo({ repo, publishToken: token });
    logger.info(`Registered ${repo}; protected branch ${result.protectedBranch}`);
  },
});
```

## 3. The workflows (in YOUR repo)

Copy the two references in [`reference/forgejo-workflows/`](./reference/forgejo-workflows/)
into your app repo's `.forgejo/workflows/`, and add a **`.mise.toml`** pinning your
toolchain (at least `bun`; add `node` if you use nx or native node deps):

```toml
# .mise.toml
[tools]
bun = "1.3.3"
node = "20"   # only if nx / native node deps need it
```

The celilo runner is **deliberately minimal** (mise + build-essential, no node),
so the workflows use **git-native checkout** (not `actions/checkout`, a JS action
that needs node) and `mise install` to materialize your toolchain. If you have
native deps without prebuilts that CI doesn't exercise (e.g. better-sqlite3 when
your runtime is bun:sqlite), `bun install --ignore-scripts` skips their build.

- **`pr-validate.yml`** — every PR: lint + typecheck + unit tests, on the light
  runner (`runs-on: native`).
- **`release.yml`** — on merge to `main`: e2e on the builder runner
  (`runs-on: celilo-builder` for cele2e; `docker` for the hermetic build) →
  version → `celilo module package` → `celilo module publish`. The publish reads
  `CELILO_PUBLISH_TOKEN` from `${{ secrets.CELILO_PUBLISH_TOKEN }}` — the scoped
  secret step 2 set.

## 4. Deploy posture (automatic)

You don't choose how fast a release deploys — celilo-mgr's poll derives it from
the semver delta (module upgrade verb + deploy-posture classifier, celilo#207): a revision/patch deploys **fast** (no backup); a
minor/major deploys **safe** (backup first). A module can floor this with an
`upgrade_policy` config (`always-safe`/`always-fast`/`by-semver`), and a release
can override per-publish via release metadata. Auto-upgrade is **opt-in**: set
`auto_upgrade: true` (manifest default or config) for the poll to pick the app up.

## The full loop

Merge a PR → release.yml publishes `your-app@X.Y.Z` to celilo-registry → within
the poll interval celilo-mgr sees the newer version → `module upgrade` runs
update → (backup if safe) → deploy → verify → your app serves the new version.
No manual publish, no manual deploy.
