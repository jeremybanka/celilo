import { afterAll, describe, expect, test } from 'bun:test';
import { progress } from '@celilo/e2e';
import { CADDY_DEPLOYMENT } from '@celilo/e2e/fixtures';
import type { NetworkHandle } from '@celilo/e2e/types';

describe('celilo machine add', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('adds a dmz machine via SSH', async () => {
    net = await CADDY_DEPLOYMENT().start();

    // Verify SSH works from management to caddy machine
    progress('verifying SSH connectivity', 'SSH connection verified');
    const ssh = await net.exec(
      'management',
      'ssh -o ConnectTimeout=5 root@10.226.10.10 echo ready',
    );
    expect(ssh.stdout).toContain('ready');

    // Add the machine to celilo
    progress('adding machine to celilo', 'machine added');
    await net.celilo(
      'machine add 10.226.10.10 --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone dmz',
    );

    // Verify machine appears in list
    progress('verifying machine in list', 'machine visible');
    const list = await net.celilo('machine list');
    expect(list.stdout).toContain('10.226.10.10');

    progress.done('machines added and visible in celilo');
  }, 180_000);
});
