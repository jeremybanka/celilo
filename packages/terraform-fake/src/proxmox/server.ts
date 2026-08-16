import https from 'node:https';
import type { AddressInfo } from 'node:net';
/**
 * Serve the Proxmox handlers over real HTTPS.
 *
 * TLS is not optional decoration. Proxmox's API is HTTPS-only on 8006, callers
 * build `https://host:8006/api2/json`, and the Terraform provider sets
 * `pm_tls_insecure` rather than plain HTTP — so a fake listening on HTTP is a
 * fake nothing will talk to. `@mswjs/http-middleware`'s own `createServer`
 * gives plain HTTP, which is why the middleware is mounted on a Node HTTPS
 * server here instead.
 */
import { createMiddleware } from '@mswjs/http-middleware';
import express from 'express';
import { type Provisioner, createProxmoxHandlers } from './handlers';
import { FakeState, type NodeSpec, type StorageSpec } from './state';

export interface ProxmoxFakeOptions {
  /** PEM key and certificate. Self-signed is expected; every caller skips verification. */
  tls: { key: string | Buffer; cert: string | Buffer };
  /** Nodes the fake reports. Names must match what callers use as `target_node`. */
  nodes?: NodeSpec[];
  storages?: StorageSpec[];
  users?: string[];
  version?: { version: string; release: string };
  /**
   * Side effects for create and destroy. Omit it and the fake is pure
   * bookkeeping — enough to drive a Terraform provider end to end, with nothing
   * actually provisioned.
   */
  provisioner?: Provisioner;
}

export interface ProxmoxFake {
  /** Begin listening. Port 0 picks a free one; the resolved port is returned. */
  listen(port: number): Promise<number>;
  close(): Promise<void>;
  /** The state store, for seeding fixtures or asserting on what a run produced. */
  state: FakeState;
}

const DEFAULT_NODES: NodeSpec[] = [
  { name: 'pve1', cores: 8, memoryBytes: 16 * 1024 ** 3, diskBytes: 500 * 1024 ** 3 },
];

const DEFAULT_STORAGES: StorageSpec[] = [
  { name: 'local', content: 'vztmpl,iso,backup,import' },
  { name: 'local-lvm', content: 'images,rootdir' },
];

export function createProxmoxFake(options: ProxmoxFakeOptions): ProxmoxFake {
  const state = new FakeState(options.nodes ?? DEFAULT_NODES, options.storages ?? DEFAULT_STORAGES);

  const handlers = createProxmoxHandlers({
    state,
    provisioner: options.provisioner,
    users: options.users,
    version: options.version,
  });

  const app = express();
  app.use(createMiddleware(...handlers));

  const server = https.createServer({ key: options.tls.key, cert: options.tls.cert }, app);

  return {
    state,
    listen: (port) =>
      new Promise<number>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, () => resolve((server.address() as AddressInfo).port));
      }),
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
