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
import {
  NUMERIC_LXC_CONFIG_KEYS,
  NUMERIC_QEMU_CONFIG_KEYS,
  lxcReadBackConfig,
  qemuReadBackConfig,
  typeLxcConfig,
  typeQemuConfig,
} from './config-types';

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

describe('typeQemuConfig — QEMU has its own map, and its own trap', () => {
  test('CPU fields come back as numbers', () => {
    // Re-typing a VM through the LXC map leaves these as strings and panics:
    //   panic: interface conversion: interface {} is string, not float64
    //     proxmox/config__qemu__cpu.go:644
    const typed = typeQemuConfig({ cores: '2', sockets: '1', numa: '0', memory: '2048' });

    expect(typed.cores).toBe(2);
    expect(typed.sockets).toBe(1);
    expect(typed.numa).toBe(0);
    expect(typed.memory).toBe(2048);
  });

  test('`agent` stays a STRING — the field that punishes the obvious fix', () => {
    // QEMU's cpulimit. The value looks numeric, but Proxmox packs options into
    // it (`1,fstrim_cloned_disks=1`) and the guest-agent parser reads a string,
    // so coercing it panics the other way:
    //   panic: interface conversion: interface {} is float64, not string
    //     proxmox/config__qemu__guestagent.go:52
    expect(typeQemuConfig({ agent: '1' }).agent).toBe('1');
    expect(NUMERIC_QEMU_CONFIG_KEYS.has('agent')).toBe(false);
  });

  test('`cpu` is a CPU TYPE, not a number', () => {
    expect(typeQemuConfig({ cpu: 'host' }).cpu).toBe('host');
  });
});

describe('qemuReadBackConfig — Proxmox reads back differently than it is written', () => {
  test('a disk allocation request becomes a volume reference with an explicit size', () => {
    // Written `local-lvm:20` means "allocate 20GB"; read back it is a volume
    // with `size=20G`. Echo the request form and the provider parses the disk as
    // `0T` and proposes a change on every plan, so a redeploy churns forever.
    const back = qemuReadBackConfig({ scsi0: 'local-lvm:20,replicate=0' }, 9200);

    expect(back.scsi0).toContain('size=20G');
    expect(back.scsi0).toContain('vm-9200-disk-0');
  });

  test('a cloudinit disk reads back as cdrom media', () => {
    const back = qemuReadBackConfig({ ide2: 'local-lvm:cloudinit' }, 9200);

    expect(back.ide2).toContain('vm-9200-cloudinit');
    expect(back.ide2).toContain('media=cdrom');
  });

  test('slot identity is preserved, because the provider diffs disks BY POSITION', () => {
    // modules/vm-smoke declares ide2 before scsi0 for exactly this reason; a
    // read-back that reorders them proposes a phantom slot/type swap.
    const back = qemuReadBackConfig({ ide2: 'local-lvm:cloudinit', scsi0: 'local-lvm:20' }, 9200);

    expect(Object.keys(back)).toEqual(['ide2', 'scsi0']);
  });

  test('a NIC reads back with its MAC, which is where the provider finds `model`', () => {
    const back = qemuReadBackConfig({ net0: 'virtio,bridge=vmbr0,tag=20' }, 9200);

    expect(back.net0).toMatch(/^virtio=[0-9A-F:]+,bridge=vmbr0,tag=20$/i);
  });

  test('non-disk keys pass through untouched', () => {
    const back = qemuReadBackConfig({ ipconfig0: 'ip=10.0.0.5/24,gw=10.0.0.1' }, 9200);

    expect(back.ipconfig0).toBe('ip=10.0.0.5/24,gw=10.0.0.1');
  });
});

describe('lxcReadBackConfig', () => {
  /**
   * The defect this exists for. An allocation request echoed back gives the
   * provider a volume whose file component is the SIZE, and it fails the type
   * assertion `mountpoint.0.file: expected type 'string', got unconvertible
   * type 'int', value: '10'` — at PLAN time, after the guest already exists.
   */
  test('a mountpoint reads back as a volume reference, not an allocation request', () => {
    const read = lxcReadBackConfig(
      {
        rootfs: 'local-lvm:20',
        mp0: 'local-lvm:10,mp=/var/lib/authentik,backup=0',
        hostname: 'auth',
      },
      201,
    );
    expect(read.mp0).toBe('local-lvm:vm-201-disk-1,size=10G,mp=/var/lib/authentik,backup=0');
  });

  test('the root volume is disk-0 and mountpoints follow it', () => {
    // Written in the order a template happens to emit them; `rootfs` must still
    // claim disk-0, because that is what Proxmox does.
    const read = lxcReadBackConfig({ mp0: 'local-lvm:10', rootfs: 'local-lvm:20' }, 201);
    expect(read.rootfs).toBe('local-lvm:vm-201-disk-0,size=20G');
    expect(read.mp0).toBe('local-lvm:vm-201-disk-1,size=10G');
  });

  test('several mountpoints take successive disk indices', () => {
    const read = lxcReadBackConfig(
      { rootfs: 'local-lvm:8', mp0: 'local-lvm:10', mp1: 'local-lvm:5' },
      7,
    );
    expect(read.mp0).toBe('local-lvm:vm-7-disk-1,size=10G');
    expect(read.mp1).toBe('local-lvm:vm-7-disk-2,size=5G');
  });

  test('leaves a value that is already a volume reference alone', () => {
    // A read-back fed back in — idempotent, so a refresh cannot renumber disks.
    const once = lxcReadBackConfig({ rootfs: 'local-lvm:20' }, 201);
    expect(lxcReadBackConfig(once, 201)).toEqual(once);
  });

  test('carries every non-disk key through untouched', () => {
    const read = lxcReadBackConfig({ hostname: 'auth', memory: '4096', cores: '4' }, 201);
    expect(read).toEqual({ hostname: 'auth', memory: '4096', cores: '4' });
  });
});
