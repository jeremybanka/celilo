/**
 * health_check hook for the forgejo-runner module.
 *
 * SSHes into the runner LXC and asserts (1) the systemd daemon is active and
 * (2) the runner is registered (.runner state file present).
 */
import { defineHook, execRunner } from '@celilo/capabilities';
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
  const containerIp = deps.systems[0]?.ipv4_address ?? '';
  if (!containerIp) {
    return {
      status: 'unhealthy',
      checks: [
        { name: 'system', status: 'fail', message: 'No deployed system found for forgejo-runner' },
      ],
    };
  }

  const ssh = (remoteCmd: string) =>
    deps.run(
      `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${containerIp} "${remoteCmd}"`,
    );

  const checks: HealthCheckItem[] = [];

  const unit = ssh('systemctl is-active forgejo-runner.service');
  const active = unit.stdout.trim() === 'active';
  checks.push({
    name: 'systemd_unit',
    status: active ? 'pass' : 'fail',
    message: active
      ? 'forgejo-runner.service is active'
      : `forgejo-runner.service is ${unit.stdout.trim() || 'inactive'}`,
  });

  const reg = ssh('test -f /var/lib/forgejo-runner/.runner && echo PRESENT || echo ABSENT');
  const registered = reg.stdout.includes('PRESENT');
  checks.push({
    name: 'registration',
    status: registered ? 'pass' : 'fail',
    message: registered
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
