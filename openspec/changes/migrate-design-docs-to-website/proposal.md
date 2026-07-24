## Why

Eight of the retired design docs are not behavioral contracts (specs) or in-flight
proposals (changes) — they are first-class **documentation**: guides, references, and
onboarding material meant for humans to read. They do not belong in `openspec/specs`
(they aren't requirements to verify) but they must not be lost. celilo already ships a
docs website (`modules/celilo-website/site/`, an Astro site with a `docs/` section), so
these belong there as published pages.

## What Changes

- Add a `docs` content collection to the celilo-website Astro site and render it under
  `/docs/<slug>` with a docs index/nav.
- Migrate these eight docs into the site as documentation pages:
  - `MODULE_DEVELOPMENT_GUIDE` → `module-development-guide` (developer guide)
  - `TEMPLATE_VARIABLE_SYNTAX` → `template-variable-syntax` (reference)
  - `IDENTIFIER_NAMING_CONVENTIONS` → `identifier-naming-conventions` (reference)
  - `TESTING_STRATEGY` → `testing-strategy` (guide)
  - `NETWORK_TEST_HARNESS` → `e2e-test-harness` (guide)
  - `APP_CI_REFERENCE` → `wiring-an-app-into-the-build-bus` (reference)
  - `PROXMOX_VM_TEMPLATE` → `proxmox-vm-templates` (how-to)
  - `PRODUCT_REQUIREMENTS` → `product-overview` (product/vision reference)
- On migration, lightly edit each page for a reader audience: drop internal status
  headers / "related files" lists, fix stale references, apply celilo terminology rules
  (zone-role language, name which sense of `internal`).
- Remove the eight source markdown files from `design/`/`v2/` once published (recoverable
  from git history).

## Capabilities

### New Capabilities

- `documentation-site`: the published documentation section of the celilo website — a
  `docs` content collection rendered at `/docs/<slug>` with an index and navigation.

### Modified Capabilities

<!-- none -->

## Impact

- `modules/celilo-website/site/src/content/` — new `docs` collection + schema.
- `modules/celilo-website/site/src/pages/docs/` — index + `[...slug]` route (a
  `docs.astro` and `docs/network.astro` already exist; reconcile with the collection).
- Eight source docs removed from `design/`/`v2/`.
- No celilo backend/module runtime change; docs-only.
