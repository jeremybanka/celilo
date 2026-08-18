import { describe, expect, test } from 'bun:test';
import { createSilentLogger } from '@celilo/capabilities';
import onInstall from './on_install';

function context(capabilities: Record<string, unknown>) {
  return {
    config: {},
    secrets: {},
    systems: [],
    capabilities,
    logger: createSilentLogger(),
    debug: false,
    screenshotDir: '',
  } as never;
}

describe('iptables on_install', () => {
  test('converges the provider ruleset', async () => {
    let converged = 0;
    const registry = {
      async converge() {
        converged += 1;
      },
      async withdrawConsumer() {},
    };

    await onInstall(context({ firewall_registry: registry }));

    expect(converged).toBe(1);
  });

  test('fails loudly when the provider view is missing', async () => {
    await expect(onInstall(context({}))).rejects.toThrow(/firewall_registry.*NOT applied/);
  });
});
