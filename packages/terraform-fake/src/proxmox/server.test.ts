/**
 * The fake, over real HTTPS, exercised the way its consumers exercise it.
 *
 * These drive the actual server rather than calling handlers directly, because
 * the things that break here are transport-shaped: TLS, the `{data}` envelope,
 * form-encoded bodies, and query filters. A handler unit test would pass while
 * the server stayed unreachable.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { userFromAuth } from './handlers';
import { type ProxmoxFake, createProxmoxFake } from './server';

// A self-signed pair, generated once for the suite. Every real consumer skips
// verification (the Terraform provider sets pm_tls_insecure), so validity beyond
// "parses as a cert" is not the point.
const { key, cert } = await generateSelfSigned();

let fake: ProxmoxFake;
let base: string;

beforeAll(async () => {
  fake = createProxmoxFake({ tls: { key, cert } });
  const port = await fake.listen(0);
  base = `https://127.0.0.1:${port}/api2/json`;
});

afterAll(async () => {
  await fake.close();
});

/** A token in the shape every real consumer presents. */
const TOKEN = 'PVEAPIToken=celilo@pve!e2e=00000000-0000-0000-0000-000000000000';

/** Consumers all skip verification; so does this. */
async function api(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${base}${path}`, {
    ...init,
    headers: { authorization: TOKEN, ...(init?.headers ?? {}) },
    tls: { rejectUnauthorized: false },
  } as RequestInit);
}
const json = async (path: string, init?: RequestInit) => (await api(path, init)).json();

const createBody = (vmid: number) =>
  new URLSearchParams({
    vmid: String(vmid),
    hostname: 'spike-host',
    cores: '2',
    memory: '1024',
    cpulimit: '0',
    onboot: '1',
    unprivileged: '1',
    start: '1',
    ostemplate: 'local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst',
    rootfs: 'local-lvm:8',
    net0: 'name=eth0,bridge=vmbr0,gw=10.0.20.1,ip=10.0.20.13/24,tag=20',
  }).toString();

/**
 * Each test creates its OWN vmid. Sharing one meant the second create hit a
 * duplicate and every later assertion in the file was reading state some
 * earlier test happened to leave behind.
 */
const createLxc = (vmid: number) =>
  api('/nodes/pve1/lxc', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: createBody(vmid),
  });

describe('the fake serves Proxmox over HTTPS', () => {
  test('every body is wrapped in the {data} envelope Proxmox uses', async () => {
    const body = (await json('/version')) as { data: { version: string } };

    expect(body.data.version).toBeString();
  });

  test('/access/users answers — the provider calls it before anything else', async () => {
    // Not /version, not /nodes. A fake that omits this fails at the first
    // request with no clue as to why.
    const body = (await json('/access/users?full=1')) as { data: Array<{ userid: string }> };

    expect(body.data.map((u) => u.userid)).toContain('root@pam');
  });

  test('/access/users includes the CALLER, whoever the token says they are', async () => {
    // The bug this catches got through unit tests and only appeared when a real
    // terraform apply ran against the packaged fake:
    //   Error: cannot get user (celilo@pve) permissions, the user does not exist
    // The provider looks up its own token's user and stops if absent. Making
    // every consumer separately declare the username they are already
    // presenting would be a trap visible only as that message.
    const body = (await json('/access/users?full=1')) as { data: Array<{ userid: string }> };

    expect(body.data.map((u) => u.userid)).toContain('celilo@pve');
  });

  test('/access/permissions returns enough permissions to not look separated', async () => {
    // Consumers infer privilege separation from the COUNT — celilo's
    // `service verify` treats fewer than 20 as a separated token and fails. A
    // fake returning only what it strictly needs is diagnosed as misconfigured
    // while being entirely sufficient.
    const body = (await json('/access/permissions?path=/')) as {
      data: Record<string, Record<string, number>>;
    };

    expect(Object.keys(body.data['/'] ?? {}).length).toBeGreaterThanOrEqual(20);
    expect(body.data['/']?.['VM.Allocate']).toBe(1);
  });
});

describe('userFromAuth', () => {
  test('reads the user out of a PVEAPIToken header', () => {
    expect(userFromAuth('PVEAPIToken=celilo@pve!e2e=secret')).toBe('celilo@pve');
    expect(userFromAuth('PVEAPIToken=root@pam!tf=secret')).toBe('root@pam');
  });

  test('returns nothing rather than guessing at a header it does not understand', () => {
    expect(userFromAuth(null)).toBeUndefined();
    expect(userFromAuth('Bearer abc')).toBeUndefined();
    // No realm: not a Proxmox user id, so not something to report as one.
    expect(userFromAuth('PVEAPIToken=nobody!t=secret')).toBeUndefined();
  });
});

describe('/cluster/resources honours ?type=', () => {
  // This filter is not a nicety. The provider does `guest["vmid"].(float64)` on
  // EVERY row it gets back from `?type=vm`, with no comma-ok — so a node row,
  // which has no vmid, panics the plugin.
  test('type=vm returns guests only, and every row carries a numeric vmid', async () => {
    await createLxc(301);
    const body = (await json('/cluster/resources?type=vm')) as {
      data: Array<{ type: string; vmid?: unknown }>;
    };

    expect(body.data.length).toBeGreaterThan(0);
    for (const row of body.data) {
      expect(row.type).not.toBe('node');
      expect(typeof row.vmid).toBe('number');
    }
  });

  test('unfiltered returns nodes AND guests together', async () => {
    // The other caller: celilo's own client reads node capacity and guest
    // placement from one unfiltered call. Both callers are right.
    const body = (await json('/cluster/resources')) as { data: Array<{ type: string }> };
    const kinds = new Set(body.data.map((r) => r.type));

    expect(kinds.has('node')).toBe(true);
    expect(kinds.has('lxc')).toBe(true);
  });

  test('type=node returns nodes only', async () => {
    const body = (await json('/cluster/resources?type=node')) as { data: Array<{ type: string }> };

    expect(body.data.every((r) => r.type === 'node')).toBe(true);
  });
});

describe('the LXC lifecycle', () => {
  test('a create is recorded and returns a pollable task', async () => {
    const body = (await (await createLxc(302)).json()) as { data: string };

    expect(body.data).toStartWith('UPID:pve1:');

    const task = (await json(`/nodes/pve1/tasks/${body.data}/status`)) as {
      data: { status: string; exitstatus: string };
    };
    expect(task.data.status).toBe('stopped');
    expect(task.data.exitstatus).toBe('OK');
  });

  test('the config read-back is re-typed, not echoed', async () => {
    // The whole reason config-types.ts exists — a verbatim echo panics the
    // provider on the first numeric field.
    await createLxc(303);
    const body = (await json('/nodes/pve1/lxc/303/config')) as {
      data: Record<string, unknown>;
    };

    expect(body.data.cores).toBe(2);
    expect(body.data.memory).toBe(1024);
    expect(body.data.cpulimit).toBe('0'); // string, deliberately
    expect(body.data.net0).toBe('name=eth0,bridge=vmbr0,gw=10.0.20.1,ip=10.0.20.13/24,tag=20');
  });

  /**
   * The wiring, not the function. `lxcReadBackConfig` has its own unit tests,
   * but the defect was that the HANDLER did not call it — and that shape fails
   * nowhere except against a real provider: the guest is created, then the plan
   * that follows dies on `mountpoint.0.file: expected type 'string', got
   * unconvertible type 'int', value: '10'` with the container already running.
   */
  test('a disk reads back as a volume reference, not the allocation request', async () => {
    await api('/nodes/pve1/lxc', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        vmid: '307',
        hostname: 'auth',
        ostemplate: 'local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst',
        rootfs: 'local-lvm:20',
        mp0: 'local-lvm:10,mp=/var/lib/authentik',
        net0: 'name=eth0,bridge=vmbr0,gw=10.0.20.1,ip=10.0.20.16/24,tag=20',
      }).toString(),
    });
    const body = (await json('/nodes/pve1/lxc/307/config')) as {
      data: Record<string, unknown>;
    };

    expect(body.data.rootfs).toBe('local-lvm:vm-307-disk-0,size=20G');
    expect(body.data.mp0).toBe('local-lvm:vm-307-disk-1,size=10G,mp=/var/lib/authentik');
  });

  test('a guest created with start=1 reports running', async () => {
    await createLxc(304);
    const body = (await json('/nodes/pve1/lxc/304/status/current')) as {
      data: { status: string };
    };

    expect(body.data.status).toBe('running');
  });

  test('a destroy removes it, and it stops appearing as a guest', async () => {
    await createLxc(305);
    await api('/nodes/pve1/lxc/305', { method: 'DELETE' });

    const body = (await json('/cluster/resources?type=vm')) as { data: Array<{ vmid: number }> };
    expect(body.data.find((g) => g.vmid === 305)).toBeUndefined();
  });

  test('a missing guest answers 500, the way Proxmox does — not 404', async () => {
    const response = await api('/nodes/pve1/lxc/9999/config');

    expect(response.status).toBe(500);
  });

  test('a duplicate vmid is refused the way Proxmox refuses it', async () => {
    // Found by a test sharing a vmid with another: the store threw on the
    // duplicate primary key and the caller got a non-JSON 500 it could not
    // interpret. Real Proxmox reports the collision.
    await createLxc(307);
    const response = await createLxc(307);
    const body = (await response.json()) as { errors: { vmid: string } };

    expect(response.status).toBe(500);
    expect(body.errors.vmid).toContain('already exists');
  });
});

describe('the provisioner seam', () => {
  test('create and destroy call out, so a caller can make the guest real', async () => {
    // The seam that keeps Docker — and every other caller-specific side effect —
    // out of this package.
    const created: number[] = [];
    const destroyed: number[] = [];
    const other = createProxmoxFake({
      tls: { key, cert },
      provisioner: {
        createGuest: (g) => void created.push(g.vmid),
        destroyGuest: (g) => void destroyed.push(g.vmid),
      },
    });
    const port = await other.listen(0);
    const at = `https://127.0.0.1:${port}/api2/json`;
    const call = (p: string, init?: RequestInit) =>
      fetch(`${at}${p}`, { ...init, tls: { rejectUnauthorized: false } } as RequestInit);

    await call('/nodes/pve1/lxc', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: createBody(203),
    });
    await call('/nodes/pve1/lxc/203', { method: 'DELETE' });
    await other.close();

    expect(created).toEqual([203]);
    expect(destroyed).toEqual([203]);
  });

  test('with no provisioner the fake is pure bookkeeping', async () => {
    // Enough to drive a Terraform provider end to end with nothing provisioned,
    // which is what makes these tests runnable without Docker.
    const body = (await (await createLxc(306)).json()) as { data: string };

    expect(body.data).toStartWith('UPID:');
  });
});

/** A throwaway self-signed pair, via the openssl already on the box. */
async function generateSelfSigned(): Promise<{ key: string; cert: string }> {
  const dir = `/tmp/terraform-fake-test-${process.pid}`;
  await Bun.$`mkdir -p ${dir}`.quiet();
  await Bun.$`openssl req -x509 -newkey rsa:2048 -keyout ${dir}/key.pem -out ${dir}/cert.pem -days 1 -nodes -subj /CN=proxmox.fake`.quiet();
  return {
    key: await Bun.file(`${dir}/key.pem`).text(),
    cert: await Bun.file(`${dir}/cert.pem`).text(),
  };
}
