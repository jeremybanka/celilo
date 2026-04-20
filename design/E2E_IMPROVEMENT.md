    The vitest worker hit Timeout calling "onTaskUpdate" multiple times. The authentik deploy test alone takes ~6 minutes (Docker Compose build + Ansible + wait
    for health). With 14 tests, the vitest process-level timeout kills the runner before the suite completes.

    5. First-Run Cold Cache Tax

    On a fresh colima (which we needed 3 times), every Docker image rebuilds from scratch — apt installs, bun downloads, etc. A single test's image build phase
    is 2-3 minutes. With 14 tests each building their own compose project, the cold-cache cost is enormous.

    6. Configuration Drift Detection is Terrible

    The biggest time sink was discovering that primary_domain, admin_email, acme_email, primary_zone were all missing from e2e test configs. Each discovery
    required: run test (~2 min), read error from Docker output, fix config, commit, rerun. There's no pre-flight check that says "you're about to deploy but
    these required configs are missing" before spinning up 10 containers.

    Recommended Improvements (Roughly Prioritized)

    Quick Wins

    - Pre-flight config validation in tests: Before module deploy, run module generate --dry-run or equivalent to catch missing configs without spinning up
    Docker infrastructure.
    - Aggressive network cleanup: Add a beforeAll that kills ALL celilo-e2e networks/containers, not just the current project's. A stale network from a crashed
    run should never block the next run.
    - Docker image caching: Use a shared image registry or pre-built base images instead of rebuilding from Dockerfiles every run. The management, firewall, and
    target-machine images rarely change.

    Medium-Term

    - Dynamic CIDR allocation: Instead of hardcoded 10.0.10.0/24 etc., allocate subnets dynamically (e.g., from 172.28.0.0/16 with per-test offsets). This would
    unlock parallel execution.
    - Shared infrastructure containers: The DNS hierarchy, Pebble ACME server, and apt-cache don't change between tests. Start them once and share across all
    tests.
    - Test-level timeouts with resource cleanup: If a test times out, its cleanup handler must still run. The current pattern where afterAll is skipped on
    timeout leaves resources dangling.

    Architectural

    - Move away from "build everything from scratch" per test: Pre-build all Docker images in a setup phase, tag them, and reference by tag in compose files. The
     test phase only does docker compose up (fast) not docker compose build (slow).
    - Consider a lighter-weight simulation layer: The greenwave router simulator is a bun HTTP server — it doesn't need Docker. The DNS hierarchy could be
    simulated in-process. Only the actual deployment targets (systemd containers) truly need Docker.
    - Vitest → bun:test for e2e: The unit/integration tests already migrated. Vitest's worker pool adds complexity (the onTaskUpdate timeout) without benefit for
     sequential e2e tests.

    The Configuration Problem Specifically

    The root cause of most failures in this session was the removal of primary_domain and admin_email from system config. Every module that derived values from
    these broke silently — the error only surfaced deep in the Ansible/template-generation pipeline, inside a Docker container, after 2+ minutes of setup. A
    manifest-level completeness check that runs at module import time — verifying every required variable can be resolved from the current system config +
    capability graph — would have caught all of these at import time, not deploy time.