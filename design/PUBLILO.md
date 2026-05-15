
⏺ A tour of celilo, the publish pipeline, and the npm-consumer problem

  1. The cast of characters

  There are five npm packages that live in this monorepo and ship to the public npm registry:

  ┌──────────────────────┬───────────────────────┬──────────────────────────────────────────────────────────────────────────────────────────────────────────┐
  │       Package        │         Path          │                                            What it gives you                                             │
  ├──────────────────────┼───────────────────────┼──────────────────────────────────────────────────────────────────────────────────────────────────────────┤
  │ @celilo/cli-display  │ packages/cli-display  │ UI helpers (the fuel-gauge, table renderers). Leaf dep.                                                  │
  ├──────────────────────┼───────────────────────┼──────────────────────────────────────────────────────────────────────────────────────────────────────────┤
  │ @celilo/capabilities │ packages/capabilities │ Shared types for capability declarations (cross-module data contracts). Leaf dep.                        │
  ├──────────────────────┼───────────────────────┼──────────────────────────────────────────────────────────────────────────────────────────────────────────┤
  │ @celilo/event-bus    │ packages/event-bus    │ SQLite-backed pub/sub. Used by daemon + CLI. Leaf dep.                                                   │
  ├──────────────────────┼───────────────────────┼──────────────────────────────────────────────────────────────────────────────────────────────────────────┤
  │ @celilo/cli          │ apps/celilo           │ The celilo binary — system init, module import, deploy, etc. Depends on the three above.                 │
  ├──────────────────────┼───────────────────────┼──────────────────────────────────────────────────────────────────────────────────────────────────────────┤
  │ @celilo/e2e          │ packages/e2e          │ The cele2e binary + Docker test infrastructure (simulated internet). Depends on cli-display + event-bus. │
  └──────────────────────┴───────────────────────┴──────────────────────────────────────────────────────────────────────────────────────────────────────────┘

  There are also module sources under modules/ (homebridge, caddy, namecheap, dns-external, celilo-website, celilo-registry, etc.). These aren't npm packages — they're
  packaged as .netapp archives and shipped to a different registry: https://celilo.computer/registry.

  So there are two registries in play:
  - npm (registry.npmjs.org) — ships TypeScript packages (the @celilo/* workspace). Versioned semver.
  - celilo.computer — ships modules (homebridge.netapp, caddy.netapp, …). Versioned with a +N revision suffix per release.

I want to host my own npm registry as a module. i want it to be high-security and peer-to-peer. please forgive the profanity: fuck npm. no more centralized registries. that's garbage. fuck that. Host your own npm. you have npm now. pnpm and bun let you define your own registry servers. Super easy. add an .npmrc file or some shit. You go to your own repository FIRST. And you just act as a passthrough for npmjs.com. BUT, you cache all the things you passthrough, and you SCAN that shit for alerts. Maybe you have an AI agent scan through your fucken repository for you every night and match that up against any supply-chain attacks that have been made, and if it SERVED that to you, guess what, it isolates it ITSELF and it sends you a MESSAGE. how about that? And how about, if YOU get good at doing that, maybe better than me, then maybe I trust YOU more than npmjs.org, and so I'm using you as a proxy instead of npmjs. that's way more secure. And maybe I'm adding a little value too in checking security or adding caching, and so Moira trusts me more than you and starts using me as her pass-through. soon it's all decentralized NPM. This is what everyone should do on their home-labs. 

please save this as a follow-up design: NPM_CACHE_NODE.md. that might affect this conversation a little if we had that.

  There are also two binaries that get installed globally on operator machines:
  - celilo — provided by @celilo/cli. Run on management machines to deploy modules.
  - cele2e — provided by @celilo/e2e. Run anywhere to spin up a simulated internet and exercise tests against it.

  The install.sh at modules/celilo-website/site/public/install.sh is the single bootstrap entrypoint. New machines (yours, lunacycle's, anyone's) start with:

  curl -fsSL https://celilo.computer/install.sh | bash

  which does exactly one thing: `bun add -g @celilo/cli @celilo/event-bus @celilo/e2e`. That installs the binaries from npm. After that, the machine celilo system inits and
  starts pulling modules from celilo.computer.

  The machines in your world right now:
  - `turnip`— your existing management box. Runs celilo to deploy modules onto other machines.
  - `celilo-mgmt`— the new machine you're deploying to. Same role as `celilo-mgmt` but fresh.
  - `briq` - my firewall
  - `beso` - my nas
  - Various downstream LXCs / VPSes that celilo deploys to (homebridge runs on one, caddy on another, etc.).

  And the external consumers that depend on your npm packages:
  - ~/hobby/lunacycle — a webapp project. Uses bunx @celilo/cli to package itself as a .netapp, and cele2e to run its e2e tests inside the simulated internet.

  2. The publish pipeline — what bun run publish actually does

  The driver is `scripts/publish.ts` (~1300 lines). One command, four phases:

You know, publishing is a major big deal. I think we should have `publilo` which is the celilo publishing command. `publilo` lets you publish your stuff. To your own npm server, to the public registry, to your own local global system, to your production servers (to the celilo registry). It checks whatever environment you're currently in and what npm packages you've taken responsibility for are hosting. Perhaps this is also a design area we could pursue. Any time a script has gotten this large, it seems like it's time for it to graduate to full CLI command with command-line completions. It could be part of `@celilo/cli` probably, yeah? I think I'd like to get changesets involved here too.

  Phase 0 — Preflight. Three things must be true before anything ships:
  1. Working tree clean (no uncommitted changes that would otherwise be lost).
  2. No workspace stale-version: if a package's source files changed since the last package.json version bump and that version is already on npm, the publish would silently
   no-op. Hard fail with the bump command.
  3. No module stale-manifest: if a module's source files changed since the last manifest.yml revision touch, the registry would publish stale code under an unchanged
  version. Auto-fixable via --release-touch (which appends # released: <ISO timestamp> markers and prompts you to commit). The recent 2484447 commit made plain bun run
  publish offer to do this inline.

I love all the staleness checks. it seems that changesets might also help us do this. Would it make sense to use changesets or to just duplicate most of its functionality for `publilo`

  Phase 1 — Publish workspace packages to npm. In dep order: cli-display → capabilities → event-bus → cli → e2e. For each one:
  - Skip if npm view <pkg>@<version> says it's already on npm.
  - Per-package pre-publish hooks. The @celilo/e2e one is where all the recent action has been (more in §3).

We should probably have the practice of publishing `_alpha-<number>` or whatever as we're developing. We should only ever really publish a non-alpha release after all e2e tests are known working. 
  
  - Rewrite workspace:^ → ^X.Y.Z in package.json (bun's own rewrite has historically been unreliable; see the rationale in rewriteWorkspaceDeps).

good

  - Dry-run bun publish --dry-run, confirm with operator (-y skips), then bun publish --access public.

cool.
  
  - Verify post-publish that npm sees the rewritten pins. If any rewrite was dropped, fail loudly.

great.

  - Restore the original package.json so workspace:^ stays in source.

got it.

  Phase 2 — Bump consumer pins. Walk every package.json in infra/ AND in any path listed in .env's EXTERNAL_PROJECT_PATHS (yours has ~/hobby/lunacycle), update @celilo/*
  deps to the just-published versions while preserving the original operator (^, ~, exact). Skip workspace:* specs — those belong to the publisher.

nice

  Phase 3 — Update bun's global install. This is the phase we just sharpened. Read ~/.bun/install/global/package.json, find any managed packages there, and for each:
  - If we just published it this run → bun add -g <pkg>@<exact-version> (force-pin to the just-published version, sidestepping any narrow constraint).
  - Otherwise → bun update -g <pkg> (refresh against npm latest).
  - Read node_modules/@celilo/<pkg>/package.json before and after, print the actual version delta (0.7.10 → 0.7.13 or unchanged at 0.7.13).
  - If we just published X@Y and the global ended up on anything other than Y after the upgrade, process.exit(1) with the literal bun add -g <pkg>@<version> fix command. No
   more silent stale-global.

Great!

  Phase 4 — Publish modules to celilo.computer. For each module dir, build its .netapp (which may involve running a build command like astro build for celilo-website, or
  compiling bun binaries for celilo-registry) and POST to https://celilo.computer/registry. That hits the live celilo-registry service you deployed.

So this obviously is pretty sad security at this point. Can anyone in the entire internet do that right now?

  So: ONE command ships TypeScript packages to npm, bumps consumer pins everywhere (including in lunacycle), upgrades your own global binaries, AND publishes module
  archives to your public registry. All in dep order, all with verification gates.

Fantastic. Looking forward to this thing growing up as a real top-level celilo cli. It's time.

  3. The npm-consumer problem (why we just spent hours)

  The @celilo/e2e package contains cele2e, which spins up a Docker topology that simulates the internet: DNS hierarchy, ACME server (Pebble), public/private firewalls,
  registry server, npm registry, celilo-website, and target machines. Tests run inside that topology.

Yes. Incidentally, we want to make this entire world of e2e testing modular. I wonder if a module can just have an "e2e mode", like the npmjs repository or the apt server or whatever.. A developer writing their own e2e test for their third-party app should have the ability to build out their e2e testing environment however they see fit, including loading modules for things that we haven't thought of (nuget for microsoft packages, for example, or pip). They have to be able to write their own modules to load into the e2e environment. We need a design document for this. I don't know if having this infrastructure makes this easier or not?

  In the monorepo, "cele2e build-infra" regenerates everything from source: it builds celilo-website (astro), packs the @celilo/* workspace tarballs (bun pm pack), packages
  every modules/* directory as .netapp files, bundles packages/registry-server/'s source into the e2e package dir, then builds 20 Docker images. All sources live one or two
   directory hops away from packages/e2e/.

`cele2e build-infra` is an interesting crossover with `publilo`. (maybe `cele2e` is renamed `testilo`). Maybe build-infra moves to publilo. Wouldn't that be a good thing for the publishing cli to do? It is publishing your test environment. that's another target. What npm packages are going into your npmjs server in the e2e environment? what netapps are going into the celilo-registry in that environment? what dpgks are going into the ap repository, etc. 

That's interesting that `cele2e build-infra` acts differently in the monorepo than anywhere else. I think that's an anti-pattern probably. Unless you ask for that behavior. Again, I think there's a good argument for this moving to `publilo`


  When @celilo/e2e ships as an npm package, it lands in <consumer>/node_modules/@celilo/e2e/ — and none of those sibling paths exist. Every monorepo-relative path silently
  breaks.

ouch


  We hit five variants of this exact bug today, each fixed in turn:

  #: 1
  Symptom: cele2e build-infra aborts: .celilo-website-cache: not found
  Root cause: stageSimulatorInputs resolved repoRoot from pkgDir, never from CWD. From a globally-installed cele2e there is no monorepo ancestor.
  Fix: CWD-first fallback (522b99b).

Is this a hack or an elegant solution? Can a more holistic packaging system do this better? If you had to design this from scratch, would you still do this?

  ────────────────────────────────────────
  #: 2
  Symptom: Dockerfile.registry fails: registry-server/package.json: not found
  Root cause: The Dockerfile COPYs from a registry-server/ dir that lives at <repo>/packages/registry-server/. Not reachable in npm install.
  Fix: Bundle a copy inside <pkgDir>/registry-server/ at build time, ship via files: allowlist (8e45ff6 + 522b99b).

Is this a hack or an elegant solution? Can a more holistic packaging system do this better? If you had to design this from scratch, would you still do this?

  ────────────────────────────────────────
  #: 3
  Symptom: bun publish times out on 80 MB tarball
  Root cause: The celilo-registry.netapp (bundled bun binaries) was ~76 MB
  Fix: Exclude netapps/celilo-registry.netapp from files: selectively (6eecf70). Tarball drops to 1.17 MB.

Is this a hack or an elegant solution? Can a more holistic packaging system do this better? If you had to design this from scratch, would you still do this?
  ────────────────────────────────────────
  #: 4
  Symptom: npm consumer's build fails: .celilo-website-cache: not found AND .npm-registry-cache: not found
  Root cause: These caches are built on the fly by stageSimulatorInputs from modules/celilo-website/site/ (astro build) and apps/celilo (bun pm pack). Neither source is
    reachable in an npm install.
  Fix: Pre-stage at publish time, add to files: (4314916). Tarball now ~3.2 MB.

Is this a hack or an elegant solution? Can a more holistic packaging system do this better? If you had to design this from scratch, would you still do this?

  ────────────────────────────────────────
  #: 5
  Symptom: docker compose: permission denied chown /Users/operator/.bun/install/global/node_modules/modules
  Root cause: volumes: ['../../modules:/modules:ro'] resolves to <repo>/modules in monorepo, <consumer>/node_modules/modules (nonexistent) in npm install. Docker tried to
    create+chown that path.
  Fix: getRegistryVolumes() detects monorepo vs install, swaps for ./netapps:/uploads:ro (uses pre-shipped netapps via the registry's existing BOOTSTRAP_UPLOADS_DIR path).
    (87f6a91)

Is this a hack or an elegant solution? Can a more holistic packaging system do this better? If you had to design this from scratch, would you still do this?

  The pattern is always the same: a path that resolves cleanly when the code runs from the monorepo silently breaks when shipped via npm. Each fix follows one of three
  strategies:

  - Pre-stage at publish time + ship in tarball (registry-server, netapps, .celilo-website-cache, .npm-registry-cache).
  - Detect environment + adapt (CWD fallback, getRegistryVolumes).
  - Exclude things that don't matter for consumers (celilo-registry.netapp).

Let's take a hard look at all of these cases and Do It Right The First Time and Better From the Beginning.

  Now the three use cases.

  4. Use case A — fixing a `celilo-mgmt` deploy problem

what is `celilo-config`? you mean `celilo` Oh, no, you mean `turnip`, my laptop..?

  You're on `celilo-mgmt` (or you're driving from your laptop and celilo is talking to `celilo-mgmt` via SSH). You run celilo module deploy <something>. It fails because,
  say, a module's Ansible role has a typo, or the capability system isn't resolving a variable, or Terraform is choking on a template.

  You come back to ~/hobby/infra. The fix lives in one (or both) of:
  - A workspace package: apps/celilo/src/... (CLI, deploy orchestration, template resolution) or packages/capabilities/... (cross-module types) or similar.
  - A module: modules/<name>/manifest.yml, modules/<name>/ansible/..., modules/<name>/terraform/....

Exactly!

  You fix the code, run unit + integration tests (bun test && bun run test:integration per CLAUDE.md), commit. Now you have to ship it.

  bun run publish

This is great. exactly. you know, it's weird, a management server is really a .netapp. we deploy code. that's what we do. we do that all day long. caddy, authentik, whatever. How is a management server any different? It's a special thing to deploy. but it doesn't need different tools. we have all the tools. why do we have `install.sh` ? okay, that's to get the bun binaries installed. Honesly, we need to move to apt or brew or other OS based installation modes because we need all the software to be installed. we need bun, we need docker we need celilo npm modules,, we need ansible, we need terraform, we need everything. Once we have all that, to get the **management server** installed, what are we doing: `celilo system init`? what should that do? That should initialize the database and then it should deploy the *management module* to the system. In fact, we can just remove the whole `system init` interview because that interview is being handled by the management module. reference SYSTEM_BACKUP_TERRAFORM_STATE.md. The management server should have the ability to create a backup file. We should use ansible to set up the managment server: use our hooks to ensure that when we restore backup data that all the terraform data is there... I dislike doing all the management server setup without ansible. There's no reason why we should go without. no reason to go without any of our tooling when setting up a management server.

  Watch each phase:

  - Preflight complains if you forgot to bump a workspace package.json version (workspace stale) or to touch a manifest (module stale). If module-stale only, it offers to
  auto-touch + commit + continue.
  - Phase 1 publishes whichever workspace packages had new versions. If you fixed apps/celilo, it ships @celilo/cli@<new>. Pre-publish hook for @celilo/e2e rebuilds the
  bundled netapps/.celilo-website-cache/.npm-registry-cache from current sources (so the e2e tarball is always built from this commit, not your laptop's last build state).
  - Phase 2 rewrites consumer pins: infra/'s internal package.jsons, and ~/hobby/lunacycle/package.json if @celilo/cli is pinned there. You then cd ~/hobby/lunacycle && bun
   install to pick the new pins up.
  - Phase 3 runs bun add -g @celilo/cli@<new> on your laptop, prints the actual version delta, and exits 1 if for any reason it didn't land on the new version. Your local
  celilo binary is now the freshly-published one — same artifact lunacycle and anyone else will get from npm.
  - Phase 4 publishes any modules with bumped revisions to celilo.computer. If you only fixed code in modules/homebridge, only homebridge gets a +N bump and republished.

  Now redeploy. On `celilo-mgmt`:

  celilo module update --all   # pulls latest from registry, recompiles
  celilo module deploy homebridge   # or whichever

  `celilo-mgmt` talks to celilo.computer to pull updated netapps, expands them, runs Ansible. The fix lands on the target machine.

won't it be nice to be able to manage management-servers using a celilo netapp? How thorough can we make it? Make sure all the directories are there. make sure its database is migrated. make sure the daemon process is running, check the event bus for problems, etc.

  If celilo-config is also one of your management machines (i.e., you bootstrapped it via install.sh), the same flow works there: celilo module update --all, redeploy. The
  CLI on celilo-config is also auto-upgraded if you re-publish — but only on machines where you ran bun run publish. Other machines need an explicit bun update -g
  @celilo/cli or a fresh curl install.sh | bash.

  5. Use case B — publishing a new lunacycle

  Lunacycle is a webapp that ships as a celilo module (it has a manifest.yml, an Ansible role, etc.). Its package.json has scripts:

  "netapp": "bunx @celilo/cli package . --output example.netapp",
  "publish": "bunx @celilo/cli module publish ."

does one of these result in configuring the app for 127.0.0.1 as the location of the database?

  So lunacycle uses @celilo/cli from npm to produce/publish its own netapp. It also has e2e tests that import @celilo/e2e:

  cd ~/hobby/lunacycle
  cele2e build-infra      # build the simulated internet (the whole monorepo-vs-npm story above)
  cele2e run              # spin up topology, deploy lunacycle into it, verify

  The flow:

  1. You edit lunacycle's app code in ~/hobby/lunacycle.
  2. You want to confirm the changes survive an end-to-end deploy: namecheap-DNS resolves the public name, Caddy gets a Pebble cert, lunacycle starts, the public test
  client (isitup) reaches it.
  3. cele2e run does all that. It spins up the topology, drops a example.netapp into the registry container (via docker compose cp into the same /uploads dir we just
  fixed bind-mounting to), tells the management container "deploy lunacycle,u waits for the green check.

how does it spin up the topology? Where does it get all the modules for the e2e system? How does it build them? Where do they come from?
  
  4. If the test passes, you publish: bun run publish from lunacycle. That packages example.netapp + uploads it to https://celilo.computer/registry. Now production
  `celilo-mgmt` can celilo module update lunacycle && celilo module deploy lunacycle to roll out the new version.

I would rather trust `publilo` to publish my app as a netapp. We should also move `celilo module publish` into this new tool.

  The critical insight is that lunacycle's e2e tests run against the same @celilo/e2e tarball that any external user would install. If the tarball is broken (any of the
  five variants above), lunacycle's tests can't even start. That's why the npm-consumer problem matters so much: every fix you ship to npm has to actually work for a third
  party, not just on your laptop.

what is a '@celilo/ete tarball'?

> has to actually work for a third party, not just on your laptop.

exactly. which is why we should be tagging `_alpha` or something on our pacakges when we are troubleshooting.


  6. Use case C — e2e regression keep-up across the whole system

  This is the hardest scenario because there are three test suites and they don't have a unified runner:

  - celilo's own e2e tests (infra/packages/e2e/tests/*.test.ts). Cover install.sh end-to-end, module deploys against the simulator, capability resolution, etc. Run via
  infra/scripts/cele2e-run.sh <test> — that wrapper detaches cele2e via nohup ... & disown because spawning it directly from Claude's Bash tool OOMs the harness (see
  docs/CLAUDE_HARNESS_OOM_INVESTIGATION.md).
  - celilo modules' e2e tests — modules can carry their own tests. cele2e run from a module dir finds and runs them.
  - lunacycle's e2e tests — same harness, different consumer.

  Today the operator-driven flow is:
  1. You run cele2e run <test> (or ./scripts/cele2e-run.sh <test> for celilo's own).

can we have a new flag for `cele2e` which does the stuff that `./scripts/cele2e-run.sh` does? Why have a runner and a runner-runner?
  
  2. While it runs (~5 minutes), you do something else.
  3. When done, you say "test done" to me. Per CLAUDE.md, I then read /tmp/celilo-current-runid.txt, the test log at /tmp/cele2e-<runid>.log, and the structured event-bus
  payload to report pass/fail.
  4. If tests fail because of a code bug, we fix and republish (Use Case A flow).
  5. If tests fail because of a stale npm-installed dep, we hit the recurring pattern from §3, fix, republish, you re-pull the global on your laptop and on whatever machine
   is running the test.

  When a fix flows out:

  - For celilo's own tests: pull main, re-run. Your local cele2e global gets upgraded by Phase 3 of publish, so the next cele2e run picks up the fix.
  - For lunacycle's tests: cd ~/hobby/lunacycle && bun install to pick up the new pinned @celilo/e2e, then cele2e build-infra && cele2e run. (You also need a fresh global
  if you invoke cele2e from outside lunacycle's node_modules — Phase 3 handles that.)
  - For `celilo-mgmt`'s production deploys: celilo module update --all. Modules pulled from celilo.computer, deployed.

So this is an important part of the whole equation: "when a fix flows out..." right? `publilo` is the beginning of that flow. We have to think of this as a flow, which is why "celilo" is a good name for this project: it wasone of the oldest and most grand falls in the nation. so we start with a publish event. that event has to flow, and it can flow through apt servers and it can flow through npm servers and a celilo registry, and then third-party apps have to be able to verify that they still work in that flow. and so maybe our new custom npmjs server can be part of that flow-verification process, maybe celilo can be part of that flow-generation process. like, we use the same event bus for all these things. publish events are an event on the bus. lunacycle can have a listener on that bus. this is the build bus, not the deployment bus.


we are identifying a new node finally in celilo. the build bus. perhaps that's publilo, or perhaps it's just another aspect of celilo. publish events are events. when we publish npm modules, we emit events. All of our modules are consumers of those events. they instantly update themselves, they run unit tests, they hopefully even run e2e tests. Once they verify they work, they update themselves and they publish new versions of themselves.

There is a daemon on celilo deployment servers that notices when there are new celilo modules published. they download them. they run backups, they run post-install hooks and database migrations, etc. changesets flow through the entire process.



  The meta-problem (which the npm-consumer bug class crystallized) is that a fix isn't really shipped until you've verified it works from a third-party consumer's
  perspective. Today that means manually running lunacycle's cele2e build-infra after every publish. A CI step that does cd /tmp/freshdir && bun add -g
  @celilo/e2e@<just-published> && cele2e build-infra — without any monorepo context — would catch variant #6 before it bites you. Want me to write that?
