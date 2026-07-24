## 1. Add the docs collection

- [ ] 1.1 Define a `docs` content collection in `modules/celilo-website/site/src/content/` with a schema (title, description, category, order)
- [ ] 1.2 Add a `/docs` index page listing the docs with nav/grouping
- [ ] 1.3 Add a `docs/[...slug].astro` route (reconcile with the existing `docs.astro` / `docs/network.astro`)

## 2. Migrate the eight docs

- [ ] 2.1 `MODULE_DEVELOPMENT_GUIDE` → `docs/module-development-guide`
- [ ] 2.2 `TEMPLATE_VARIABLE_SYNTAX` → `docs/template-variable-syntax`
- [ ] 2.3 `IDENTIFIER_NAMING_CONVENTIONS` → `docs/identifier-naming-conventions`
- [ ] 2.4 `TESTING_STRATEGY` → `docs/testing-strategy`
- [ ] 2.5 `NETWORK_TEST_HARNESS` → `docs/e2e-test-harness`
- [ ] 2.6 `APP_CI_REFERENCE` → `docs/wiring-an-app-into-the-build-bus`
- [ ] 2.7 `PROXMOX_VM_TEMPLATE` → `docs/proxmox-vm-templates`
- [ ] 2.8 `PRODUCT_REQUIREMENTS` → `docs/product-overview`

## 3. Edit for a reader audience

- [ ] 3.1 Strip internal status headers, "related files", changelog/retrospective prose
- [ ] 3.2 Fix stale cross-references; apply celilo terminology rules (zone roles, name the `internal` sense)

## 4. Finish

- [ ] 4.1 `bun run build` the site succeeds; pages render with working nav
- [ ] 4.2 Remove the eight source markdown files from `design/`/`v2/`
