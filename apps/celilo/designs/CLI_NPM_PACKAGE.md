
⏺ That's a great vision — a unified e2e CLI with subcommands like e2e run, e2e
   build, e2e reset, e2e status, e2e infra start/stop. That's a real piece of
  work though. For right now, can I add reset-timing as a flag to the runner
  and we plan the full CLI as a follow-up?

  ./e2e/bin/e2e-run --reset-timing    # clears .e2e-timing.json
  ./e2e/bin/e2e-run smoke             # run tests

  Or do you want to design the full CLI now?
