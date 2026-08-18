/**
 * How an LXC config must be TYPED on the way back out.
 *
 * A create arrives form-encoded, so every value is a string. Real Proxmox
 * returns the numeric ones as JSON numbers, and the Terraform provider asserts
 * those types WITHOUT the comma-ok form — so a mismatch is a panic that takes
 * the whole plugin down, not an error it reports:
 *
 *     panic: interface conversion: interface {} is string, not float64
 *       proxmox/config__lxc.go:111  NewConfigLxcFromApi
 *
 * Echoing the create body back verbatim hits that immediately.
 *
 * The obvious fix — coerce anything that looks numeric — panics the other way a
 * few lines later, because `cpulimit` is semantically a number and parsed as a
 * *string* which the provider then runs through `strconv.Atoi`. That one field
 * is why this list is explicit rather than a regex.
 *
 * Source of truth: every `lxcConfig["k"].(float64)` assertion in
 * `NewConfigLxcFromApi`, proxmox-api-go @898857dc25c5. Everything the provider
 * reads and is not listed here it asserts as a string:
 *
 *   arch, cmode, cpulimit, description, hookscript, hostname, lock,
 *   nameserver, ostype, searchdomain, startup, tags
 *
 * If you are adding support for a newer provider version, re-extract this from
 * its source rather than guessing. Guessing is how the two panics above were
 * found.
 */
export const NUMERIC_LXC_CONFIG_KEYS: ReadonlySet<string> = new Set([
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

/**
 * Re-type a form-encoded config for the read-back, so the provider's type
 * assertions hold.
 *
 * A hostname of "12345" stays the string "12345" — which is the whole reason
 * this keys off a list rather than "does it parse as a number".
 */
export function typeLxcConfig(config: Record<string, string>): Record<string, string | number> {
  const typed: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(config)) {
    typed[key] = NUMERIC_LXC_CONFIG_KEYS.has(key) && value !== '' ? Number(value) : value;
  }
  return typed;
}

/** LXC disk slots: the root volume and any additional mountpoints. */
const LXC_DISK_SLOT = /^(rootfs|mp\d+)$/;

/**
 * Turn an LXC config as WRITTEN into the shape Proxmox reads BACK.
 *
 * The same asymmetry `qemuReadBackConfig` documents, and it bites harder here.
 * A create sends an allocation REQUEST — `local-lvm:10` meaning "give me 10GB"
 * — while a read returns a volume REFERENCE with an explicit size:
 * `local-lvm:vm-201-disk-1,size=10G`. Echoing the request form back hands the
 * provider a volume whose file component is `10`, and it does not report that
 * as a bad value; it fails the type assertion:
 *
 *     Error: mountpoint.0.file: '' expected type 'string', got unconvertible
 *            type 'int', value: '10'
 *
 * WHICH IS RAISED AT PLAN TIME, AFTER THE GUEST HAS BEEN CREATED. So the
 * container exists and is running, `terraform state list` shows the resource,
 * and the deploy still reports failure with no error text attached to the
 * apply — a failure mode that reads as an infrastructure timeout and is not
 * one. It was found by an authentik deploy through the container service:
 * authentik is the first module in the tree to declare a `mountpoint`, and
 * `rootfs` alone happens to survive the echo, so nothing had exercised it.
 *
 * Disk numbering follows Proxmox: the root volume is `disk-0` and each
 * mountpoint takes the next index, in slot order.
 */
export function lxcReadBackConfig(
  config: Record<string, string>,
  vmid: number,
): Record<string, string> {
  const readBack: Record<string, string> = {};
  // rootfs first regardless of insertion order, so `mp0` cannot claim disk-0.
  const slots = Object.keys(config)
    .filter((key) => LXC_DISK_SLOT.test(key))
    .sort((a, b) => (a === 'rootfs' ? -1 : b === 'rootfs' ? 1 : a.localeCompare(b)));

  let diskIndex = 0;
  const volumes = new Map<string, string>();
  for (const key of slots) {
    const value = config[key] ?? '';
    const [storage, ...rest] = value.split(',');
    const [storageName, allocation] = (storage ?? '').split(':');
    // A bare number is a size in GB; anything else is already a volume name and
    // is left exactly as it is.
    if (!storageName || !allocation || !/^\d+$/.test(allocation)) continue;
    const volume = `${storageName}:vm-${vmid}-disk-${diskIndex}`;
    diskIndex += 1;
    volumes.set(
      key,
      [volume, `size=${allocation}G`, ...rest.filter((o) => o && !o.startsWith('size='))].join(','),
    );
  }

  for (const [key, value] of Object.entries(config)) {
    readBack[key] = volumes.get(key) ?? value;
  }
  return readBack;
}

/**
 * QEMU config keys the provider reads as NUMBERS.
 *
 * A separate map from the LXC one, and it has to be: `config__qemu__cpu.go`
 * parses CPU settings with its own assertions, so re-typing a VM's config
 * through `NUMERIC_LXC_CONFIG_KEYS` leaves `sockets`, `numa`, `agent`,
 * `balloon`, `kvm` and `tablet` as strings and panics the plugin:
 *
 *     panic: interface conversion: interface {} is string, not float64
 *       proxmox/config__qemu__cpu.go:644
 *
 * Extracted from the config body the provider actually PUTs for a
 * `proxmox_vm_qemu` (group 6 spike), not from the docs. Everything absent here
 * stays a string on purpose — `cpu` is a CPU TYPE ("host"), `bios`, `scsihw`,
 * `ipconfig0`, `net0`, `scsi0` and `ide2` are packed strings the provider
 * parses itself, and `delete` is a comma-separated key list.
 */
export const NUMERIC_QEMU_CONFIG_KEYS = new Set([
  // `agent` is deliberately ABSENT, and it is QEMU's `cpulimit`: the value looks
  // like a number (`1`) but Proxmox packs options into it
  // (`1,fstrim_cloned_disks=1`), so `config__qemu__guestagent.go` reads a
  // string. Coercing it panics the other way —
  //   panic: interface conversion: interface {} is float64, not string
  // which is the same trap the LXC map documents, one struct over.
  'balloon',
  'ciupgrade',
  'cores',
  'cpuunits',
  'freeze',
  'kvm',
  'memory',
  'numa',
  'onboot',
  'protection',
  'shares',
  'sockets',
  'tablet',
  'template',
  'vcpus',
]);

/**
 * Re-type a QEMU config read-back, the same way `typeLxcConfig` does for LXC and
 * for the same reason: the provider type-asserts without the comma-ok form, so a
 * verbatim echo of the form-encoded body takes the plugin down rather than
 * producing an error.
 */
export function typeQemuConfig(config: Record<string, string>): Record<string, string | number> {
  const typed: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(config)) {
    typed[key] =
      NUMERIC_QEMU_CONFIG_KEYS.has(key) && value !== '' && !Number.isNaN(Number(value))
        ? Number(value)
        : value;
  }
  return typed;
}

/** QEMU disk slots the provider tracks as ordered blocks. */
const QEMU_DISK_SLOT = /^(scsi|virtio|sata|ide)\d+$/;

/**
 * Turn a QEMU config as WRITTEN into the shape Proxmox reads BACK.
 *
 * Proxmox is asymmetric here and the difference is not cosmetic. A create sends
 * an allocation REQUEST — `local-lvm:20` meaning "give me 20GB" — while a read
 * returns a volume REFERENCE with an explicit size: `local-lvm:vm-9200-disk-0,size=20G`.
 * Echo the request form back and the provider parses a 20GB disk as `0T`,
 * proposes a change on every plan, and a redeploy churns forever. Same for
 * `net0`: written as `virtio,bridge=vmbr0`, read back as
 * `virtio=<MAC>,bridge=vmbr0`, and without the MAC the provider sees `model` as
 * absent and diffs on it.
 *
 * The provider also tracks disks as an ORDERED LIST diffed BY POSITION, which is
 * why `modules/vm-smoke/terraform/main.tf.tpl` declares ide2 before scsi0 — so
 * the read-back must preserve slot identity rather than invent an order.
 */
export function qemuReadBackConfig(
  config: Record<string, string>,
  vmid: number,
): Record<string, string> {
  const readBack: Record<string, string> = {};
  let dataDiskIndex = 0;

  for (const [key, value] of Object.entries(config)) {
    if (!QEMU_DISK_SLOT.test(key) || !value.includes(':')) {
      readBack[key] = value;
      continue;
    }

    const [storage, spec, ...rest] = value.split(',');
    const [storageName, allocation] = (storage ?? '').split(':');
    // `format=` is dropped: Proxmox omits it on read-back when it matches the
    // storage default, and reporting it makes the provider diff `raw -> null`
    // on every plan against a config that never declared it.
    const options = [spec, ...rest].filter(
      (o): o is string => Boolean(o) && !o.startsWith('size=') && !o.startsWith('format='),
    );

    if (allocation === 'cloudinit') {
      readBack[key] = [`${storageName}:vm-${vmid}-cloudinit`, 'media=cdrom', ...options].join(',');
      continue;
    }

    // A bare number is a size in GB; anything else is already a volume name.
    if (allocation && /^\d+$/.test(allocation)) {
      const volume = `${storageName}:vm-${vmid}-disk-${dataDiskIndex}`;
      dataDiskIndex += 1;
      readBack[key] = [volume, `size=${allocation}G`, ...options].join(',');
      continue;
    }

    readBack[key] = value;
  }

  // A NIC reads back with its MAC attached to the model.
  const net0 = readBack.net0;
  if (typeof net0 === 'string' && net0 && !net0.includes('=')) {
    readBack.net0 = `${net0}=AA:BB:CC:00:00:01`;
  } else if (typeof net0 === 'string' && net0) {
    const [model, ...rest] = net0.split(',');
    if (model && !model.includes('=')) {
      readBack.net0 = [`${model}=AA:BB:CC:00:00:01`, ...rest].join(',');
    }
  }

  return readBack;
}
