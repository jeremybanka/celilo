# GAS_TOWN_MAYOR — v2 Report-Out (celilo.computer /roadmap + /blog)

**Branch:** `v2-report-out`
**Mission:** ship two new sections of the celilo website (`www.celilo.computer`)
— a **/roadmap** page and a **/blog** — and package each as a reusable **skill**
so the operator can regenerate/extend them later. This file is the coordinating
brief for a Gastown fan-out: shared facts first, then self-contained agent
workstreams, then the open decisions the mayor must resolve.

Everything below the "Shared facts" line is enough context for a worker agent
that has NOT seen the design conversation. Read your workstream + the shared
facts; you should not need anything else.

---

## The two deliverables (operator's words, lightly structured)

### 1. `/roadmap` — where we've been, where we're going

- Linked from the front page (add to the nav in `Base.astro`).
- **Cards for every major completed effort** (~10–12 "version two completion"
  cards). Names proposed below — treat as a starting menu, not gospel.
- **A few cards for what we're doing now.**
- **A bunch of cards for what's coming up.**
- Card **order within a group is loose** — just keep related cards near each other.
- **A link to issues**, and **every issue pulled from Forgejo live** (see
  Decision 1 — this is the one real technical fork).

### 2. `/blog` — the celilo development blog

- A new section; also a skill.
- **First entry: the roadmap story** — where we are, where we're going, what
  we're up to. The narrative is already written up in `v2/V2_ROADMAP.md` on this
  branch (rewritten 2026-06-30) — mine it.
- **Author persona: "Chester Heartly."** An AI reporter *on the beat* — a
  knowledgeable influencer with an easy, readable style, who has been helping
  implement much of what the site describes.
  - **Identify openly as an AI.** Chester is honestly an AI reporter.
  - **Do NOT name the underlying model/vendor** (no "Claude", no "Anthropic").
    No name-branding on the site. (It's in the commit history for the curious;
    that's enough.)
  - Voice: easy, confident, a little wry; explains infra to smart non-experts;
    never breathless. Think a good developer-advocate column, not marketing.

---

## Shared facts — the celilo project (for agents new to it)

**What celilo is.** A home-lab / self-hosting orchestration system: you describe
modules (caddy, forgejo, authentik, dns, npm-cache…) and celilo generates and
deploys complete Terraform + Ansible projects, wiring modules together through a
**capability system** (modules declare what they *provide* and *require*; celilo
resolves the graph — no hardcoded IPs, no hand-templated YAML). Tech: TypeScript
+ Bun + tRPC + SQLite/Drizzle; IaC via Terraform + Ansible; CLI/TUI in Ink.

**Where the project is (2026-06-30).** The **v2 spine is built and in
production.** A real management server (`celilo-mgr`) controls the fleet; celilo
installs via `apt`, hosts its own source on a self-hosted Forgejo, and runs its
own CI on a self-hosted builder. The day-to-day work has shifted from *shipping
the plan* to *making it trustworthy* — a convergence/hardening phase. Full
narrative + the doc index: **`v2/V2_ROADMAP.md`** (this branch). Read it; it is
the primary source for both the cards and the blog post.

**The five active fronts (the "now").**
1. **DNS split-horizon / `natIp` correctness** — the dominant front. An early
   wrong turn (modules doing their own DNS-pinning via per-container
   `/etc/hosts`) is being unwound toward a proper source-based split-horizon
   resolver. Symptom it fixes: LAN devices couldn't reach celilo sites without a
   VPN. "It was DNS."
2. **e2e-confidence** — make the end-to-end suite an honest guarantee (assert
   from a least-privileged vantage, self-diagnosing waits, no ambient-red).
   Nightly may run long; the point is *reliability*. 4 heavy tests are currently
   quarantined, mostly builder-timing flakes.
3. **forgejo-builder hardening** — CI now runs on real, slower hardware; that
   surfaced honest bottlenecks (a literal 100 Mbit cable, slow disk).
4. **Migration-aftermath regressions** — the celilo-mgr cutover silently dropped
   *reactive* (event subscriptions) and *derived* (capability chains) state.
   Most fixes are built-but-not-yet-rolled-out; the gate is finishing the
   celilo-mgr rollout.
5. **`/ponytail` cleanup** — a "laziest-thing-that-works" code pass that deleted
   real cruft (1600+ lines across a couple PRs).

**Two active re-architecture initiatives (on their own branches, forward-looking):**
- **Unified Management** (`unified-mgmt`) — modules never hand-build SSH; remote
  work goes through typed primitives. ~done except the firewall.
- **API Communication** (`api-conversion`, Forgejo #278) — "celilo as a server":
  wrap the CLI behind an NDJSON-over-SSH protocol. Early slices.

**Forge / issues.** Canonical remote is the self-hosted Forgejo:
`https://git.celilo.computer/celilo/celilo`. Issues live there (numbered `#NNN`);
~100 open. Public REST API works unauthenticated (verified 200):
`https://git.celilo.computer/api/v1/repos/celilo/celilo/issues?state=open&limit=50`.

---

## The website (concrete build facts — verified)

- **Location:** `modules/celilo-website/site/` (an **Astro 5** project). The site
  *is itself a celilo module* — dogfooded.
- **Static build:** `astro build` → `dist/`. `astro.config.mjs` sets
  `site: 'https://celilo.computer'`, `trailingSlash: 'never'`,
  `build.format: 'directory'`. **There is no server at request time** — pages are
  static HTML. (This is why "live issues" = client-side fetch or build-time fetch;
  see Decision 1.)
- **Routing:** file-based in `src/pages/`. Existing pages: `index.astro`,
  `docs.astro`, `modules.astro`, `vision.astro`. **Add `roadmap.astro` and a
  `blog/` route.**
- **Layout:** `src/layouts/Base.astro` — owns the `<head>`, the **theme system**
  (dark default + light, via CSS variables like `--bg`, `--surface`, `--border`,
  `--text`, `--muted`, `--accent`, `--accent-light`, `--green`, `--font-mono`,
  `--font-sans`, `--max-w`), and the **nav** (hardcoded `<ul class="nav-links">`
  with docs / modules / vision / github / theme-toggle). **Nav links for
  /roadmap and /blog go here.** Each nav item is an `<a>` with a 24×24 stroke
  `<svg>` icon — match that pattern.
- **Card styling precedent:** the `.feature` card on `index.astro` (surface bg,
  `1px solid var(--border)`, `border-radius: 12px`, `padding: 1.75rem`,
  `:hover { border-color: var(--accent) }`) and the `.features` grid
  (`repeat(auto-fit, minmax(18rem, 1fr))`, `gap: 1.5rem`). **Reuse this vocabulary
  for roadmap cards.** Respect `prefers-reduced-motion` and both themes.
- **Deps:** `astro@^5`, `@celilo/visualizer` (workspace), `simple-icons` (dev).
  No content-collections config yet — a blog can add one, or use `pages/blog/*`.
- **⚠️ Rebuild gate:** any change under `modules/celilo-website/site/` requires
  `cele2e build-infra` before it shows up in e2e (the website-sim image COPYs the
  built `dist/`). Not needed just to commit — needed before e2e-testing the site.
- **Deploy path to prod:** the website ships as a module; getting it live is a
  publish → deploy of `celilo-website`, not part of this branch's job. Flag for
  the operator; don't attempt a prod deploy from a worker agent.

---

## Proposed card menu (names — the operator will trim/rename)

Cards carry: a **title**, a one-line **hook**, an optional **status chip**
(shipped / in-progress / upcoming), and optionally a **linked doc** (`v2/*.md`)
and **issue filter** (a Forgejo label/query). Group = COMPLETED / NOW / UPCOMING.

### COMPLETED — "v2 completion" cards (pick ~10–12)
1. **The Publish Pipeline** — `bun run publish` grew into a real plan/execute CLI
   (changesets, dry-run, stale-detection). *(PUBLILO_CLI)*
2. **Management as a Module** — celilo now manages *itself*; the control plane is
   just another celilo module. *(MANAGEMENT_AS_NETAPP)*
3. **Backup & Restore** — a self-describing, encrypted backup envelope and a
   one-command `celilo restore`. *(SYSTEM_BACKUP_TERRAFORM_STATE)*
4. **The Great Migration** — the fleet moved off a dev laptop onto a real
   management server (celilo-mgr), live, 7/7. *(CELILO_MGMT_MIGRATION)*
5. **`apt install celilo`** — a signed Debian package and apt repo; the canonical
   production install path. *(CELILO_APT_PACKAGE)*
6. **One-Command Bootstrap** — `apt install celilo-bootstrap` self-deploys a
   working management box, zero prompts. *(CELILO_BOOTSTRAP_VIRTUAL_PACKAGE)*
7. **Progressive Zone Disclosure** — celilo stopped guessing your network; it
   discovers zones as a firewall reveals them. *(NETWORK_CONFIG_TO_FIREWALL)*
8. **Event-Driven Hooks** — modules react to fleet events by running their own
   hooks, fault-isolated. *(EVENT_DRIVEN_HOOK_SUBSCRIPTIONS)*
9. **Base-Module Aspects** — per-zone fleet configuration by module composition
   (e.g. every box in a zone gets the internal resolver). *(CELILO_BASE)*
10. **Self-Hosted Forge** — celilo's source code now lives on celilo's own
    Forgejo. We host our own code. *(CI_PIPELINE Phase 3)*
11. **Self-Hosted CI** — a celilo-deployed runner + builder VM; every PR tests
    itself. *(FORGEJO_RUNNER)*
12. **The Build Bus** — merge to the forge, and the fleet upgrades itself via a
    registry poll. *(BUILD_BUS Phases 1–3)*
13. **Systems, Not Machines** — a module relates to any number of deployed
    systems; the old `target_ip` is gone. *(MODULE_SYSTEMS_ADDRESSING)*
14. **The npm Cache** — a self-hosted read-through npm proxy. *(NPM_CACHE_NODE
    Phase 1)*

### NOW — what we're doing (a few)
- **It Was DNS** — untangling split-horizon and the firewall `natIp` so LAN
  devices reach celilo sites without a VPN. *(INTERNAL_DNS_* set)*
- **Honest Tests** — the e2e-confidence push; a suite that can't lie.
- **Builder Hardening** — making self-hosted CI reliable on real hardware.
- **Finishing the Migration** — closing the reactive/derived-state gaps the
  cutover exposed.
- **Unified Management** — modules stop hand-writing SSH. *(branch)*
- **Celilo as a Server** — a typed API the CLI, MCP, and e2e all speak.
  *(branch, #278)*
- **The Ponytail Pass** — deleting what we don't need. *(optional, fun)*

### UPCOMING — what's next (a bunch)
- **CI Publish Workflow** *(CI_PIPELINE 4)* · **Automated `.deb` Publishing**
  *(CELILO_APT 5)* · **The Reference App** (lunacycle CD demo, #210) ·
  **npm: Write-Through Publish** *(NPM_CACHE 3)* · **npm: Security Scanner**
  *(NPM_CACHE 2)* · **`npm_registry` Capability** *(NPM_CACHE 4)* ·
  **Proxmox Capacity & Lifecycle** (safe resize, node cordon, LXC migration,
  #201/#204/#227/#228) · **Module Versioning** (#218) · **Modules Ship Their
  e2e Fixtures** *(MODULES_SHIP_E2E_FIXTURES)* · **e2e Static Check** ·
  **Scheduled Backups** (#162) · **celilo-bot Service Account** (#192) ·
  **Vantage-Point Network Assertions** (#186) · **Fleet Drift Detection** (#182).

---

## Open decisions the mayor must resolve BEFORE fan-out

**Decision 1 — how "live" are the issues? (the one real technical fork.)**
The site is a static Astro build, so there are two honest options:
- **(a) Build-time fetch** — Astro fetches the Forgejo issues API during
  `astro build` and bakes them into the page. Guaranteed to work (no CORS), but
  only as fresh as the last deploy. **Recommended default** — reliable, and the
  site redeploys often.
- **(b) Client-side fetch** — the browser calls the Forgejo API on page load =
  truly live, updates without redeploy. **Requires CORS enabled on the Forgejo
  instance** (`[cors] ENABLED = true` for the site origin) — it is NOT on by
  default and a HEAD check showed no `Access-Control-Allow-Origin`. To honor the
  operator's "live" ask, enable CORS on the `forgejo` module (a config change +
  redeploy) — that's a separate, operator-authorized task.
- **Suggested resolution:** build option (a) first (always works), structure the
  fetch so flipping to (b) is a one-file change, and open a task to enable
  Forgejo CORS so the page can go truly live. Don't block the whole effort on
  CORS.

**Decision 2 — what does "as a skill" mean?** Interpretation: each section gets a
companion **Claude Code skill** (`.claude/skills/roadmap/SKILL.md`,
`.claude/skills/blog/SKILL.md`) so the operator can later run `/roadmap` (add or
re-sync cards, refresh the issue mapping) and `/blog` (draft a new Chester
Heartly entry). The website routes are the artifact; the skills are the
maintenance surface. Confirm this is the intended split.

**Decision 3 — blog storage.** Astro content collection (`src/content/blog/*.md`
+ a collection schema) vs. plain `src/pages/blog/*.astro`. Recommend a **content
collection** (typed frontmatter: title, date, author, summary) — lazy-right for a
growing post list and gives a clean index page for free.

**Decision 4 — issue presentation.** A single "All issues →" link to Forgejo is
the floor. Nicer: each card can carry a Forgejo **label** filter (we already use
`category:*` and `severity:*` labels, plus `e2e-confidence`) so a card links to
*its* issues. Decide how much per-card wiring is worth it vs. one global list.

---

## Proposed Gastown workstreams (fan-out)

Designed so A lands first (foundation), then B–E run in parallel, then F.
Each is self-contained; acceptance is checkable.

- **A · Scaffold & nav (foundation, do first).** Add `roadmap.astro` +
  `blog/index.astro` routes; add `/roadmap` and `/blog` nav links to
  `Base.astro` (match the existing `<a>`+svg pattern, both themes); extract a
  reusable **`Card.astro`** component + card-grid CSS from the `.feature`
  precedent. Acceptance: `astro build` succeeds; nav shows both links; a
  placeholder card renders in dark + light.
- **B · Roadmap card content.** Author the card dataset (COMPLETED / NOW /
  UPCOMING) as structured data (`src/data/roadmap.ts` or frontmatter) from the
  menu above + `v2/V2_ROADMAP.md`; render three grouped sections on
  `roadmap.astro` using `Card.astro`. Acceptance: ~10–12 completed, a few now, a
  bunch upcoming; status chips; correct grouping.
- **C · Live Forgejo issues.** Implement Decision 1(a) with a clean seam to (b):
  a fetch helper hitting
  `/api/v1/repos/celilo/celilo/issues?state=open` (handle paging, `state`,
  labels; exclude PRs — the endpoint mixes them, filter `pull_request == null`),
  plus empty/error states and an "All issues →" link. Acceptance: roadmap page
  lists current open issues with links; degrades gracefully if the API is
  unreachable at build.
- **D · Blog infrastructure.** Per Decision 3: content collection + schema, a
  post layout with a **Chester Heartly** byline (AI-reporter tagline, no
  model/vendor name), and `blog/index.astro` listing posts newest-first.
  Acceptance: a sample post renders with byline/date; index lists it; builds
  clean.
- **E · First post — the roadmap story (Chester Heartly).** Write it from
  `v2/V2_ROADMAP.md`: where we've been (the v2 spine shipped), where we are (the
  five fronts, honestly — including "it was DNS" and the quarantined tests), and
  where we're going (the upcoming cards + the two branch initiatives). Voice per
  the persona spec. Acceptance: reads as an easy, credible dev-blog column;
  self-identifies as an AI reporter; names no vendor/model.
- **F · The two skills.** Per Decision 2: `roadmap` and `blog` SKILL.md files so
  the operator can regenerate cards / draft posts later. Acceptance: each skill
  documents its inputs, the files it edits, and how it re-syncs issues / adds a
  post.

---

## Guardrails for every worker agent

- **Match the house style.** Reuse `Base.astro`'s CSS variables and the
  `.feature` card vocabulary; support **dark + light**; respect
  `prefers-reduced-motion`. Don't add a CSS framework or a new font.
- **Ponytail.** Laziest thing that works: no build step the static site doesn't
  need, no client JS where build-time data suffices, no dependency a few lines
  replace. `simple-icons` is already available for brand marks.
- **No secrets, no prod deploys.** Worker agents build and `astro build`-verify
  only. Publishing/deploying `celilo-website` to prod, and enabling Forgejo CORS,
  are operator-authorized steps outside the fan-out.
- **Rebuild gate.** Remind the operator that site changes need
  `cele2e build-infra` before e2e picks them up.
- **Truth in the blog.** Chester is honest — including about the messy parts
  (the DNS wrong-turn, the quarantined tests, the stalled rollout). No spin.

---

## Reporter's Notes — raw material for Chester (workstream E)

*Filed from the beat. This is the color the roadmap doc is too formal to carry —
the story beats, the honest bits, the human details. Use what serves the post;
none of it is spin. Everything here is grounded in this branch's docs + the
Forgejo tracker, not invented.*

**The arc of the post.** This is a "we grew up" story. v2 started as a
six-doc, four-wave feature plan in May. By late June the plan was *done* — and
the interesting part is what "done" exposed. The honest headline isn't "we
shipped everything"; it's "we shipped the skeleton, turned it on in production,
and spent the next month discovering what production actually demands." That's a
better story than a victory lap, and it's true.

**The moment it got real: The Great Migration (2026-05-31).** For most of its
life celilo ran off a dev laptop ("turnip") that happened to hold real fleet
state. The cutover moved control to a real server (celilo-mgr): back up turnip →
`apt install celilo-bootstrap` a fresh box → `restore --force`. The fleet
reconciled 7/7 under the new server. This is the single most quotable beat — the
project stopped being "a laptop with opinions" and became infrastructure. It
also immediately drew blood: the migration shook out ~45 issues.

**The best honest beat: "it was DNS."** Lead with it or save it for the twist,
but tell it. The developer had a wrong mental model of split-horizon DNS and went
down a blind alley — individual modules pinning their own DNS via per-container
`/etc/hosts` edits. His own words: *"It was terrible."* The symptom users would
feel: LAN devices couldn't reach any celilo-hosted site without a VPN, because
services were registering the *wrong* IP (their zone-side/DMZ address, or the raw
container IP) instead of the firewall's `natIp`. The fix is architectural — a
proper source-based split-horizon resolver (the whole `INTERNAL_DNS_*` doc set)
— and it's the biggest live front right now. The classic sysadmin koan writes
the caption: *"It's not DNS. There's no way it's DNS. It was DNS."* This is the
emotional center of the post: a real engineer admitting a real wrong turn, and
the system being redesigned to make that class of mistake impossible.

**The tests-that-can't-lie subplot (e2e-confidence).** The e2e suite is a
*faithful internet simulation* — public DNS, a recursive resolver, ISP + customer
firewalls, private zones, a real ACME server issuing certs. The rule the team
lives by: never "cheat" a test green (no pointing public DNS at private IPs, no
`/etc/hosts` bypasses, no skipping TLS). Because a cheated test is a placebo. The
current push is making the suite *self-diagnosing and honest* — assert from a
least-privileged LAN vantage (not the privileged management box, which can reach
things a real user can't), self-explaining timeouts, no ambient-red. The
developer's line, worth paraphrasing: *"Our e2e tests are our most iron
guarantee of product quality."* Which is exactly why the next beat stings.

**The four quarantined tests (don't hide this).** Four heavy full-stack tests are
currently skipped in CI, and the developer is honest that it *makes him nervous*.
The tell: three of the four fail the same way — timing flakes on genuinely slower,
real hardware, not logic bugs. Which sets up the next subplot.

**CI moved onto real, humble hardware — and the hardware talked back.** celilo
now runs its own CI on a self-hosted "forgejo-builder." Running the suite on a
slower box was a deliberate stress test, and it surfaced beautifully mundane
truths: one bottleneck turned out to be *a literal 100 Mbit network cable* linked
at the wrong speed (not the disk everyone suspected); another was a rotational
disk choking on an install's fsync storm. Great, grounding detail — the
glamourless physical layer poking through the abstraction. The developer's
stance: *"I don't care how long the nightly takes. I want it reliable."*
Reliability over speed — a mature-infra value worth stating.

**The migration's quiet lesson: "looks done, isn't."** The scariest bug class the
cutover exposed wasn't a crash — it was silence. The migration copied all the
*data* perfectly (modules, config, routes, secrets) but silently dropped the
*reactive* layer: the event subscriptions that wire modules together, and the
*derived* capability data one module computes from another. Everything looked
migrated; nothing reacted. A website deploy would "succeed" while its TLS cert
never got issued, because the event that tells the web server to reconcile had no
listener. The lesson — a migration that drops the reactive layer *without a peep*
is the dangerous kind of done — is a genuinely useful thing to teach readers.
Most of these fixes are already *built*; they're just waiting on finishing the
production rollout. Good tension to end an "in-progress" section on.

**The lazy-genius cleanup (ponytail).** Worth a light, fun aside: the team runs a
"ponytail" discipline — a senior-dev reflex that the best code is code you never
write, and the laziest solution that actually works is usually the right one. A
couple of cleanup passes deleted ~1600 lines of cruft. It's a nice palate
cleanser between heavier beats and signals a healthy engineering culture.

**Where it's heading (the forward look).** Two re-architectures are in flight that
tell you where celilo's ambition is going: **Unified Management** (modules stop
hand-writing SSH; all remote work flows through a small set of typed, testable
primitives — "SSH lives in exactly one place now") and **Celilo as a Server** (a
real typed API that the CLI, the tooling, and the tests all speak, instead of
shelling commands over SSH). Plus the self-service future the build-bus points
at: *merge a change, and the fleet upgrades itself.* End on that — the through
-line of the whole v2 story is celilo increasingly running, testing, hosting, and
upgrading *itself*. It hosts its own source now. It runs its own CI. The website
this post lives on is itself a celilo module. That's the note to land on:
dogfooding all the way down.

**Chester's own angle (the meta-honest bit).** Chester has been *in the room* for
much of this — an AI reporter who also helped implement the work being covered.
Lean into that as a credibility source, not a gimmick: "I watched this break and
get fixed" is a fair thing for this narrator to say. Just stay honest about being
an AI, and skip the vendor/model name.

**A few concrete, quotable specifics** (accurate as of this branch):
- ~100 open issues on the self-hosted Forgejo; the v2 feature spine is shipped.
- celilo installs via `apt`, bootstraps a management box in one command, hosts
  its own source, and runs its own CI — all celilo modules.
- The capability system is the quiet hero: modules declare what they provide /
  require, and celilo wires them — no hardcoded IPs, no hand-templated YAML.
- The single highest-leverage next move is unglamorous: finish the celilo-mgr
  rollout so the built-but-unshipped reactive-layer fixes go live. Real infra
  work is often "ship the thing you already fixed," not "invent something new."

## What's already on this branch

- `v2/V2_ROADMAP.md` — rewritten 2026-06-30 (header refreshed; the ~13 previously
  un-indexed docs added — the whole `INTERNAL_DNS_*`/addressing set and the two
  branch initiatives; stale "pending/next" sections replaced with the five
  fronts + an honest "didn't ship" list). **Primary source for cards + post.**
- This file (`GAS_TOWN_MAYOR.md`).
