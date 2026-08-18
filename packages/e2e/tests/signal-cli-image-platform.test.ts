/**
 * The real signal-cli contract image must build and run on both developer
 * architectures without relying on host binfmt/QEMU configuration.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const dockerfile = readFileSync(
  join(import.meta.dir, '..', 'docker', 'Dockerfile.signal-cli'),
  'utf-8',
);
const finalStage = dockerfile.slice(dockerfile.lastIndexOf('\nFROM ') + 1);

describe('signal-cli image is host-architecture portable', () => {
  test('the runtime image uses the requested target architecture', () => {
    expect(finalStage.split('\n')[0]).toBe('FROM eclipse-temurin:25-jre');
  });

  test('the target-platform stage executes no build commands', () => {
    expect(finalStage).not.toMatch(/^RUN /m);
  });

  test('arm64 receives the libsignal native staged by build-infra', () => {
    expect(dockerfile).toContain('COPY .apt-repo-cache/pool /apt-pool');
    expect(dockerfile).toContain('libsignal-jni_*_arm64.deb');
    expect(dockerfile).toContain('dpkg-deb -x');
  });
});
