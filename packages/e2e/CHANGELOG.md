# @celilo/e2e

## 0.10.3

### Patch Changes

- fd88901: Make failure-path teardown actually remove the per-test project.

  The previous fix wired teardown to `exit` so it fires when a run fails, which
  was necessary but not sufficient: the command it ran was `docker compose -p
<project> down` with no `-f` and no cwd. Compose resolves the project from a
  compose file in the current directory, an exit handler has no reliable cwd, so
  it exited "no configuration file provided", the surrounding `catch {}` swallowed
  it, and nothing was removed. The handler fired and tore down nothing.

  Teardown now removes containers and networks by project name, which needs no
  compose file and no working directory. Compose is still attempted first (it
  also drops volumes and orphans) but is treated as best-effort. Per-test projects
  are `celilo-e2e-<timestamp>` and the shared project is `celilo-e2e-shared`, so a
  name filter for one can never match the other.

- 3f40608: The signal-cli simulator rejected the linked account as an unregistered
  recipient. Note-to-self is a first-class Signal feature and the default
  single-operator setup — the route points at the very number the transport is a
  secondary device of — so no real daemon refuses it. The fake did, which made
  the note-to-self acknowledgement path untestable end to end: the page could not
  be sent, so no token ever existed to reply with.
