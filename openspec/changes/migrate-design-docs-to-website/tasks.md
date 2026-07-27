## Status

**0% done (0/7 implementation tasks).** Archive candidate: **NO** (nothing implemented).
Evidence:
- No `docs` content collection — `modules/celilo-website/site/src/content/config.ts:24` exports only `{ blog, roadmap }`; no `src/content/docs/` dir exists.
- No `docs/[...slug].astro` route — `src/pages/docs/` contains only `network.astro`. (`src/pages/docs.astro` is a pre-existing hand-authored landing page, not the collection route.)
- All eight source docs still present in `reference/` (`reference/MODULE_DEVELOPMENT_GUIDE.md`, etc.); none migrated — grep for any target slug across `site/src` returns nothing.

**Capabilities touched:** `documentation-site`

## 1. Add the docs collection

- [ ] 1.1 Define a `docs` content collection in `modules/celilo-website/site/src/content/` with a schema (title, description, category, order) — not found; `content/config.ts:24` has only `blog`, `roadmap`
- [ ] 1.2 Add a `/docs` index page listing the docs with nav/grouping — not found (existing `pages/docs.astro` is a static landing page, not collection-driven)
- [ ] 1.3 Add a `docs/[...slug].astro` route (reconcile with the existing `docs.astro` / `docs/network.astro`) — not found; only `pages/docs/network.astro` exists

## 2. Migrate the eight docs

- [ ] 2.1 `MODULE_DEVELOPMENT_GUIDE` → `docs/module-development-guide` — not migrated; source still at `reference/MODULE_DEVELOPMENT_GUIDE.md`
- [ ] 2.2 `TEMPLATE_VARIABLE_SYNTAX` → `docs/template-variable-syntax` — not migrated; `reference/TEMPLATE_VARIABLE_SYNTAX.md`
- [ ] 2.3 `IDENTIFIER_NAMING_CONVENTIONS` → `docs/identifier-naming-conventions` — not migrated; `reference/IDENTIFIER_NAMING_CONVENTIONS.md`
- [ ] 2.4 `TESTING_STRATEGY` → `docs/testing-strategy` — not migrated; `reference/TESTING_STRATEGY.md`
- [ ] 2.5 `NETWORK_TEST_HARNESS` → `docs/e2e-test-harness` — not migrated; `reference/NETWORK_TEST_HARNESS.md`
- [ ] 2.6 `APP_CI_REFERENCE` → `docs/wiring-an-app-into-the-build-bus` — not migrated; `reference/APP_CI_REFERENCE.md`
- [ ] 2.7 `PROXMOX_VM_TEMPLATE` → `docs/proxmox-vm-templates` — not migrated; `reference/PROXMOX_VM_TEMPLATE.md`
- [ ] 2.8 `PRODUCT_REQUIREMENTS` → `docs/product-overview` — not migrated; `reference/PRODUCT_REQUIREMENTS.md`

## 3. Edit for a reader audience

- [ ] 3.1 Strip internal status headers, "related files", changelog/retrospective prose — not done (no migrated pages exist)
- [ ] 3.2 Fix stale cross-references; apply celilo terminology rules (zone roles, name the `internal` sense) — not done

## 4. Finish

- [ ] 4.1 `bun run build` the site succeeds; pages render with working nav — (manual/runtime — not verified here; blocked, nothing to build)
- [ ] 4.2 Remove the eight source markdown files from `reference/` — not done; all eight still present in `reference/`
