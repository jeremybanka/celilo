/**
 * The Proxmox `/api2/json` surface, as MSW request handlers.
 *
 * The endpoint list is not a guess at the API — it is what `telmate/proxmox`
 * @3.0.2-rc07 and celilo's own client were *observed* to call across a full
 * create / no-op re-apply / destroy lifecycle. Anything Proxmox offers that
 * neither caller touches is deliberately absent; adding it would be inventing
 * fidelity nobody checks.
 *
 * Two behaviours here look like details and are not. Both were found by a
 * provider panic, and both are commented where they live:
 *   - the LXC config read-back must be re-typed (see `config-types.ts`);
 *   - `/cluster/resources` must honour `?type=`.
 */
import { http, HttpResponse } from 'msw';
import {
  lxcReadBackConfig,
  qemuReadBackConfig,
  typeLxcConfig,
  typeQemuConfig,
} from './config-types';
import { DuplicateGuestError, type FakeState, type GuestRecord } from './state';

const API = '/api2/json';

/** Proxmox wraps every successful body in `{ data: ... }`. */
const ok = (data: unknown) => HttpResponse.json({ data });

/**
 * A realistic NON-privilege-separated permission set.
 *
 * Deliberately long. Consumers exist that infer privilege separation from the
 * *count* — celilo's `service verify` treats fewer than 20 as a separated token
 * and fails — so a fake returning only the permissions it strictly needs is
 * diagnosed as misconfigured while being entirely sufficient.
 */
const FULL_PERMISSIONS = [
  'VM.Allocate',
  'VM.Audit',
  'VM.Backup',
  'VM.Clone',
  'VM.Config.CDROM',
  'VM.Config.CPU',
  'VM.Config.Cloudinit',
  'VM.Config.Disk',
  'VM.Config.HWType',
  'VM.Config.Memory',
  'VM.Config.Network',
  'VM.Config.Options',
  'VM.Console',
  'VM.Migrate',
  'VM.Monitor',
  'VM.PowerMgmt',
  'VM.Snapshot',
  'VM.Snapshot.Rollback',
  'Datastore.Allocate',
  'Datastore.AllocateSpace',
  'Datastore.AllocateTemplate',
  'Datastore.Audit',
  'Datastore.Replicate',
  'SDN.Allocate',
  'SDN.Audit',
  'SDN.Use',
  'Sys.Audit',
  'Sys.Console',
  'Sys.Incoming',
  'Sys.Modify',
  'Sys.PowerMgmt',
  'Sys.Syslog',
  'Pool.Allocate',
  'Pool.Audit',
  'Group.Allocate',
  'User.Modify',
  'Realm.Allocate',
  'Realm.AllocateUser',
  'Permissions.Modify',
  'Mapping.Audit',
  'Mapping.Modify',
  'Mapping.Use',
] as const;

/**
 * Called when the fake is asked to create or destroy a guest.
 *
 * This is the seam that keeps the package honest. The fake itself knows nothing
 * about Docker, networks or SSH; a caller that wants a create to produce a real
 * reachable host supplies it here. A caller that only wants to exercise a
 * Terraform provider supplies nothing.
 */
export interface Provisioner {
  createGuest?(guest: GuestRecord): Promise<void> | void;
  destroyGuest?(guest: GuestRecord): Promise<void> | void;
}

export interface HandlerOptions {
  state: FakeState;
  provisioner?: Provisioner;
  /** Returned by `GET /version`. */
  version?: { version: string; release: string };
  /**
   * Extra users listed by `GET /access/users`.
   *
   * The caller's OWN user never needs listing here — it is taken from the token
   * on the request. See `userFromAuth`.
   */
  users?: string[];
}

/**
 * The user a request authenticated as, from
 * `Authorization: PVEAPIToken=<user>@<realm>!<token>=<secret>`.
 *
 * This exists because a fake that does not know its own caller is a broken
 * fake. The Terraform provider looks the token's user up in `/access/users` and
 * refuses to proceed if it is absent:
 *
 *     Error: cannot get user (celilo@pve) permissions, the user does not exist
 *
 * Requiring every consumer to *also* declare the username they are already
 * presenting would be a trap that only shows up as that message, several
 * layers from the configuration that caused it. So the caller's user is always
 * reported.
 */
export function userFromAuth(authorization: string | null): string | undefined {
  if (!authorization?.startsWith('PVEAPIToken=')) return undefined;
  const credential = authorization.slice('PVEAPIToken='.length);
  const user = credential.split('!')[0];
  return user?.includes('@') ? user : undefined;
}

export function createProxmoxHandlers(options: HandlerOptions) {
  const { state, provisioner } = options;
  const version = options.version ?? { version: '8.2.2', release: '8.2' };
  const users = options.users ?? ['root@pam'];

  let taskCounter = 0;
  const upidFor = (kind: string, node: string, vmid: number): string => {
    taskCounter += 1;
    const id = taskCounter.toString(16).padStart(8, '0');
    return `UPID:${node}:${id}:00001234:66BF0000:${kind}:${vmid}:root@pam:`;
  };

  const findGuest = (vmid: number) => state.findGuest(vmid);

  return [
    // --- access -------------------------------------------------------------
    // The provider's FIRST call in every phase, before /version or /nodes.
    // The caller's own user is always included, whoever they turn out to be.
    http.get(`${API}/access/users`, ({ request }) => {
      const caller = userFromAuth(request.headers.get('authorization'));
      const listed = new Set([...users, ...(caller ? [caller] : [])]);
      return ok([...listed].map((userid) => ({ userid, enable: 1, expire: 0 })));
    }),

    http.get(`${API}/access/permissions`, () => {
      const granted: Record<string, number> = {};
      for (const permission of FULL_PERMISSIONS) granted[permission] = 1;
      return ok({ '/': granted });
    }),

    // Touched exactly once across a full lifecycle, during destroy.
    http.get(`${API}/version`, () => ok({ ...version, repoid: 'fake' })),

    // --- cluster ------------------------------------------------------------
    /**
     * The `type` filter is NOT optional, and the reason is a crash rather than
     * a nicety. The provider fetches this as `?type=vm` and then does
     * `guest["vmid"].(float64)` on EVERY row it gets back — no comma-ok
     * (proxmox-api-go config__guest.go, `GuestID.exists_Unsafe`). A node row has
     * no vmid, so returning nodes alongside guests panics the plugin.
     *
     * Meanwhile celilo's own client calls this UNFILTERED and depends on node
     * rows and guest rows arriving together. Both callers are right; honouring
     * the filter is what serves them both.
     */
    http.get(`${API}/cluster/resources`, ({ request }) => {
      const type = new URL(request.url).searchParams.get('type');
      const nodes = state.listNodes().map((n) => ({
        type: 'node',
        node: n.name,
        status: 'online',
        cpu: 0.05,
        maxcpu: n.cores,
        mem: Math.round(n.memoryBytes * 0.15),
        maxmem: n.memoryBytes,
        disk: Math.round(n.diskBytes * 0.1),
        maxdisk: n.diskBytes,
        uptime: 99999,
      }));
      const guests = state.listGuests().map((g) => ({
        type: g.kind,
        node: g.node,
        vmid: g.vmid,
        name: g.hostname,
        status: g.status,
        cpu: 0.01,
        maxcpu: Number(g.config.cores ?? 1),
        mem: 1e8,
        maxmem: Number(g.config.memory ?? 512) * 1024 * 1024,
        disk: 1e9,
        maxdisk: 8e9,
        uptime: g.status === 'running' ? 100 : 0,
      }));
      if (type === 'vm') return ok(guests);
      if (type === 'node') return ok(nodes);
      return ok([...nodes, ...guests]);
    }),

    http.get(`${API}/cluster/nextid`, () => ok(String(state.nextFreeVmid()))),

    /**
     * Real Proxmox answers this with a 500 for a guest that is not under HA
     * management, and the provider tolerates that — it asks three times and
     * carries on. An empty 200 would instead claim the guest IS HA-managed.
     */
    http.get(`${API}/cluster/ha/resources/:sid`, ({ params }) =>
      HttpResponse.json(
        { data: null, errors: { sid: `no such resource '${String(params.sid)}'` } },
        { status: 500 },
      ),
    ),

    http.get(`${API}/pools`, () => ok([])),

    // --- nodes and storage --------------------------------------------------
    http.get(`${API}/nodes`, () =>
      ok(
        state.listNodes().map((n) => ({
          node: n.name,
          status: 'online',
          type: 'node',
          maxcpu: n.cores,
          maxmem: n.memoryBytes,
          maxdisk: n.diskBytes,
          uptime: 99999,
        })),
      ),
    ),

    http.get(`${API}/nodes/:node/status`, () => ok({ uptime: 99999 })),

    http.get(`${API}/nodes/:node/storage`, () =>
      ok(
        state.listStorages().map((s) => ({
          storage: s.name,
          content: s.content,
          active: 1,
          enabled: 1,
          type: 'dir',
        })),
      ),
    ),

    http.get(`${API}/nodes/:node/storage/:storage/status`, () => ok({ active: 1, enabled: 1 })),

    http.get(`${API}/nodes/:node/storage/:storage/content`, ({ params }) => {
      const storage = String(params.storage);
      return ok([
        {
          volid: `${storage}:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst`,
          content: 'vztmpl',
          size: 100_000_000,
        },
      ]);
    }),

    /**
     * The appliance catalog (`pveam available`).
     *
     * Present because `service add proxmox` offers a template CHOICE from it.
     * Without it the command still works — it falls back to asking for a
     * filename — but the fallback is the degraded path, so a rig that only ever
     * exercises the fallback never tests the one operators actually see.
     *
     * `template` is the canonical filename INCLUDING the revision, because that
     * is the string `pveam download` accepts and constructing it by hand is a
     * known foot-gun (revisions move).
     */
    http.get(`${API}/nodes/:node/aplinfo`, () =>
      ok([
        {
          template: 'ubuntu-24.04-standard_24.04-2_amd64.tar.zst',
          package: 'ubuntu-24.04-standard',
          version: '24.04-2',
          os: 'ubuntu',
          section: 'system',
          headline: 'Ubuntu 24.04 Noble (standard)',
        },
        {
          template: 'ubuntu-22.04-standard_22.04-1_amd64.tar.zst',
          package: 'ubuntu-22.04-standard',
          version: '22.04-1',
          os: 'ubuntu',
          section: 'system',
          headline: 'Ubuntu 22.04 Jammy (standard)',
        },
      ]),
    ),

    /** Starting a template download; answers with a task to poll, like the real one. */
    http.post(`${API}/nodes/:node/aplinfo`, ({ params }) =>
      ok(upidFor('download', String(params.node), 0)),
    ),

    // --- QEMU (VM) ----------------------------------------------------------
    /**
     * QEMU guests on a node, template flag included.
     *
     * `service add proxmox` reads this to offer VM templates, and the provider
     * needs a template to exist before a clone can resolve.
     */
    http.get(`${API}/nodes/:node/qemu`, ({ params }) =>
      ok(
        state
          .listGuests()
          .filter((g) => g.node === String(params.node) && g.kind === 'qemu')
          .map((g) => ({
            vmid: g.vmid,
            name: g.hostname,
            status: g.status,
            template: g.config.template === '1' ? 1 : 0,
          })),
      ),
    ),

    /**
     * Clone a VM from a template. This is the ONLY way celilo creates a VM —
     * both `vm-smoke` and `forgejo-builder` declare `clone = <template name>`,
     * never a bare create.
     *
     * The provider finds the SOURCE by name through `/cluster/resources?type=vm`
     * and then posts here against the source's vmid, so a template must exist as
     * a guest row or the plan fails with `no guest with name '<x>' found` before
     * any request reaches this route. Measured, not assumed — see the group 6
     * spike.
     */
    http.post(`${API}/nodes/:node/qemu/:vmid/clone`, async ({ params, request }) => {
      const node = String(params.node);
      const sourceVmid = Number(params.vmid);
      const source = findGuest(sourceVmid);
      if (!source) return notFound(String(sourceVmid));

      const body = Object.fromEntries(new URLSearchParams(await request.text())) as Record<
        string,
        string
      >;
      const vmid = Number(body.newid);

      // The clone inherits the template's config, which is what makes a clone a
      // clone: cores, memory and disks come from the source unless overridden.
      const guest: GuestRecord = {
        vmid,
        node: body.target ?? node,
        kind: 'qemu',
        hostname: body.name ?? `vm-${vmid}`,
        // A clone is created stopped; the provider starts it separately.
        status: 'stopped',
        config: { ...source.config, template: '0', name: body.name ?? '' },
      };

      try {
        state.addGuest(guest);
      } catch (error) {
        if (error instanceof DuplicateGuestError) {
          return HttpResponse.json(
            { data: null, errors: { vmid: `VM ${vmid} already exists on node '${node}'` } },
            { status: 500 },
          );
        }
        throw error;
      }

      await provisioner?.createGuest?.(guest);
      return ok(upidFor('qmclone', node, vmid));
    }),

    http.get(`${API}/nodes/:node/qemu/:vmid/config`, ({ params }) => {
      const guest = findGuest(Number(params.vmid));
      if (!guest) return notFound(String(params.vmid));
      // Same re-typing rule as LXC — the provider type-asserts without comma-ok.
      return ok({
        ...typeQemuConfig(qemuReadBackConfig(guest.config, guest.vmid)),
        name: guest.hostname,
        digest: 'fake',
      });
    }),

    http.put(`${API}/nodes/:node/qemu/:vmid/config`, async ({ params, request }) => {
      const vmid = Number(params.vmid);
      const guest = findGuest(vmid);
      if (!guest) return notFound(String(vmid));
      const update = Object.fromEntries(new URLSearchParams(await request.text())) as Record<
        string,
        string
      >;
      state.updateGuest(vmid, { config: { ...guest.config, ...update } });
      return ok(null);
    }),

    /**
     * Pending configuration changes.
     *
     * VM-only: the provider PUTs config and then POLLS here until nothing is
     * pending, because a running VM applies some changes only at next boot. The
     * LXC path has no equivalent, which is why this appears in group 6 and not
     * before.
     *
     * Every entry is reported as already applied — a `pending` field is what
     * marks one as NOT applied, so omitting it is how the fake says "the change
     * landed". A fake that always reported something pending would hang the
     * provider in its poll loop rather than fail.
     */
    http.get(`${API}/nodes/:node/qemu/:vmid/pending`, ({ params }) => {
      const guest = findGuest(Number(params.vmid));
      if (!guest) return notFound(String(params.vmid));
      return ok(
        Object.entries(typeQemuConfig(qemuReadBackConfig(guest.config, guest.vmid))).map(
          ([key, value]) => ({ key, value }),
        ),
      );
    }),

    /**
     * The QEMU guest agent's interface list.
     *
     * This is how a VM's address is DISCOVERED, and it is the sharpest
     * difference from the LXC path: an LXC's address is in `net0`, which the
     * caller supplied, whereas a VM's is whatever the guest reports once it has
     * booted. The provider polls here after start and blocks until it gets one.
     *
     * The address is derived from `ipconfig0` — the cloud-init setting celilo
     * wrote — so the fake reports back what the guest was actually told to use,
     * rather than inventing an address (D4: the simulator accepts, never
     * invents). Loopback is included because a real agent reports it and the
     * provider has to skip it.
     */
    http.get(`${API}/nodes/:node/qemu/:vmid/agent/network-get-interfaces`, ({ params }) => {
      const guest = findGuest(Number(params.vmid));
      if (!guest) return notFound(String(params.vmid));

      const ipconfig = guest.config.ipconfig0 ?? '';
      const cidr = /(?:^|,)ip=([^,]+)/.exec(ipconfig)?.[1] ?? '';
      const [address, prefix] = cidr.split('/');

      return ok({
        result: [
          {
            name: 'lo',
            'hardware-address': '00:00:00:00:00:00',
            'ip-addresses': [{ 'ip-address': '127.0.0.1', 'ip-address-type': 'ipv4', prefix: 8 }],
          },
          {
            name: 'eth0',
            'hardware-address': 'aa:bb:cc:dd:ee:ff',
            'ip-addresses': address
              ? [
                  {
                    'ip-address': address,
                    'ip-address-type': 'ipv4',
                    prefix: Number(prefix ?? 24),
                  },
                ]
              : [],
          },
        ],
      });
    }),

    http.get(`${API}/nodes/:node/qemu/:vmid/status/current`, ({ params }) => {
      const guest = findGuest(Number(params.vmid));
      if (!guest) return notFound(String(params.vmid));
      return ok({ status: guest.status, vmid: guest.vmid, name: guest.hostname });
    }),

    http.post(`${API}/nodes/:node/qemu/:vmid/status/:action`, ({ params }) => {
      const vmid = Number(params.vmid);
      const action = String(params.action);
      if (!findGuest(vmid)) return notFound(String(vmid));
      state.updateGuest(vmid, { status: action === 'start' ? 'running' : 'stopped' });
      return ok(upidFor(`qm${action}`, String(params.node), vmid));
    }),

    /**
     * Disk resize.
     *
     * Called on the REFRESH path, not just on a real size change: the provider
     * reconciles declared disk size against state on every plan, so a fake
     * without this route fails the no-op re-apply with a bare 404 while the
     * create succeeds — the exact asymmetry group 1 built the re-apply case to
     * catch.
     */
    http.put(`${API}/nodes/:node/qemu/:vmid/resize`, async ({ params, request }) => {
      const vmid = Number(params.vmid);
      const guest = findGuest(vmid);
      if (!guest) return notFound(String(vmid));
      const body = Object.fromEntries(new URLSearchParams(await request.text())) as Record<
        string,
        string
      >;
      const disk = body.disk ?? '';
      const size = body.size ?? '';
      if (disk && size) {
        // Record it, so a read-back reflects the resize rather than silently
        // reporting the old size and provoking a permanent diff.
        state.updateGuest(vmid, { config: { ...guest.config, [disk]: size } });
      }
      return ok(upidFor('qmresize', String(params.node), vmid));
    }),

    http.delete(`${API}/nodes/:node/qemu/:vmid`, async ({ params }) => {
      const vmid = Number(params.vmid);
      const guest = findGuest(vmid);
      if (!guest) return notFound(String(vmid));
      await provisioner?.destroyGuest?.(guest);
      state.removeGuest(vmid);
      return ok(upidFor('qmdestroy', String(params.node), vmid));
    }),

    // --- LXC lifecycle ------------------------------------------------------
    http.get(`${API}/nodes/:node/lxc`, ({ params }) =>
      ok(
        state
          .listGuests()
          .filter((g) => g.node === String(params.node) && g.kind === 'lxc')
          .map((g) => ({ vmid: g.vmid, name: g.hostname, status: g.status, type: 'lxc' })),
      ),
    ),

    http.post(`${API}/nodes/:node/lxc`, async ({ params, request }) => {
      const node = String(params.node);
      const config = Object.fromEntries(new URLSearchParams(await request.text())) as Record<
        string,
        string
      >;
      const vmid = Number(config.vmid);
      const hostname = config.hostname ?? '';
      // `start=1` on the create means the guest is running once it exists.
      const status = config.start === '1' ? 'running' : 'stopped';

      const guest: GuestRecord = { vmid, node, kind: 'lxc', hostname, status, config };

      try {
        state.addGuest(guest);
      } catch (error) {
        // Proxmox refuses a duplicate vmid with an error rather than throwing
        // something the caller cannot interpret. Answer the way it does.
        if (error instanceof DuplicateGuestError) {
          return HttpResponse.json(
            { data: null, errors: { vmid: `CT ${vmid} already exists on node '${node}'` } },
            { status: 500 },
          );
        }
        throw error;
      }

      await provisioner?.createGuest?.(guest);

      return ok(upidFor('vzcreate', node, vmid));
    }),

    http.get(`${API}/nodes/:node/lxc/:vmid/config`, ({ params }) => {
      const guest = findGuest(Number(params.vmid));
      if (!guest) return notFound(String(params.vmid));
      // Re-typed AND materialized, not echoed: see config-types.ts. Echoing the
      // form-encoded create body back panics the provider on its numeric
      // fields, and echoing the disk ALLOCATION request rather than the volume
      // reference a read returns fails the provider's type assertion on
      // `mountpoint.0.file` — after the guest has already been created.
      return ok({
        ...typeLxcConfig(lxcReadBackConfig(guest.config, guest.vmid)),
        hostname: guest.hostname,
        digest: 'fake',
      });
    }),

    http.put(`${API}/nodes/:node/lxc/:vmid/config`, async ({ params, request }) => {
      const vmid = Number(params.vmid);
      const guest = findGuest(vmid);
      if (!guest) return notFound(String(vmid));
      const update = Object.fromEntries(new URLSearchParams(await request.text())) as Record<
        string,
        string
      >;
      state.updateGuest(vmid, { config: { ...guest.config, ...update } });
      return ok(null);
    }),

    http.get(`${API}/nodes/:node/lxc/:vmid/status/current`, ({ params }) => {
      const guest = findGuest(Number(params.vmid));
      if (!guest) return notFound(String(params.vmid));
      return ok({
        vmid: guest.vmid,
        name: guest.hostname,
        status: guest.status,
        uptime: guest.status === 'running' ? 100 : 0,
      });
    }),

    http.post(`${API}/nodes/:node/lxc/:vmid/status/:action`, ({ params }) => {
      const vmid = Number(params.vmid);
      const action = String(params.action);
      const guest = findGuest(vmid);
      if (!guest) return notFound(String(vmid));
      state.updateGuest(vmid, { status: action === 'start' ? 'running' : 'stopped' });
      return ok(upidFor(`vz${action}`, String(params.node), vmid));
    }),

    http.delete(`${API}/nodes/:node/lxc/:vmid`, async ({ params }) => {
      const vmid = Number(params.vmid);
      const guest = findGuest(vmid);
      if (!guest) return notFound(String(vmid));
      await provisioner?.destroyGuest?.(guest);
      state.removeGuest(vmid);
      return ok(upidFor('vzdestroy', String(params.node), vmid));
    }),

    // --- tasks --------------------------------------------------------------
    /**
     * Every mutating call returns a UPID the caller then polls. The fake
     * completes work synchronously, so a task is always already done.
     *
     * The provider sends the UPID RAW — colons and all, not percent-encoded —
     * which the path pattern handles either way.
     */
    http.get(`${API}/nodes/:node/tasks/:upid/status`, ({ params }) =>
      ok({
        upid: String(params.upid),
        status: 'stopped',
        exitstatus: 'OK',
        node: String(params.node),
      }),
    ),
  ];
}

/** Proxmox answers a missing guest with a 500, not a 404. */
function notFound(vmid: string) {
  return HttpResponse.json(
    { data: null, errors: { vmid: `Configuration file for ${vmid} does not exist` } },
    { status: 500 },
  );
}
