/**
 * The two panics this type map exists to prevent.
 *
 * Both were found by pointing a real `telmate/proxmox@3.0.2-rc07` at a fake and
 * watching the plugin crash. The provider asserts types without the comma-ok
 * form, so getting one field wrong does not produce a bad value — it takes down
 * the whole plugin with a Go panic, several frames from anything naming the
 * field responsible.
 */

import { describe, expect, test } from 'bun:test';
import { NUMERIC_LXC_CONFIG_KEYS, typeLxcConfig } from './config-types';

describe('typeLxcConfig', () => {
  test('numeric fields come back as numbers, not the strings a create sent', () => {
    // A create is form-encoded, so the fake receives "2" and "1024". Echoing
    // those back verbatim is:
    //   panic: interface conversion: interface {} is string, not float64
    const typed = typeLxcConfig({ cores: '2', memory: '1024', onboot: '1' });

    expect(typed.cores).toBe(2);
    expect(typed.memory).toBe(1024);
    expect(typed.onboot).toBe(1);
  });

  test('cpulimit stays a STRING — the field that punishes the obvious fix', () => {
    // The obvious repair for the panic above is "coerce anything that looks
    // numeric". That panics the other way a few lines further into the same
    // function, because the provider reads cpulimit as a string and Atoi's it:
    //   panic: interface conversion: interface {} is float64, not string
    const typed = typeLxcConfig({ cpulimit: '0', cores: '2' });

    expect(typed.cpulimit).toBe('0');
    expect(typeof typed.cpulimit).toBe('string');
    expect(NUMERIC_LXC_CONFIG_KEYS.has('cpulimit')).toBe(false);
  });

  test('a hostname of digits stays a string', () => {
    // Why the rule keys off a field list rather than "does it parse as a number".
    const typed = typeLxcConfig({ hostname: '12345' });

    expect(typed.hostname).toBe('12345');
    expect(typeof typed.hostname).toBe('string');
  });

  test('packed string fields pass through untouched', () => {
    // net0 and rootfs arrive as Proxmox's own comma-packed strings; the provider
    // parses them itself.
    const net0 = 'name=eth0,bridge=vmbr0,gw=10.0.20.1,ip=10.0.20.13/24,tag=20';
    const typed = typeLxcConfig({ net0, rootfs: 'local-lvm:8' });

    expect(typed.net0).toBe(net0);
    expect(typed.rootfs).toBe('local-lvm:8');
  });

  test('an empty value is not coerced to 0', () => {
    // Number('') is 0, which would invent a value the caller never set.
    expect(typeLxcConfig({ memory: '' }).memory).toBe('');
  });

  test('the numeric set matches the provider, field for field', () => {
    // Extracted from every `lxcConfig["k"].(float64)` assertion in
    // NewConfigLxcFromApi (proxmox-api-go @898857dc25c5). Pinned whole so that
    // widening it — the change that reintroduces the cpulimit panic — has to be
    // deliberate rather than incidental.
    expect([...NUMERIC_LXC_CONFIG_KEYS].sort()).toEqual([
      'console',
      'cores',
      'cpuunits',
      'memory',
      'onboot',
      'protection',
      'swap',
      'template',
      'tty',
      'unprivileged',
    ]);
  });
});
