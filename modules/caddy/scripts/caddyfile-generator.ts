import type { WebRoute } from '@conductor/capabilities';

export interface CaddyfileConfig {
  hostname: string;
  primaryDomain: string;
  email: string;
  acmeCa?: string;
}

export function generateCaddyfile(routes: WebRoute[], config: CaddyfileConfig): string {
  const mainRoutes = routes.filter((r) => !r.subdomain);
  const subdomainRoutes = routes.filter((r) => r.subdomain);
  const sortedMainRoutes = [...mainRoutes].sort((a, b) => b.path.length - a.path.length);

  const globalLines = [`    email ${config.email}`];
  if (config.acmeCa) {
    globalLines.push(`    acme_ca ${config.acmeCa}`);
  }

  const lines = ['{', ...globalLines, '}', ''];

  // Main domain site block
  lines.push(`${config.hostname}.${config.primaryDomain} {`);

  for (const route of sortedMainRoutes) {
    lines.push('');
    const block = generateRouteBlock(route);
    lines.push(...block.map((line) => `    ${line}`));
  }

  lines.push('');
  lines.push('    # Default handler');
  lines.push('    respond "Caddy reverse proxy is running"');
  lines.push('}');

  // Subdomain site blocks
  for (const route of subdomainRoutes) {
    const fqdn = `${route.subdomain}.${config.primaryDomain}`;
    lines.push('');
    lines.push(`${fqdn} {`);
    lines.push(`    reverse_proxy ${route.targetHost}:${route.targetPort}`);
    lines.push('}');
  }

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
    '    try_files {path} /index.html',
    '    file_server',
    '}',
  ];
}

function generateReverseProxyBlock(route: WebRoute): string[] {
  const lastSlash = route.path.lastIndexOf('/');
  const backendPrefix = lastSlash > 0 ? route.path.slice(lastSlash) : route.path;
  const stripPrefix = lastSlash > 0 ? route.path.slice(0, lastSlash) : '';

  const lines = [`# ${route.slug} reverse proxy`];

  if (stripPrefix) {
    lines.push(
      `handle_path ${route.path}/* {`,
      `    rewrite * ${backendPrefix}{uri}`,
      `    reverse_proxy ${route.targetHost}:${route.targetPort}`,
      '}',
      `handle ${route.path} {`,
      `    rewrite * ${backendPrefix}`,
      `    reverse_proxy ${route.targetHost}:${route.targetPort}`,
      '}',
    );
  } else {
    lines.push(
      `handle ${route.path}/* {`,
      `    reverse_proxy ${route.targetHost}:${route.targetPort}`,
      '}',
      `handle ${route.path} {`,
      `    reverse_proxy ${route.targetHost}:${route.targetPort}`,
      '}',
    );
  }

  return lines;
}
