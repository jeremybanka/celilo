import type { WebRoute } from '../../../backend/src/db/schema';

export interface CaddyfileConfig {
  hostname: string;
  primaryDomain: string;
  email: string;
  acmeCa?: string;
}

export function generateCaddyfile(routes: WebRoute[], config: CaddyfileConfig): string {
  const sortedRoutes = [...routes].sort((a, b) => b.path.length - a.path.length);

  const routeBlocks = sortedRoutes.map((route) => generateRouteBlock(route));

  const globalLines = [`    email ${config.email}`];
  if (config.acmeCa) {
    globalLines.push(`    acme_ca ${config.acmeCa}`);
  }

  const lines = [
    '{',
    ...globalLines,
    '}',
    '',
    `${config.hostname}.${config.primaryDomain} {`,
  ];

  if (routeBlocks.length > 0) {
    for (const block of routeBlocks) {
      lines.push('');
      lines.push(...block.map((line) => `    ${line}`));
    }
    lines.push('');
  }

  lines.push('    # Default handler');
  lines.push('    respond "Caddy reverse proxy is running"');
  lines.push('}');
  lines.push('');
  lines.push('# Admin API (localhost only)');
  lines.push(':2019 {');
  lines.push('    bind 127.0.0.1');
  lines.push('}');
  lines.push('');

  return lines.join('\n');
}

function generateRouteBlock(route: WebRoute): string[] {
  if (route.type === 'static') {
    return generateStaticBlock(route);
  }
  return generateReverseProxyBlock(route);
}

function generateStaticBlock(route: WebRoute): string[] {
  return [
    `# ${route.slug} static assets`,
    `handle_path ${route.path}/* {`,
    `    root * /srv/www/${route.slug}`,
    '    file_server',
    '}',
  ];
}

function generateReverseProxyBlock(route: WebRoute): string[] {
  const lines = [`# ${route.slug} reverse proxy`, `handle ${route.path}/* {`];

  if (route.websocket) {
    lines.push(`    reverse_proxy ${route.targetHost}:${route.targetPort} {`);
    lines.push('        transport http {');
    lines.push('            versions h2c 2');
    lines.push('        }');
    lines.push('    }');
  } else {
    lines.push(`    reverse_proxy ${route.targetHost}:${route.targetPort}`);
  }

  lines.push('}');
  return lines;
}
