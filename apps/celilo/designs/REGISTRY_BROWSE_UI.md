# Registry Browse UI

## Context

`https://celilo.computer/registry/` currently returns a hard 404. The
registry server (`packages/registry-server`) only handles the
machine-readable Cargo sparse protocol — `/api/v1/modules`,
`/api/v1/modules/{name}`, `/index/{name}`, etc. — and the publish/yank
mutation endpoints. There's no human-facing surface.

This is a poor first impression for anyone who clicks through to the
registry from search, docs, or curiosity. They land on a 404 and learn
nothing about what Celilo is or what to do next. We want a friendly
landing surface and a way to browse the modules already in the
registry, without rebuilding what we already have.

The existing `GET /api/v1/modules?q=…&per_page=…` endpoint returns
`{ modules: [{name, max_version, description, total_downloads}], total }`
— enough to drive a browse page with no server changes for v1.
`total_downloads` is currently hardcoded to `0`; populating it is a
modest follow-up.

## User's Vision

> "At the root of the celilo-repository (i.e. https://celilo.computer/registry),
> we currently just hard 404. Can we put some helpful pretty text there to
> tell people what to do? Might even be nice if it had a decently little
> interactive search tool so people could search for packages, see package
> data. Who published it, how many downloads there are. Maybe even a rating
> system?"

Concrete reading:

- A landing page at `/registry/` (or close to it) explaining what the
  registry is, with a one-line install snippet and a clear path to
  browsing modules.
- A search/browse experience showing the known modules, basic
  metadata, and a per-module detail page.
- Eventually richer signals: publisher, downloads, ratings.
- We hold back on ratings for v1 — meaningful design work and
  ongoing moderation cost. Revisit when the registry has > ~50
  modules or a clear use case emerges.

## Design Decisions

### D1. Browse UI lives in the celilo-website Astro site

The website module already has:

- An Astro build pipeline producing `dist/` consumed by Caddy.
- A design system (the same one rendering the home page, docs,
  vision pages).
- A theme toggle, fonts, layout primitives.
- A stub `/modules/` page in `dist/` from earlier work.

Re-using all of that is much cheaper than reimplementing inside
`registry-server` and gives us better UX. The browse UI fetches the
registry's JSON API client-side from the same origin
(`celilo.computer/registry/api/v1/...`) — no CORS dance.

The registry server stays lean: machine-readable JSON, plus the
landing page (D2). It does not own the browse UX.

### D2. Landing page is a polite 301 served by the registry server

`https://celilo.computer/registry/` is the obvious URL for a person
who heard "celilo registry" and typed it. We don't want to maintain
two parallel UX surfaces (registry server + Astro site), so the
registry simply **redirects** to the website's `/modules/` page —
which already has the design system, theme, fonts, and layout the
rest of celilo.computer uses.

To handle both interactive and non-interactive clients gracefully,
the response is a **polite 301**: status code `301 Moved Permanently`
with `Location: https://celilo.computer/modules/`, plus a minimal
HTML body. Browsers follow the redirect immediately. Clients that
don't follow redirects by default (`curl` without `-L`, naive bots,
bare-bones HTTP libraries) see the body — which contains the
install one-liner, a link to `/modules/`, and a link to API docs.
Single endpoint, no Astro dep on the registry side.

Implementation: a new route `GET <PATH_PREFIX>/` (and `/index.html`)
returning the 301 + body. The body is ~30 lines of hand-written
HTML+CSS inlined into the response; no asset pipeline, no
client-side JS, no framework dep. Ships inside the registry binary
at compile time.

### D3. Browse UI fetches via existing `/api/v1/modules` and `/api/v1/modules/{name}`

No server schema changes are needed for the browse UX shape itself —
the list page hits the search endpoint with optional `?q=`, the
detail page hits the per-module endpoint. The API contract holds.

What *does* need a server change is the **description plumbing**.
Every module's `manifest.yml` already declares a `description` field,
but the registry's publish path doesn't currently capture it into
storage, so the search endpoint returns `description: ""` for
non-bootstrap modules. Without descriptions, the browse list is a
column of bare names — meaningfully worse UX than with them. So
description capture lands in **Phase 2** alongside the browse UI,
not as a deferred follow-up. See Phase 2 step 0.

Other current API limitations are deferred to Phase 3:

- `total_downloads` is hardcoded `0`.
- No publisher info surfaced.

### D4. Phase 3: track real download counts (publisher deferred)

One narrow server change after the browse UI ships:

1. Increment a per-module download counter on every successful
   `GET /api/v1/modules/{name}/{ver}/download`. Persist in the
   existing storage layer (separate file per module, single
   integer body — atomic-ish; a lost increment under contention
   is acceptable for a low-traffic registry). Expose via the
   search endpoint's `total_downloads` field instead of the
   hardcoded 0. Count liberally — every successful tarball GET,
   no User-Agent filtering. Document the caveat that crawler/CI
   traffic inflates the number.

The list page also gains a sort control: alphabetical (default)
vs. most-downloaded.

**Publisher field deferred to D5.** An earlier draft of this doc
said "auth tokens already have an associated name/owner" — that
was incorrect. The `TokenAuth` class is a flat set of hashed
tokens with no identity model. Adding name → token mapping is
possible (env var format change) but it's not *real* identity —
just a self-declared label per token. The honest path is to wait
for the Authentik integration in D5, where logged-in users
publish on behalf of themselves and the registry has actual
identity to show. Until then: no publisher field.

### D5. Deferred: ratings + identity model

Not in scope for any phase of this design. Ratings require a real
identity story and we don't have one yet.

The plan is to **integrate with Authentik** when we tackle this —
the same identity provider Celilo uses elsewhere — rather than
spinning up a parallel auth model just for the registry. That
gives us:

- Logged-in users for ratings, comments, "owned by me" views.
- A path for richer publisher display (the publisher field added
  in Phase 3 becomes a link to the user's profile rather than a
  bare token name).
- Shared session / SSO with the rest of the celilo.computer
  surface (docs gating, admin pages, etc.) when those exist.

Reopening the design when the registry crosses a population
threshold (~50 modules) or when a concrete use case appears
(e.g. multiple modules competing for the same capability and
operators want signal on which to pick). Until then: no ratings,
no comments, no user accounts.

## Implementation Plan

### Phase 1 — Landing page (1–2 hours)

1. **`packages/registry-server/src/landing.ts`** — exports a constant
   `LANDING_HTML` containing the static HTML for `GET /` /
   `GET /index.html`. Inline CSS for portability (no asset pipeline
   in the registry server). Content:
   - Title + tagline.
   - "What is this?" paragraph.
   - Install one-liner in a `<pre>`: `curl -fsSL https://celilo.computer/install.sh | bash`.
   - "Browse modules →" link to `https://celilo.computer/modules/`.
   - "API docs →" link (or inline mini-docs) for tool authors.
2. **`packages/registry-server/src/server.ts`** — add route handling:
   - `GET <pathPrefix>/` → 200 with `LANDING_HTML`, `Content-Type: text/html`.
   - `GET <pathPrefix>/index.html` → same.
   - Existing `notFound()` stays the default for unknown paths.
3. **Test** in `packages/registry-server/src/server.test.ts` (or
   wherever the existing tests live) — assert 200 + HTML content
   type + presence of the "Browse modules" link.

Phase 1 alone removes the hard 404 and gives any human who hits the
URL a workable next step.

### Phase 2 — Browse UI in the website (½–1 day)

0. **`packages/registry-server/src/server.ts` + storage layer** —
   capture `description` from `manifest.yml` at publish time and
   surface it in the search endpoint's response. This is the fix
   for the empty-description issue called out in D3. Two
   sub-tasks:
   - Publish path reads the manifest from the uploaded tarball,
     extracts the `description` field, persists it next to the
     existing per-module storage record. Idempotent on re-publish
     (latest description wins).
   - Search endpoint returns the stored description instead of
     the hardcoded empty string. Existing API consumers see no
     breaking change — the field name is the same, the value is
     just non-empty now.
   - Republish all currently-bootstrapped modules so the storage
     catches up. Trivial: the publish flow we already have, run
     once per module from the workspace.

1. **`modules/celilo-website/site/src/pages/modules/index.astro`** —
   list page. Server-rendered (no client interactivity required for
   the initial render): fetches the module list at build time via a
   `getStaticPaths`/`getStaticProps`-style hook against the
   in-monorepo registry, so the static dist already contains a
   useful list when no JS runs.
2. **Client-side search**: a small `<script>` block on the list page
   that filters the (already-rendered) DOM by query text, plus a
   "Refresh" button that hits `/registry/api/v1/modules?q=...` for
   live results when the build-time data is stale. Vanilla JS;
   keep it < 100 lines.
3. **`modules/celilo-website/site/src/pages/modules/view.astro`** —
   per-module detail page at `/modules/view?name=<module>`. Reads
   the module name from the query string, fetches
   `/registry/api/v1/modules/{name}` client-side, renders. The
   query-string approach (rather than a dynamic `/modules/[name]/`
   route with `getStaticPaths`) keeps the page fully static — no
   build-time data dependency on a running registry, which matters
   because the celilo-website's `bun run build` runs at module-
   package time, before any registry is up. Shows:
   - Name, description (when populated).
   - Install command with copy-to-clipboard.
   - Versions list (newest first; latest non-yanked tagged; yanked
     ones struck through).
   - (v3) Capabilities, source link, publisher — once those land
     in the metadata response.
4. **Style**: reuse the existing site primitives — same nav, footer,
   theme toggle, typography.

The list page degrades gracefully when JS is off (server-rendered
HTML works), the detail pages are static HTML.

### Phase 3 — Server-side polish (~½ day)

1. **Download counter** in `registry-server`. Increment on download,
   persist alongside module metadata, expose via the search endpoint.
2. **Publisher field** in the per-module metadata response, sourced
   from the publish-time auth-token identity.
3. **List sort options** in the website's list page: alphabetical
   (default), most-downloaded (when downloads land).

## Testing Strategy

- **Phase 1 — landing page**: a unit test in the registry-server
  package that hits `GET /` (with `PATH_PREFIX` configured) and
  asserts on Content-Type and a substring match of the "Browse
  modules" link. Trivial.
- **Phase 2 — browse UI**: Astro pages can be tested with the same
  pattern as the existing celilo-website pages — render to HTML,
  assert on key strings. The interactive search is a thin layer
  over the API; if the API contract holds, the UI works. We can
  add a Playwright test at the e2e layer if the iteration justifies
  it (probably not for v1).
- **Phase 3 — server changes**: existing `server.test.ts` extended
  with a "download increments counter" test and a "search returns
  publisher" test.

No e2e harness changes needed for any of it. The existing
`packages/e2e/tests/install-sh.test.ts` already verifies the
install path; adding a follow-up "browse the registry from a
fresh container" test could be a nice future scope but isn't
required for this work.

## Critical Files

**New:**

- `apps/celilo/designs/REGISTRY_BROWSE_UI.md` (this doc)
- `packages/registry-server/src/landing.ts`
- `modules/celilo-website/site/src/pages/modules/index.astro` (replaces stub)
- `modules/celilo-website/site/src/pages/modules/[name].astro`

**Modified:**

- `packages/registry-server/src/server.ts` (route handling for `/`, `/index.html`)
- `packages/registry-server/src/server.test.ts` (or whichever test file the
  package uses) — landing-page route test

**Reference (read-only):**

- `packages/registry-server/src/server.ts` — existing routes, especially
  `GET /api/v1/modules` (search) and `GET /api/v1/modules/{name}` (detail)
- `modules/celilo-website/site/src/pages/index.astro` — page primitives
  to mirror in the modules pages

