/**
 * The **app** and **posture** rungs.
 *
 * `app` verifies TLS to well-known destinations. `posture` reports the local
 * firewall state — it is deliberately NOT part of the causal ladder: a firewall
 * being enabled is normal and explains nothing on its own, but it is the first
 * thing worth knowing when a port comes back filtered.
 */

import { assess, skipped } from '../depth';
import { type CommandRunner, type Deadline, TOOL } from '../exec';
import { type Finding, finding, findingKey } from '../findings';
import type { Finding as F } from '../findings';
import { parseFirewallState } from '../parsers';
import { PROBE_TIMEOUT_MS, httpProbe } from '../probes';

export interface AppDeps {
  run: CommandRunner;
  deadline: Deadline;
  destinations?: readonly string[];
}

/** Well-known HTTPS destinations. Roles: "somewhere with a real cert chain". */
export const DEFAULT_DESTINATIONS = ['https://example.com'] as const;

/**
 * §4.6 — TLS chain verification.
 *
 * A chain that verifies against an *unexpected* issuer is reported as
 * interception, not as a failure: corporate middleboxes install their own root,
 * so the handshake succeeds and everything looks fine. Calling that "broken"
 * misses the point; naming it as interception is the diagnosis.
 */
export async function appRung(deps: AppDeps): Promise<Finding[]> {
  const destinations = deps.destinations ?? DEFAULT_DESTINATIONS;
  const findings: F[] = [];

  for (const url of destinations) {
    const result = await httpProbe(deps.run, { url }, deps.deadline.clamp(PROBE_TIMEOUT_MS.http));
    const probe = assess(url, skipped('l3', 'not probed for a URL'), skipped('l4'), result);
    const key = findingKey('app', url, 'tls');

    if (result.outcome === 'unexpected') {
      findings.push(
        finding({
          rung: 'app',
          key,
          severity: 'fault',
          title: `TLS to ${url} is being intercepted or does not verify`,
          detail: `${result.detail}. A handshake that completes against an unexpected issuer means something is terminating TLS in the middle — connections will look healthy while their contents are visible to a third party.`,
          depths: probe,
        }),
      );
      continue;
    }
    findings.push(
      finding({
        rung: 'app',
        key,
        severity: result.outcome === 'fail' ? 'fault' : 'info',
        title:
          result.outcome === 'fail' ? `${url} did not answer over TLS` : `TLS to ${url} verifies`,
        detail: result.detail,
        depths: probe,
      }),
    );
  }
  return findings;
}

/**
 * §4.7 — local firewall posture.
 *
 * Context for a filtered-port verdict from §2, never a fault on its own. The
 * packet filter needs root to read (`pfctl: /dev/pf: Permission denied`), so
 * that half is reported as unreadable rather than as absent — the same
 * distinction the overlay rung makes about `wg show`.
 */
export async function postureRung(deps: AppDeps): Promise<Finding[]> {
  const findings: F[] = [];

  const appFirewall = await deps.run(
    ['/usr/libexec/ApplicationFirewall/socketfilterfw', '--getglobalstate'],
    deps.deadline.clamp(PROBE_TIMEOUT_MS.tcp),
  );
  const enabled = parseFirewallState(appFirewall.stdout);
  findings.push(
    finding({
      rung: 'posture',
      key: findingKey('posture', 'application-firewall', 'state'),
      severity: 'info',
      title:
        enabled === null
          ? 'The application firewall state could not be read'
          : `The application firewall is ${enabled ? 'enabled' : 'disabled'}`,
      detail:
        enabled === true
          ? 'If a port came back filtered on this machine, this is the first thing that would explain it.'
          : enabled === false
            ? 'It is not filtering anything, so it does not explain a filtered port.'
            : 'No verdict — treat the application firewall as unknown, not as off.',
    }),
  );

  const pf = await deps.run([TOOL.pfctl, '-si'], deps.deadline.clamp(PROBE_TIMEOUT_MS.tcp));
  if (pf.code !== 0) {
    findings.push(
      finding({
        rung: 'posture',
        key: findingKey('posture', 'packet-filter', 'state'),
        severity: 'info',
        title: 'The packet filter could not be read',
        detail: `Reading pf requires privilege (${pf.stderr.trim() || 'permission denied'}), so a pf rule that would explain a filtered port is invisible to this run. Unknown, not absent.`,
        remediation: 'sudo pfctl -si   # and `sudo pfctl -sr` for the rules',
      }),
    );
  } else {
    findings.push(
      finding({
        rung: 'posture',
        key: findingKey('posture', 'packet-filter', 'state'),
        severity: 'info',
        title: `The packet filter is ${/Status:\s*Enabled/i.test(pf.stdout) ? 'enabled' : 'disabled'}`,
        detail: 'Read-only. wellspring never changes packet-filter rules.',
      }),
    );
  }
  return findings;
}
