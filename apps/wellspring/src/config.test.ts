/**
 * The config boundary. This is data from outside the program, so it is
 * validated rather than trusted — and validated per FIELD, so one bad value
 * does not discard a config the operator wrote deliberately.
 */

import { describe, expect, test } from 'bun:test';
import { DEFAULTS, loadConfig, mergeConfig } from './config';

describe('defaults are sane', () => {
  test('the one truly site-specific value is the celilo endpoint', () => {
    expect(DEFAULTS.celiloEndpoint).toContain('@');
  });

  test('transit targets include BOTH an IP and a name', () => {
    // An IP-only set cannot tell "DNS works but routing does not" from a
    // network that simply blocks the public resolvers — which is what made
    // this rung call a healthy carrier dead.
    const literals = DEFAULTS.transitTargets.filter((t) => /^[\d.]+$/.test(t.host));
    expect(literals.length).toBeGreaterThan(0);
    expect(DEFAULTS.transitTargets.length).toBeGreaterThan(literals.length);
  });
});

describe('a valid config is honoured', () => {
  test('fields override individually', () => {
    const { config, problems } = mergeConfig({
      celiloEndpoint: 'api@fleet.example',
      runBudgetMs: 12_000,
    });
    expect(config.celiloEndpoint).toBe('api@fleet.example');
    expect(config.runBudgetMs).toBe(12_000);
    // Untouched fields keep their defaults.
    expect(config.probeName).toBe(DEFAULTS.probeName);
    expect(problems).toEqual([]);
  });

  test('transit targets can be replaced wholesale', () => {
    const { config, problems } = mergeConfig({
      transitTargets: [{ host: 'a.example', port: 443, url: 'https://a.example/', label: 'x' }],
    });
    expect(config.transitTargets).toHaveLength(1);
    expect(problems).toEqual([]);
  });
});

describe('a bad value falls back AND is reported', () => {
  test('silently ignoring a deliberate setting is worse than either', () => {
    const { config, problems } = mergeConfig({ runBudgetMs: -5, probeName: '' });
    expect(config.runBudgetMs).toBe(DEFAULTS.runBudgetMs);
    expect(config.probeName).toBe(DEFAULTS.probeName);
    expect(problems).toHaveLength(2);
    expect(problems.join(' ')).toContain('runBudgetMs');
    expect(problems.join(' ')).toContain('probeName');
  });

  test('one bad field does not discard the good ones', () => {
    const { config } = mergeConfig({ runBudgetMs: 'soon', celiloEndpoint: 'api@fleet.example' });
    expect(config.celiloEndpoint).toBe('api@fleet.example');
    expect(config.runBudgetMs).toBe(DEFAULTS.runBudgetMs);
  });

  test('an EMPTY transit list is refused — a rung with no target is blind', () => {
    const { config, problems } = mergeConfig({ transitTargets: [] });
    expect(config.transitTargets).toEqual(DEFAULTS.transitTargets);
    expect(problems.join(' ')).toContain('empty');
  });

  test('a malformed transit target is refused', () => {
    const { problems } = mergeConfig({ transitTargets: [{ host: 'a.example' }] });
    expect(problems.join(' ')).toContain('transitTargets');
  });

  test('an unknown key is NAMED — the usual cause is a typo', () => {
    const { problems } = mergeConfig({ celiloEndpont: 'api@fleet.example' });
    expect(problems.join(' ')).toContain('celiloEndpont');
    expect(problems.join(' ')).toContain('typo');
  });

  test('a non-object config is reported, not crashed on', () => {
    expect(mergeConfig('nope').problems).toHaveLength(1);
    expect(mergeConfig(null).config).toEqual(DEFAULTS);
  });
});

describe('an absent config file is not a problem', () => {
  test('a diagnostic must start without one', () => {
    const loaded = loadConfig('/nonexistent/wellspring/config.json');
    expect(loaded.found).toBe(false);
    expect(loaded.problems).toEqual([]);
    expect(loaded.config).toEqual(DEFAULTS);
  });
});
