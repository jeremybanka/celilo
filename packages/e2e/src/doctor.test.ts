/**
 * Recurrence gates for the cele2e preflight.
 *
 * Each of these conditions was, at least once, diagnosed as a product bug: the
 * mistake was silent and the failure surfaced later and somewhere unrelated.
 * Every test here breaks ONE condition deliberately and asserts the specific
 * message the operator gets — per Rule 7.6, a gate nobody has seen fail is not
 * a gate, so each assertion is written against the broken state, not the happy
 * one.
 */

import { describe, expect, test } from 'bun:test';
import {
  BAKED_MANAGEMENT_IMAGES,
  type DockerfileBases,
  type DoctorProbe,
  EXPECTED_MANAGEMENT_CMD,
  checkBaseImages,
  checkDiskPressure,
  checkManagementImage,
  checkRunLock,
  checkStaleContainers,
  diagnose,
  explainBuildFailure,
  parseBaseImages,
} from './doctor';
import type { LockHolder, LockStatus } from './run-lock';

/** A probe where everything is healthy; each test breaks exactly one thing. */
function healthyProbe(overrides: Partial<DoctorProbe> = {}): DoctorProbe {
  return {
    imageExists: () => true,
    imageCmd: () => [EXPECTED_MANAGEMENT_CMD],
    staleContainers: () => [],
    reclaimableImageBytes: () => 0,
    ...overrides,
  };
}

function holder(overrides: Partial<LockHolder> = {}): LockHolder {
  return {
    pid: 4242,
    hostname: 'testhost',
    session: 'branch (/work/tree)',
    test: 'caddy-direct-internet',
    runId: 'r1',
    startedAt: new Date().toISOString(),
    beatAt: Date.now(),
    state: 'running',
    ...overrides,
  };
}

function lockState(overrides: Partial<LockStatus> = {}): LockStatus {
  return {
    free: true,
    holder: null,
    heartbeatAgeMs: null,
    suspect: false,
    ownKept: false,
    ...overrides,
  };
}

describe('management image (problem 1: the bake fails as an SSH error)', () => {
  test('a missing baked image fails preflight naming build-infra as the fix', () => {
    const check = checkManagementImage(
      healthyProbe({ imageExists: (ref) => ref !== 'celilo-e2e/management:latest' }),
    );
    expect(check.status).toBe('fail');
    expect(check.detail).toContain('celilo-e2e/management:latest');
    expect(check.detail).toContain('cannot build');
    expect(check.remedy).toBe('cele2e build-infra');
  });

  test('a bake that lost its Cmd fails, and says so as the SSH error it would become', () => {
    // The bake container runs `sleep infinity`; docker commit persists that Cmd
    // unless overridden. Without /startup.sh the ssh-keys volume is never
    // populated and `machine add` dies with a connection error against a
    // firewall IP — which reads as a network bug and is not one.
    const check = checkManagementImage(healthyProbe({ imageCmd: () => ['sleep', 'infinity'] }));
    expect(check.status).toBe('fail');
    expect(check.detail).toContain(EXPECTED_MANAGEMENT_CMD);
    expect(check.detail).toContain('ssh-keys');
    expect(check.detail).toContain('Cannot connect to root@');
    expect(check.remedy).toBe('cele2e build-infra');
  });

  test('both images present and correctly baked passes', () => {
    const check = checkManagementImage(healthyProbe());
    expect(check.status).toBe('ok');
    expect(check.detail).toContain(String(BAKED_MANAGEMENT_IMAGES.length));
  });
});

describe('base images (problem 3: a missing image reads as a network failure)', () => {
  const dockerfiles: DockerfileBases[] = [
    { derived: 'celilo-e2e/observer', bases: ['ubuntu:22.04'] },
    { derived: 'celilo-e2e/pebble', bases: ['ghcr.io/letsencrypt/pebble:latest'] },
  ];

  test('a base image missing with its derived image ALSO missing fails, with the pull', () => {
    // Post `docker image prune`: nothing local, so the build must go to a
    // registry — the exact state that produced "failed to solve: ubuntu:22.04:
    // net/http: TLS handshake timeout" 16 images into a rebuild.
    const check = checkBaseImages(healthyProbe({ imageExists: () => false }), dockerfiles);
    expect(check.status).toBe('fail');
    expect(check.detail).toContain('ubuntu:22.04');
    expect(check.remedy).toContain('docker pull ubuntu:22.04');
    expect(check.remedy).toContain('docker pull ghcr.io/letsencrypt/pebble:latest');
  });

  test('a base image missing but its derived image present passes — the build is cached', () => {
    // This is the ordinary steady state on a working machine, and a check that
    // failed here would refuse environments that run fine today.
    const check = checkBaseImages(
      healthyProbe({ imageExists: (ref) => ref.startsWith('celilo-e2e/') }),
      dockerfiles,
    );
    expect(check.status).toBe('ok');
  });

  test('only the images that actually need fetching are named', () => {
    const check = checkBaseImages(
      healthyProbe({
        imageExists: (ref) => ref !== 'ubuntu:22.04' && ref !== 'celilo-e2e/observer',
      }),
      dockerfiles,
    );
    expect(check.status).toBe('fail');
    expect(check.detail).toContain('ubuntu:22.04');
    expect(check.detail).not.toContain('pebble');
  });
});

describe('run-lock (problems 2 and 5)', () => {
  test('a stale heartbeat with a live PID is SUSPECT, not merely busy', () => {
    // The one hang PID-liveness cannot see: build-infra wedged at step [16/27],
    // process alive and sleeping, heartbeat 1913s stale. Nothing surfaced it.
    const check = checkRunLock(
      lockState({
        free: false,
        holder: holder({ beatAt: Date.now() - 1_913_000 }),
        heartbeatAgeMs: 1_913_000,
        suspect: true,
      }),
    );
    expect(check.status).toBe('fail');
    expect(check.detail).toContain('SUSPECT');
    expect(check.detail).toContain('31m');
    expect(check.detail).toContain('not progressing');
    expect(check.remedy).toContain('4242');
  });

  test("this session's own kept lock is a warning, not contention", () => {
    const check = checkRunLock(
      lockState({
        free: false,
        holder: holder({ state: 'kept' }),
        heartbeatAgeMs: 0,
        ownKept: true,
      }),
    );
    expect(check.status).toBe('warn');
    expect(check.detail).toContain('auto-releases');
  });

  test("another session's kept lock still fails", () => {
    const check = checkRunLock(
      lockState({ free: false, holder: holder({ state: 'kept' }), heartbeatAgeMs: 0 }),
    );
    expect(check.status).toBe('fail');
    expect(check.detail).toContain('another session');
  });

  test('a healthy busy lock reports the heartbeat age', () => {
    const check = checkRunLock(
      lockState({ free: false, holder: holder(), heartbeatAgeMs: 11_000 }),
    );
    expect(check.status).toBe('fail');
    expect(check.detail).toContain('11s ago');
    expect(check.detail).not.toContain('SUSPECT');
  });
});

describe('stale containers and disk pressure', () => {
  test('leftover containers with no live run warn and point at `cele2e down`', () => {
    const check = checkStaleContainers(
      healthyProbe({ staleContainers: () => ['celilo-e2e-1_management', 'celilo-e2e-1_fw-main'] }),
      lockState(),
    );
    expect(check.status).toBe('warn');
    expect(check.remedy).toContain('cele2e down');
  });

  test('containers belonging to a live holder are not debris', () => {
    const check = checkStaleContainers(
      healthyProbe({ staleContainers: () => ['celilo-e2e-1_management'] }),
      lockState({ free: false, holder: holder(), heartbeatAgeMs: 0 }),
    );
    expect(check.status).toBe('ok');
  });

  test('large reclaimable space steers away from `docker image prune`', () => {
    const check = checkDiskPressure(healthyProbe({ reclaimableImageBytes: () => 40 * 1024 ** 3 }));
    expect(check.status).toBe('warn');
    expect(check.detail).toContain('docker image prune');
    expect(check.remedy).toContain('name=celilo-e2e');
  });

  test('disk pressure never blocks a run', () => {
    const report = diagnose({
      pkgDir: '/nonexistent',
      probe: healthyProbe({ reclaimableImageBytes: () => 99 * 1024 ** 3 }),
      lock: lockState(),
    });
    expect(report.checks.find((c) => c.name === 'disk')?.status).toBe('warn');
    expect(report.ok).toBe(true);
  });
});

describe('Dockerfile base parsing', () => {
  test("ignores references to the Dockerfile's own build stages", () => {
    const bases = parseBaseImages(
      [
        'FROM --platform=$BUILDPLATFORM debian:bookworm-slim AS fetch',
        'RUN apt-get update',
        'FROM --platform=linux/amd64 eclipse-temurin:25-jre',
        'COPY --from=fetch /out /out',
      ].join('\n'),
    );
    expect(bases).toEqual(['debian:bookworm-slim', 'eclipse-temurin:25-jre']);
  });

  test('a plain single-stage Dockerfile yields its one base', () => {
    expect(parseBaseImages('FROM ubuntu:22.04\nRUN echo hi\n')).toEqual(['ubuntu:22.04']);
  });
});

describe('build failure translation', () => {
  test('a "failed to solve: <image>" is explained as a missing local image', () => {
    const text = explainBuildFailure(
      'ERROR: failed to solve: ubuntu:22.04: failed to authorize: ... net/http: TLS handshake timeout',
    );
    expect(text).toContain('not in the local image store');
    expect(text).toContain('docker pull ubuntu:22.04');
  });

  test('a genuine RUN-step failure is left alone', () => {
    expect(
      explainBuildFailure(
        'ERROR: failed to solve: process "/bin/sh -c apt-get update" did not complete successfully: exit code: 100',
      ),
    ).toBe('');
  });
});

describe('diagnose', () => {
  test('any failing check makes the whole report not ok', () => {
    const report = diagnose({
      pkgDir: '/nonexistent',
      probe: healthyProbe({ imageExists: () => false }),
      lock: lockState(),
    });
    expect(report.ok).toBe(false);
    expect(report.checks.find((c) => c.name === 'management-image')?.status).toBe('fail');
  });

  test('skipLock omits the lock check — run holds the lock itself', () => {
    const report = diagnose({
      pkgDir: '/nonexistent',
      probe: healthyProbe(),
      lock: lockState({ free: false, holder: holder(), heartbeatAgeMs: 0 }),
      skipLock: true,
    });
    expect(report.checks.some((c) => c.name === 'run-lock')).toBe(false);
    expect(report.ok).toBe(true);
  });
});
