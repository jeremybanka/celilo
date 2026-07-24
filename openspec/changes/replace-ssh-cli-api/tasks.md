## 1. Wire protocol + core (shipped — verify)

- [ ] 1.1 Confirm the versioned Zod tagged union in `apps/celilo/src/api/protocol.ts` covers `command` / `progress` / `log` / `result` / `error`
- [ ] 1.2 Confirm `api-serve` dispatches a structured `command` into `runCli(argv)` with `ProgressDisplay` forced to protocol mode and forwards markers

## 2. SSH transport + client + authz (shipped — verify)

- [ ] 2.1 Confirm `celilo api-serve --principal=<id>` runs as the sshd forced command
- [ ] 2.2 Confirm `celilo --remote <dest>` ships argv and renders `progress` through the local `ProgressDisplay`
- [ ] 2.3 Confirm principal → grants → allow/deny per `command:subcommand`, deny-by-default
- [ ] 2.4 Confirm `celilo api grant` / `api key new` enroll keys and manage `authorized_keys`

## 3. Interview bridge (mid-run interviews)

- [ ] 3.1 Extend the protocol with `interview` / `answer` / `cancel` messages
- [ ] 3.2 For a run's duration, register a remote responder (`kind:'daemon'`) on the bus
- [ ] 3.3 Forward every `*.required.*` family (config/secret/ensure/aspect/generic) as `interview` messages
- [ ] 3.4 Support all `InterviewKind`s: `text` / `confirm` / `select` / `multiselect`
- [ ] 3.5 Carry the client's `answer` back via `bus.reply` with `replyFor` correlation (first-reply-wins)
- [ ] 3.6 On the client, drive the local terminal-responder on `interview` and send `answer`
- [ ] 3.7 Handle questions raised mid-run identically to up-front ones (no new backend machinery)

## 4. Secrets + cancellation + audit

- [ ] 4.1 A secret interview carries only `{acknowledged}`; the value never enters the events DB
- [ ] 4.2 A remote `secret set` uploads an envelope-encrypted blob written straight to the encrypted store
- [ ] 4.3 `cancel` aborts an in-flight command (Ctrl-C semantics)
- [ ] 4.4 Record who ran what, when, with what result

## 5. Verify

- [ ] 5.1 `bun test && bun run test:integration`
- [ ] 5.2 Authz grant/deny matrix (unit) + a forced-command round-trip over a real sshd
- [ ] 5.3 Drive a deploy that raises a mid-run ensure interview (the `dns_registrar` unmanaged-domain case) end-to-end over the API

## 6. Deferred (tracked, not v1)

- [ ] 6.1 Track a WSS/browser transport adapter (WebAuthn client auth) — Forgejo issue
- [ ] 6.2 Track a dry-run/plan pass to batch most interviews up front — Forgejo #278
