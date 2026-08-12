/**
 * The suite must cover BOTH firewall topologies, and this is the gate that says so.
 *
 * celilo's firewall has two shapes and they exercise disjoint code:
 *
 *   `default`          greenwave holds the WAN; celilo's firewall is DOWNSTREAM
 *                      with only RFC1918 legs. It owns no external edge, so
 *                      `exposeService` delegates up the chain, inbound traffic
 *                      is DNAT'd twice, and egress must be translated by the
 *                      downstream box itself. THIS IS THE PRODUCTION SHAPE.
 *
 *   `direct-internet`  the firewall holds a public address and IS the edge. A
 *                      real deployment (a VPS firewall, or a bridged modem with
 *                      the Linux box doing PPPoE) but not the fleet's.
 *
 * `default` is the builder's default, so every test on `direct-internet` is an
 * explicit opt-out. Seventeen of them were, none stating a reason, which
 * concentrated the suite's coverage on the shape the fleet does not have — by
 * habit rather than by choice.
 *
 * That skew has already cost two production incidents, and the repo records
 * both in nearly the same words. `modules/iptables/e2e/downstream-egress-converge.test.ts`
 * exists because a `module deploy caddy` took the whole fleet offline, and its
 * header names the cause: the caddy tests all ran `direct-internet`, where the
 * renderer takes the WAN-MASQUERADE path, so nothing exercised the downstream
 * one. `packages/e2e/src/types.ts` records the same failure for `managementZone`
 * and the control-plane-network bug. One cause, twice: an assumption that is
 * accidentally true in every test because the suite only builds one shape.
 *
 * ── This gate's own weakness, stated where the next reader will hit it ──
 *
 * It is only as good as {@link TOPOLOGY_PATHS}. The gate proves that every
 * behaviour ON THAT LIST has a test running the topology that reaches it; it
 * cannot know about a behaviour nobody listed. **When you add a code path that
 * behaves differently under one topology, add it here in the same change.** A
 * green run of this file is not evidence that topology coverage is complete —
 * only that it has not regressed against what someone thought to write down.
 *
 * openspec: firewall-interface-classification §2 (design D9); closes celilo#673
 */

import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TopologyPreset } from '../src/types';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');

interface TopologyPath {
  /** Stable id, used in the failure message so a gap names itself. */
  id: string;
  /** The topology that is the ONLY one reaching this behaviour. */
  topology: TopologyPreset;
  /** What breaks if nothing exercises it. */
  why: string;
  /** Repo-relative test files that cover it. Each must run `topology`. */
  coveredBy: string[];
}

/**
 * The enumerated topology-specific behaviours (§2.1). Adding a row here is the
 * cheap half; the expensive half is a test that actually reaches it.
 */
const TOPOLOGY_PATHS: readonly TopologyPath[] = [
  {
    id: 'no-external-edge',
    topology: 'default',
    why: 'the firewall holds only RFC1918 legs and must report no external edge rather than nominating a private address',
    coveredBy: [
      'modules/iptables/e2e/downstream-egress-converge.test.ts',
      'modules/celilo-website/e2e/website-deploy-simple.test.ts',
    ],
  },
  {
    id: 'upstream-delegation',
    topology: 'default',
    why: "`exposeService` must delegate to the upstream firewall that owns the WAN and return ITS address, not the downstream box's zone-side IP",
    coveredBy: [
      'modules/celilo-website/e2e/website-deploy-simple.test.ts',
      'modules/caddy/e2e/caddy-multi-hostname.test.ts',
    ],
  },
  {
    id: 'two-hop-dnat',
    topology: 'default',
    why: "inbound public traffic is DNAT'd twice — greenwave to the firewall natIp, then the firewall to the service — and either hop can be missing while the other looks right",
    coveredBy: [
      'modules/celilo-website/e2e/website-deploy-simple.test.ts',
      'modules/forgejo/e2e/forgejo-deploy.test.ts',
    ],
  },
  {
    id: 'downstream-scoped-masquerade',
    topology: 'default',
    why: 'a downstream firewall must translate egress for itself; emitting only `-A FORWARD -o <uplink> -j ACCEPT` on the reasoning that "upstream does it" took the fleet offline on the next converge',
    coveredBy: ['modules/iptables/e2e/downstream-egress-converge.test.ts'],
  },
  {
    id: 'acme-via-upstream',
    topology: 'default',
    why: "ACME HTTP-01 validation has to arrive over the two-hop path, against the upstream's address, or a cert that issues in the sim will not issue on the fleet",
    coveredBy: [
      'modules/celilo-website/e2e/website-deploy-simple.test.ts',
      'modules/celilo-registry/e2e/registry-pipeline.test.ts',
    ],
  },
  {
    id: 'owns-external-edge',
    topology: 'direct-internet',
    why: 'a firewall that genuinely holds a public address must recognise it as the edge — a real deployment (VPS firewall, bridged modem) and the other branch of the classifier',
    coveredBy: ['modules/caddy/e2e/caddy-direct-internet.test.ts'],
  },
  {
    id: 'single-hop-dnat',
    topology: 'direct-internet',
    why: 'with the edge on the firewall itself, one DNAT lands public traffic on the service; nothing upstream is involved',
    coveredBy: ['modules/caddy/e2e/caddy-direct-internet.test.ts'],
  },
  {
    id: 'expose-without-delegation',
    topology: 'direct-internet',
    why: "`exposeService` must return the firewall's own public address directly, with no upstream provider present at all",
    coveredBy: ['modules/caddy/e2e/caddy-direct-internet.test.ts'],
  },
];

/**
 * The topology a test file builds. `default` is the builder's default, so a file
 * that names no topology is running `default` — which is the point of the
 * absent-means-default reading rather than demanding an explicit call.
 */
function declaredTopology(relPath: string): TopologyPreset | null {
  const full = join(REPO_ROOT, relPath);
  if (!existsSync(full)) return null;
  const source = readFileSync(full, 'utf-8');
  const match = source.match(/\.topology\(\s*'(default|direct-internet)'\s*\)/);
  return match ? (match[1] as TopologyPreset) : 'default';
}

describe('both firewall topologies stay covered', () => {
  test('the path list is not empty (the gate has something to check)', () => {
    // Without this, emptying TOPOLOGY_PATHS would make everything below
    // vacuously green — the failure mode a list-driven gate invites.
    expect(TOPOLOGY_PATHS.length).toBeGreaterThan(0);
  });

  test('both topologies appear in the list', () => {
    const topologies = new Set(TOPOLOGY_PATHS.map((p) => p.topology));
    expect([...topologies].sort()).toEqual(['default', 'direct-internet']);
  });

  test.each(TOPOLOGY_PATHS.map((p) => [p.id, p] as const))(
    '%s has a test running its topology',
    (_id, path) => {
      const resolved = path.coveredBy.map((file) => ({ file, topology: declaredTopology(file) }));

      const missingFiles = resolved.filter((r) => r.topology === null).map((r) => r.file);
      expect({ behaviour: path.id, missingFiles }).toEqual({
        behaviour: path.id,
        missingFiles: [],
      });

      const covering = resolved.filter((r) => r.topology === path.topology);
      if (covering.length === 0) {
        const ran = resolved.map((r) => `  ${r.file} → ${r.topology}`).join('\n');
        throw new Error(
          `No test covers "${path.id}" under the '${path.topology}' topology.
Why it matters: ${path.why}
Listed tests and the topology they actually run:
${ran}
Either restore the coverage or, if the behaviour is genuinely gone, delete its row from TOPOLOGY_PATHS in this file.`,
        );
      }
    },
  );
});
