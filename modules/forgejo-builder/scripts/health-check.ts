/**
 * health_check hook for the forgejo-builder module.
 *
 * SSHes into the builder VM and asserts (1) the systemd daemon is active,
 * (2) the runner is registered (.runner state file present), and (3) the Docker
 * daemon is up — the builder is useless for hermetic release builds / cele2e
 * without it.
 */
import { defineHook, execRunner, probe } from '@celilo/capabilities';
import type {
  DeployedSystem,
  HealthCheckItem,
  HealthCheckOutput,
  HookLogger,
  Runner,
} from '@celilo/capabilities';
import type { ForgejoBuilderConfig } from '../celilo/types';

export interface BuilderHealthDeps {
  run: Runner;
  config: ForgejoBuilderConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
}

export async function builderHealthCheck(deps: BuilderHealthDeps): Promise<HealthCheckOutput> {
  const system = deps.systems[0];
  if (!system) {
    return {
      status: 'unhealthy',
      checks: [
        {
          name: 'system',
          status: 'fail',
          message: 'No deployed system found for forgejo-builder',
        },
      ],
    };
  }

  const checks: HealthCheckItem[] = [];

  const unit = probe(system, { kind: 'systemd', unit: 'forgejo-builder.service' }, deps.run);
  checks.push({
    name: 'systemd_unit',
    status: unit.healthy ? 'pass' : 'fail',
    message: unit.healthy ? 'forgejo-builder.service is active' : unit.detail,
  });

  const reg = probe(
    system,
    {
      kind: 'command',
      command: 'test -f /var/lib/forgejo-builder/.runner && echo PRESENT || echo ABSENT',
      expectStdoutIncludes: 'PRESENT',
    },
    deps.run,
  );
  checks.push({
    name: 'registration',
    status: reg.healthy ? 'pass' : 'fail',
    message: reg.healthy
      ? 'builder is registered (.runner present)'
      : 'builder is not registered (.runner missing)',
  });

  const docker = probe(system, { kind: 'systemd', unit: 'docker' }, deps.run);
  checks.push({
    name: 'docker',
    status: docker.healthy ? 'pass' : 'fail',
    message: docker.healthy
      ? 'docker daemon is active'
      : `docker daemon is ${docker.detail} — builds/cele2e will fail`,
  });

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');
  return {
    status: hasFail ? 'unhealthy' : hasWarn ? 'degraded' : 'healthy',
    checks,
  };
}

export default defineHook<ForgejoBuilderConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  optional: [],
  handler: async ({ config, systems, logger }) =>
    builderHealthCheck({ run: execRunner, config, systems, logger }),
});
