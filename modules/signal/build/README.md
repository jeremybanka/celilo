# Building the libsignal aarch64 native

signal-cli is pure JVM bytecode and runs anywhere. It depends on
**libsignal-client** — Signal's Rust library with JNI bindings — which upstream
publishes as a JAR bundling prebuilt natives:

| platform | shipped by upstream |
|---|---|
| linux-x86_64 | ✅ `libsignal_jni_amd64.so` |
| macOS x86_64 / aarch64 | ✅ `.dylib` for both |
| Windows x86_64 | ✅ `.dll` |
| **linux-aarch64** | ❌ **nothing** |

So on an ARM host the daemon dies at startup:

```
WARN  Manager - Failed to call libsignal-client: no signal_jni in java.library.path
Missing required native library dependency: libsignal-client
```

This is true of **both** distributions — the `-Linux-native` build and the
portable JVM tarball. Installing a JRE does not help; the missing piece is a
native library.

The Rust source builds for aarch64 perfectly well. Upstream's own
`java/build_jni.sh` maps `aarch64` to the right suffix and they build that
target for their *server* artifact — it simply is not in the client JAR. So we
build it.

---

## Producing the .deb

Run on an **aarch64** machine. From the repo root:

```bash
bun run build:libsignal
```

Output: `dist/libsignal/libsignal-jni_<version>_arm64.deb` (~26MB; the `.so`
inside is ~188MB).

Takes **4–7 minutes** the first time. The cargo registry and the libsignal
checkout live in named Docker volumes (`celilo-libsignal-cargo`,
`celilo-libsignal-work`), so a re-run or a version bump is a compile rather
than a full re-fetch.

Nothing needs to be installed on the host but Docker — the toolchain (rustup on
the version libsignal pins, protoc, clang, cmake) is all in the builder image.

### Version pairing is load-bearing

signal-cli refuses to load a native from a *different* libsignal version, and
the failure mode looks identical to the native being missing entirely — which
sends you debugging the wrong thing.

`build.sh` guards this: it downloads the real signal-cli release, reads the
`libsignal-client-<ver>.jar` it bundles, and fails loudly if that disagrees
with what is being built. Current pairing:

| signal-cli | libsignal-client |
|---|---|
| 0.13.9 | 0.58.2 |
| **0.14.6** (what the module ships) | **0.96.3** |

To move versions, set both and let the check confirm you got it right:

```bash
SIGNAL_CLI_VERSION=0.15.0 LIBSIGNAL_VERSION=... bun run build:libsignal
```

Three places carry the version and must agree — the build script's defaults,
`modules/signal/manifest.yml` (`libsignal_deb_url`), and
`packages/e2e/scripts/stage-libsignal.ts`. Making that undrifitable is part of
[#424](https://git.celilo.computer/celilo/celilo/issues/424).

signal-cli 0.14.6 also needs **Java 25** (class-file version 69); an older JRE
dies with `UnsupportedClassVersionError`. The role's `java_runtime_package`
variable tracks that.

---

## Publishing it

The artifact is served from our own apt repo, the same channel the celilo
`.deb` uses. You need the apt repo's upload token:

```bash
celilo --remote celilo-api@celilo-mgr module secret get celilo-apt-repo upload_token
```

Then:

```bash
CELILO_APT_TOKEN=<token> bun run publish:libsignal
```

That builds (or reuses the cached build) and POSTs to
`https://apt.celilo.computer/-/publish`.

### Verify before relying on it

A 200 from the publish endpoint means the file was *accepted* — reprepro
processes `incoming/` asynchronously, so confirm it is actually servable:

```bash
curl -fsI https://apt.celilo.computer/pool/libsignal-jni_0.96.3_arm64.deb | head -1
```

### Point the module at a new version

Only needed when the version changed:

```bash
celilo module config set signal libsignal_deb_url \
  https://apt.celilo.computer/pool/libsignal-jni_<version>_arm64.deb
celilo module deploy signal
```

---

## How this reaches a deployed host

```
modules/signal/build/          the recipe (Dockerfile + build.sh)
        │
   ┌────┴─────────────────────────┐
   ▼                              ▼
bun run publish:libsignal    cele2e build-infra
(operator, aarch64)          (stage-libsignal.ts)
   │                              │
   ▼                              ▼
apt.celilo.computer          apt-repo-sim (apt.celilo.lab)
   └──────────────┬───────────────┘
                  ▼
      ansible: apt install the .deb on aarch64 hosts
                  ▼
      /usr/lib/libsignal_jni.so
                  ▼
      systemd unit: -Djava.library.path=/usr/lib
```

Two things worth noticing about that shape:

**The e2e compiles it for real.** `cele2e build-infra` runs this same recipe on
the dev machine and stages the result into the apt simulator. So the recipe is
exercised on every rebuild rather than rotting untested — but the compile
happens *outside* the sealed e2e network, on the host's own connection, because
it needs crates.io and GitHub and takes minutes. The deploy inside the network
just installs a package, which is exactly what it does in production.

**The JAR is never modified.** Injecting the native into
`libsignal-client-*.jar` also works (the loader picks it up by arch suffix), but
it has to be redone on every signal-cli upgrade. A system library on
`java.library.path` survives upgrades, and is what a package should ship.

x86_64 hosts install nothing — the role's task is gated on
`ansible_architecture == 'aarch64'`, and those hosts use the JAR's own native.

---

## Verifying a build by hand

The check that matters is differential — build an image with and without the
native and confirm the daemon only starts with it:

```bash
docker run --rm --platform linux/arm64 <image-with-native> \
  # → INFO HttpServerHandler - Started HTTP server on /0.0.0.0:8080

docker run --rm --platform linux/arm64 <image-without> \
  # → Missing required native library dependency: libsignal-client
```

`e2e/tests/interview-over-transport.test.ts` does the end-to-end version: it
deploys the module onto an aarch64 host and asserts the daemon responds, which
is only possible if the native loaded.

---

## What this cannot do

Deliver a message to a phone. That needs a **linked** Signal account, and
CDSI/SVR2 use SGX remote attestation whose entire purpose is to make a local
substitute impossible. DNS is ours in e2e and even the TLS trust store is a
swappable classpath resource — attestation is not. Everything short of delivery
is verified; see design D16 in `openspec/changes/add-alerting/design.md`.
