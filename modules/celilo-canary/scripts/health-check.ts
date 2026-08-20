import type {
  DeployedSystem,
  HealthCheckItem,
  HealthCheckOutput,
  HookLogger,
  Runner,
} from '@celilo/capabilities';
import { defineHook, execRunner, probe } from '@celilo/capabilities';
import type { CeliloCanaryConfig } from '../celilo/types';

export interface CanaryHealthDeps {
  run: Runner;
  config: CeliloCanaryConfig;
  systems: DeployedSystem[];
  logger: HookLogger;
}

export async function checkCanary(deps: CanaryHealthDeps): Promise<HealthCheckOutput> {
  const { run, config, systems, logger } = deps;
  const system = systems[0];
  if (!system) {
    return {
      status: 'unhealthy',
      checks: [{ name: 'config', status: 'fail', message: 'No deployed system found' }],
    };
  }

  const checks: HealthCheckItem[] = [];
  const service = probe(system, { kind: 'systemd', unit: 'nginx.service' }, run);
  checks.push({
    name: 'nginx_service',
    status: service.healthy ? 'pass' : 'fail',
    message: service.healthy ? 'nginx.service is active' : service.detail,
  });

  const port = config.listen_port ?? 8080;
  const endpoint = probe(system, { kind: 'http', url: `http://localhost:${port}/healthz` }, run);
  checks.push({
    name: 'health_endpoint',
    status: endpoint.healthy ? 'pass' : 'fail',
    message: endpoint.healthy ? `HTTP health endpoint is responding on :${port}` : endpoint.detail,
  });

  const status = checks.some((check) => check.status === 'fail') ? 'unhealthy' : 'healthy';
  logger.info(`Celilo canary health: ${status}`);
  return { status, checks };
}

export default defineHook<CeliloCanaryConfig, ['private_web'], [], 'health_check'>({
  hook: 'health_check',
  requires: ['private_web'],
  optional: [],
  handler: async ({ config, systems, logger }) =>
    checkCanary({ run: execRunner, config, systems, logger }),
});
