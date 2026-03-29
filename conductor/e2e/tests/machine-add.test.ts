import { afterAll, describe, expect, it } from 'vitest';
import { CADDY_DEPLOYMENT } from '../src/fixtures';
import type { NetworkHandle } from '../src/types';

describe('conductor machine add', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  it('adds a dmz machine via SSH', async () => {
    net = await CADDY_DEPLOYMENT().start();

    // Verify SSH works from management to caddy machine
    const ssh = await net.exec('management', 'ssh -o ConnectTimeout=5 root@10.0.10.10 echo ready');
    expect(ssh.stdout).toContain('ready');

    // Add the machine to conductor
    const result = await net.conductor(
      'machine add 10.0.10.10 --ssh-user root --ssh-key /root/.ssh/id_ed25519 --zone dmz',
    );
    expect(result.exitCode).toBe(0);

    // Verify machine appears in list
    const list = await net.conductor('machine list');
    expect(list.stdout).toContain('10.0.10.10');
  }, 180_000);
});
