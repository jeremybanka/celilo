/**
 * Storage stickiness — a redeploy must never propose destroying a container
 * whose storage predates a service-default change.
 *
 * Regression for the celilo-registry case: lxc 204 was created on `local-lvm`,
 * the proxmox-home-lab service default later became `datacenter`, and a routine
 * `module deploy` regenerated terraform with the NEW default. Terraform then
 * planned `~ storage = "local-lvm" -> "datacenter" # forces replacement`
 * (1 to add, 1 to destroy) on a live registry — refused by the create-only
 * safety guard, which is correct, but the plan should never have proposed it.
 *
 * The assertion is on the generated terraform because that IS the plan input:
 * the `storage` terraform sees is exactly what decides replace-vs-no-op.
 * Sibling of the ISS-0090 placement stickiness.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homebridgeModule } from '../../src/test-utils/module-fixtures';

type HomebridgeModuleFixture = Awaited<ReturnType<typeof homebridgeModule>>;

/** The service default the fixture creates containers on. */
const CREATED_ON = 'local-lvm';
/** What the operator later changes the service default to. */
const DRIFTED_TO = 'datacenter';

/** Rewrite the mock Proxmox service's default storage, as `service config set` would. */
async function setServiceDefaultStorage(dbPath: string, storage: string): Promise<void> {
  const { getDb } = await import('../../src/db/client');
  const { containerServices } = await import('../../src/db/schema');
  const { eq } = await import('drizzle-orm');
  const original = process.env.CELILO_DB_PATH;
  process.env.CELILO_DB_PATH = dbPath;
  try {
    const db = getDb();
    const service = await db
      .select()
      .from(containerServices)
      .where(eq(containerServices.id, 'test-proxmox'))
      .get();
    if (!service) throw new Error('mock proxmox service missing');
    await db
      .update(containerServices)
      .set({ providerConfig: { ...(service.providerConfig as object), storage } })
      .where(eq(containerServices.id, 'test-proxmox'));
  } finally {
    process.env.CELILO_DB_PATH = original;
  }
}

describe('storage stickiness on redeploy', () => {
  let fixture: HomebridgeModuleFixture;
  let terraformDir: string;
  let statePath: string;

  const generatedStorage = (): string[] =>
    [...readFileSync(join(terraformDir, 'main.tf'), 'utf-8').matchAll(/storage\s*=\s*"([^"]+)"/g)]
      .map((m) => m[1])
      .filter((s): s is string => s !== undefined);

  beforeAll(async () => {
    fixture = await homebridgeModule({
      generated: true,
      withSystemConfig: true,
      withMockInfrastructure: true,
    });
    terraformDir = join(
      fixture.context.dataDir,
      'modules',
      fixture.moduleId,
      'generated',
      'terraform',
    );
    statePath = join(terraformDir, 'terraform.tfstate');
  }, 60000);

  afterAll(async () => {
    await fixture.cleanup();
  });

  test('a first create uses the service default storage', () => {
    expect(generatedStorage()).toContain(CREATED_ON);
  });

  test('a redeploy keeps the storage the container was created on', async () => {
    // The container exists on CREATED_ON, recorded in terraform state...
    writeFileSync(
      statePath,
      JSON.stringify({
        version: 4,
        resources: [
          {
            type: 'proxmox_lxc',
            instances: [
              {
                attributes: {
                  id: 'pve/lxc/200',
                  target_node: 'pve',
                  rootfs: [{ storage: CREATED_ON, volume: `${CREATED_ON}:vm-200-disk-0` }],
                },
              },
            ],
          },
        ],
      }),
    );
    // ...and the operator changes the service default afterwards.
    await setServiceDefaultStorage(fixture.context.dbPath, DRIFTED_TO);

    (await fixture.cli.run(`module generate ${fixture.moduleId}`)).expectSuccess();

    const storages = generatedStorage();
    expect(storages).toContain(CREATED_ON);
    expect(storages).not.toContain(DRIFTED_TO);
  }, 60000);

  test('a NEW container still gets the changed service default', async () => {
    // No terraform state = nothing deployed yet, so the default governs.
    rmSync(statePath, { force: true });

    (await fixture.cli.run(`module generate ${fixture.moduleId}`)).expectSuccess();

    expect(generatedStorage()).toContain(DRIFTED_TO);
  }, 60000);
});
