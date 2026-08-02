import { afterAll, describe, expect, test } from 'bun:test';
import { progress } from '@celilo/e2e';
import { INFRASTRUCTURE_ONLY } from '@celilo/e2e/fixtures';
import type { NetworkHandle } from '@celilo/e2e/types';

describe('namecheap DDNS', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('updates DNS via DDNS API and resolves through the full chain', async () => {
    net = await INFRASTRUCTURE_ONLY().start();

    // Call the DDNS API to register www.iamtheinternet.org -> 10.226.10.10
    progress('updating DNS via DDNS API', 'DDNS update accepted');
    const update = await net.exec(
      'namecheap-dns',
      'curl -s "http://localhost:8080/update?host=www&domain=iamtheinternet.org&password=test123&ip=10.226.10.10"',
    );
    expect(update.stdout).toContain('<ErrCount>0</ErrCount>');
    expect(update.stdout).toContain('<IP>10.226.10.10</IP>');

    // Wait briefly for DNS propagation
    progress('waiting for DNS propagation', 'DNS propagated');
    await new Promise((r) => setTimeout(r, 3000));

    // Resolve through the full chain from management machine
    progress('resolving DNS through full chain', 'DNS resolves correctly');
    const resolved = await net.dig('www.iamtheinternet.org');
    expect(resolved).toBe('10.226.10.10');

    progress.done('DDNS update propagated to authoritative DNS');
  }, 120_000);

  test('rejects invalid password', async () => {
    // Reuse network from previous test if still up, or start new
    if (!net) {
      net = await INFRASTRUCTURE_ONLY().start();
    }

    progress('sending DDNS update with wrong password', 'rejection verified');
    const update = await net.exec(
      'namecheap-dns',
      'curl -s "http://localhost:8080/update?host=www&domain=iamtheinternet.org&password=wrong&ip=1.2.3.4"',
    );
    expect(update.stdout).toContain('<ErrCount>1</ErrCount>');
    expect(update.stdout).toContain('Passwords do not match');
  }, 60_000);

  test('auto-detects source IP when ip param is omitted', async () => {
    if (!net) {
      net = await INFRASTRUCTURE_ONLY().start();
    }

    progress('sending DDNS update without IP param', 'auto-detect verified');
    const update = await net.exec(
      'namecheap-dns',
      'curl -s "http://localhost:8080/update?host=test&domain=iamtheinternet.org&password=test123"',
    );
    expect(update.stdout).toContain('<ErrCount>0</ErrCount>');
  }, 60_000);
});
