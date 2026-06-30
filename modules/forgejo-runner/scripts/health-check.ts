/**
 * health_check hook for the forgejo-runner module.
 *
 * SSHes into the runner LXC and asserts (1) the systemd daemon is active and
 * (2) the runner is registered (.runner state file present).
 */
import { defineHook, execRunner, probe } from '@celilo/capabilities';
import type {
  DeployedSystem,
  HealthCheckItem,
  HealthCheckOutput,
  HookLogger,
  Runner,
} from '@celilo/capabilities';
import type { ForgejoRunnerConfig } from '../celilo/types';

export interface RunnerHealthDeps {
  run: Runner;
  config: ForgejoRunnerConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
}

export async function runnerHealthCheck(deps: RunnerHealthDeps): Promise<HealthCheckOutput> {
  const system = deps.systems[0];
  if (!system) {
    return {
      status: 'unhealthy',
      checks: [
        {
          name: 'system',
          status: 'fail',
          message: 'No deployed system found for forgejo-runner',
        },
      ],
    };
  }

  const checks: HealthCheckItem[] = [];

  const unit = probe(system, { kind: 'systemd', unit: 'forgejo-runner.service' }, deps.run);
  checks.push({
    name: 'systemd_unit',
    status: unit.healthy ? 'pass' : 'fail',
    message: unit.healthy ? 'forgejo-runner.service is active' : unit.detail,
  });

  const reg = probe(
    system,
    {
      kind: 'command',
      command: 'test -f /var/lib/forgejo-runner/.runner && echo PRESENT || echo ABSENT',
      expectStdoutIncludes: 'PRESENT',
    },
    deps.run,
  );
  checks.push({
    name: 'registration',
    status: reg.healthy ? 'pass' : 'fail',
    message: reg.healthy
      ? 'runner is registered (.runner present)'
      : 'runner is not registered (.runner missing)',
  });

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');
  return {
    status: hasFail ? 'unhealthy' : hasWarn ? 'degraded' : 'healthy',
    checks,
  };
}

export default defineHook<ForgejoRunnerConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  optional: [],
  handler: async ({ config, systems, logger }) =>
    runnerHealthCheck({ run: execRunner, config, systems, logger }),
});
