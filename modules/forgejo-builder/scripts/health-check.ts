/**
 * health_check hook for the forgejo-builder module.
 *
 * SSHes into the builder VM and asserts (1) the systemd daemon is active,
 * (2) the runner is registered (.runner state file present), and (3) the Docker
 * daemon is up — the builder is useless for hermetic release builds / cele2e
 * without it.
 */
import { defineHook, execRunner } from '@celilo/capabilities';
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
  const vmIp = deps.systems[0]?.ipv4_address ?? '';
  if (!vmIp) {
    return {
      status: 'unhealthy',
      checks: [
        { name: 'system', status: 'fail', message: 'No deployed system found for forgejo-builder' },
      ],
    };
  }

  const ssh = (remoteCmd: string) =>
    deps.run(`ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${vmIp} "${remoteCmd}"`);

  const checks: HealthCheckItem[] = [];

  const unit = ssh('systemctl is-active forgejo-builder.service');
  const active = unit.stdout.trim() === 'active';
  checks.push({
    name: 'systemd_unit',
    status: active ? 'pass' : 'fail',
    message: active
      ? 'forgejo-builder.service is active'
      : `forgejo-builder.service is ${unit.stdout.trim() || 'inactive'}`,
  });

  const reg = ssh('test -f /var/lib/forgejo-builder/.runner && echo PRESENT || echo ABSENT');
  const registered = reg.stdout.includes('PRESENT');
  checks.push({
    name: 'registration',
    status: registered ? 'pass' : 'fail',
    message: registered
      ? 'builder is registered (.runner present)'
      : 'builder is not registered (.runner missing)',
  });

  const docker = ssh('systemctl is-active docker');
  const dockerUp = docker.stdout.trim() === 'active';
  checks.push({
    name: 'docker',
    status: dockerUp ? 'pass' : 'fail',
    message: dockerUp
      ? 'docker daemon is active'
      : `docker daemon is ${docker.stdout.trim() || 'inactive'} — builds/cele2e will fail`,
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
