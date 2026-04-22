 Great question. Here are the systemic issues I've observed during this session:

    Problems Encountered

    1. Docker/Colima Instability

    Colima's disk corrupted multiple times during the session — input/output error on buildkit metadata, read-only filesystem errors, I/O errors on temp files.
    Each time required a full colima delete -f && colima start cycle. The e2e tests create and destroy 10+ Docker networks per test, and running 14 tests
    sequentially puts enormous churn on the Docker storage layer.

Sounds like we need to instrument our test system to automatically clear docker each time it runs, yeah?

    2. Network Overlap Errors

    Tests that fail mid-run leave Docker networks behind. The next test tries to create networks with the same CIDRs and gets Pool overlaps with other one on
    this address space. The cleanup happens in afterAll but if the test runner crashes (timeout, OOM), cleanup never runs. Running docker network prune -f
    between tests is a manual workaround, not a solution.

Sounds like we need to implement much more aggressive cleanup infrastructure, yeah?

    3. Fixed CIDRs Prevent Parallelism

    Every test creates the same set of networks (192.168.0.0/24, 10.0.10.0/24, etc.) with fixed IPs. Two tests can never run simultaneously. The sequential-only
    constraint means the full suite takes ~20 minutes even when most tests are independent.

I'm not sure that running tests in parallel is such a good idea, actually, as this would put even more load on an already constrained test infrastructure. I'm okay with tests taking a long time to run as long as they are maximally stable, each test can be run individually quite easily, and we get maximum value (lots of logging) out of each run.

    4. Vitest Runner Timeouts

    The vitest worker hit Timeout calling "onTaskUpdate" multiple times. The authentik deploy test alone takes ~6 minutes (Docker Compose build + Ansible + wait
    for health). With 14 tests, the vitest process-level timeout kills the runner before the suite completes.

a. should we be using vitest at all? we got rid of it for the rest of our test suites. clearly our timeouts should be longer if we need to keep them.
b. should we have our own test-runner? this is a unique system. I'd love to have a more rich experience when viewing e2e test results

    5. First-Run Cold Cache Tax

    On a fresh colima (which we needed 3 times), every Docker image rebuilds from scratch — apt installs, bun downloads, etc. A single test's image build phase
    is 2-3 minutes. With 14 tests each building their own compose project, the cold-cache cost is enormous.

give me ideas about what to do about this. 

    6. Configuration Drift Detection is Terrible

    The biggest time sink was discovering that primary_domain, admin_email, acme_email, primary_zone were all missing from e2e test configs. Each discovery required: run test (~2 min), read error from Docker output, fix config, commit, rerun. There's no pre-flight check that says "you're about to deploy but these required configs are missing" before spinning up 10 containers.

let's build this pre-flight check. love it.

    Recommended Improvements (Roughly Prioritized)

    Quick Wins

    - Pre-flight config validation in tests: Before module deploy, run module generate --dry-run or equivalent to catch missing configs without spinning up

yes

    Docker infrastructure.
    - Aggressive network cleanup: Add a beforeAll that kills ALL celilo-e2e networks/containers, not just the current project's. A stale network from a crashed run should never block the next run.

yes

    - Docker image caching: Use a shared image registry or pre-built base images instead of rebuilding from Dockerfiles every run. The management, firewall, and target-machine images rarely change.

great. help me brainstorm on this.

    Medium-Term

    - Dynamic CIDR allocation: Instead of hardcoded 10.0.10.0/24 etc., allocate subnets dynamically (e.g., from 172.28.0.0/16 with per-test offsets). This would unlock parallel execution.

Is this really a good idea? do we like parallel execution? happy to do it if it is.

    - Shared infrastructure containers: The DNS hierarchy, Pebble ACME server, and apt-cache don't change between tests. Start them once and share across all tests.

Great idea.

    - Test-level timeouts with resource cleanup: If a test times out, its cleanup handler must still run. The current pattern where afterAll is skipped on timeout leaves resources dangling.

let's do it.

    Architectural

    - Move away from "build everything from scratch" per test: Pre-build all Docker images in a setup phase, tag them, and reference by tag in compose files. The test phase only does docker compose up (fast) not docker compose build (slow).

Great.

    - Consider a lighter-weight simulation layer: The greenwave router simulator is a bun HTTP server — it doesn't need Docker. The DNS hierarchy could be simulated in-process. Only the actual deployment targets (systemd containers) truly need Docker.

Great. Let's make a plan for this.

    - Vitest → bun:test for e2e: The unit/integration tests already migrated. Vitest's worker pool adds complexity (the onTaskUpdate timeout) without benefit for sequential e2e tests.

agreed!

    The Configuration Problem Specifically

    The root cause of most failures in this session was the removal of primary_domain and admin_email from system config. Every module that derived values from these broke silently — the error only surfaced deep in the Ansible/template-generation pipeline, inside a Docker container, after 2+ minutes of setup. A manifest-level completeness check that runs at module import time — verifying every required variable can be resolved from the current system config + capability graph — would have caught all of these at import time, not deploy time.

let's fix it!