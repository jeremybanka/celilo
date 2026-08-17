/**
 * The ingress wiring, and the two things it must never become (celilo#879).
 *
 * This module used to be pinned into the `internal` zone by a manifest comment
 * claiming a dmz-resident private ingress "would be unreachable by the only
 * consumers it exists for". The claim conflated a PUBLIC port-forward with an
 * INTERNAL-SIDE ingress IP. Moving to `dmz` without wiring the second would
 * have made the claim true, so these are the assertions that stop it:
 *
 *   - `exposeService` is called, and ALWAYS with `ingressIp` set. Delete that
 *     field and the firewall renders a DNAT on the EXTERNAL interface — the
 *     private ingress becomes publicly reachable, silently.
 *   - the internal record hands LAN clients the ingress IP and in-zone clients
 *     the dmz address. Drop the split and one of the two audiences resolves an
 *     address it has no route to.
 *
 * Both fail if the wiring is removed; neither needs a container.
 */

import { describe, expect, test } from 'bun:test';
import type {
  DeployedSystem,
  DnsRecordRequest,
  ExposeServiceRequest,
  HookLogger,
  RunResult,
} from '@celilo/capabilities';
import type { CaddyInternalConfig } from '../celilo/types';
import { caddyInternalSetup } from './setup-network';

/** The ingress's own address, in `dmz` where the module now lives. */
const DMZ_IP = '10.226.10.60';
/** The IPAM-allocated `internal`-subnet address the firewall DNATs to it. */
const INGRESS_IP = '10.226.1.151';
const FQDN = 'vpn.iamtheinternet.org';

const systems: DeployedSystem[] = [{ ipv4_address: DMZ_IP } as DeployedSystem];

const logger: HookLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  success: () => {},
};

const config = (over: Partial<CaddyInternalConfig> = {}): CaddyInternalConfig =>
  ({
    hostname: 'caddy-int',
    hostnames: [FQDN],
    routes: [],
    ingress_ip: INGRESS_IP,
    ...over,
  }) as CaddyInternalConfig;

interface Harness {
  exposed: ExposeServiceRequest[];
  records: DnsRecordRequest[];
  run: () => Promise<void>;
}

function harness(over: Partial<CaddyInternalConfig> = {}, withFirewall = true): Harness {
  const exposed: ExposeServiceRequest[] = [];
  const records: DnsRecordRequest[] = [];
  const firewall = {
    async exposeService(request: ExposeServiceRequest) {
      exposed.push(request);
      return { externalIp: INGRESS_IP, natIp: INGRESS_IP };
    },
    async listExposedServices() {
      return [];
    },
  };
  return {
    exposed,
    records,
    run: () =>
      caddyInternalSetup({
        config: config(over),
        systems,
        logger,
        capabilities: {
          dns_internal: {
            async registerRecord(request: DnsRecordRequest) {
              records.push(request);
            },
            async deleteRecord() {},
          },
          ...(withFirewall ? { firewall } : {}),
        },
        // Every host command succeeds, and the CA read returns a PEM so the
        // hook's wait-for-CA step completes without a container.
        run: (): RunResult => ({
          ok: true,
          stdout: '-----BEGIN CERTIFICATE-----\nx\n-----END CERTIFICATE-----',
          stderr: '',
        }),
      }),
  };
}

describe('the ingress is exposed on its own internal address, never publicly', () => {
  test('exposeService carries ingressIp — the field that keeps the DNAT internal', async () => {
    const h = harness();
    await h.run();

    expect(h.exposed).toHaveLength(1);
    expect(h.exposed[0]?.ingressIp).toBe(INGRESS_IP);
    expect(h.exposed[0]?.internalIp).toBe(DMZ_IP);
    expect(h.exposed[0]?.ports).toEqual([80, 443]);
  });

  test('no forward is ever requested without one', async () => {
    // The negative half. `exposeService` with `ingressIp` omitted renders an
    // interface-scoped DNAT on the firewall's EXTERNAL address, which is the
    // one outcome this module must never produce.
    const h = harness();
    await h.run();

    expect(h.exposed.every((request) => !!request.ingressIp)).toBe(true);
  });

  test('no ingress IP allocated → no forward at all, and the deploy still finishes', async () => {
    // Better to serve only the zones that can already route here than to fall
    // back to a shared public forward.
    const h = harness({ ingress_ip: undefined });
    await h.run();

    expect(h.exposed).toEqual([]);
  });

  test('an allocated ingress IP with no firewall provider is a warning, not a forward', async () => {
    const h = harness({}, false);
    await h.run();

    expect(h.exposed).toEqual([]);
  });
});

describe('internal DNS answers each audience an address it can route to', () => {
  test('LAN clients get the ingress IP, in-zone clients get the dmz address', async () => {
    const h = harness();
    await h.run();

    expect(h.records).toHaveLength(1);
    expect(h.records[0]?.host).toBe(FQDN);
    expect(h.records[0]?.value).toBe(INGRESS_IP);
    expect(h.records[0]?.zoneRoutableValue).toBe(DMZ_IP);
  });

  test('with no ingress IP there is one answer, and no pointless view override', async () => {
    const h = harness({ ingress_ip: undefined });
    await h.run();

    expect(h.records[0]?.value).toBe(DMZ_IP);
    expect(h.records[0]?.zoneRoutableValue).toBeUndefined();
  });
});
