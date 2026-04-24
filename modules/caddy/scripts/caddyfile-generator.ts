import type { WebRoute } from '@celilo/capabilities';

export interface CaddyfileConfig {
  hostname: string;
  primaryDomain: string;
  email: string;
  acmeCa?: string;
}

export function generateCaddyfile(routes: WebRoute[], config: CaddyfileConfig): string {
  const primaryRoutes = routes.filter((r) => !r.subdomain && !r.customDomain);
  const subdomainRoutes = routes.filter((r) => r.subdomain && !r.customDomain);
  const customDomainRoutes = routes.filter((r) => r.customDomain);

  const sortedPrimaryRoutes = [...primaryRoutes].sort((a, b) => b.path.length - a.path.length);

  const globalLines = [`    email ${config.email}`];
  if (config.acmeCa) {
    globalLines.push(`    acme_ca ${config.acmeCa}`);
  }

  const lines = ['{', ...globalLines, '}', ''];

  // Primary domain site block
  lines.push(`${config.hostname}.${config.primaryDomain} {`);

  for (const route of sortedPrimaryRoutes) {
    lines.push('');
    const block = generateRouteBlock(route);
    lines.push(...block.map((line) => `    ${line}`));
  }

  lines.push('');
  lines.push('    # Default handler');
  lines.push('    respond "Caddy reverse proxy is running"');
  lines.push('}');

  // Subdomain site blocks (e.g. auth.myhomelab.com)
  for (const route of subdomainRoutes) {
    const fqdn = `${route.subdomain}.${config.primaryDomain}`;
    lines.push('');
    lines.push(`${fqdn} {`);
    lines.push(`    reverse_proxy ${route.targetHost}:${route.targetPort}`);
    lines.push('}');
  }

  // Custom-domain site blocks (e.g. celilo.computer) — one block per domain,
  // routes within each domain sorted longest-path-first for correct matching.
  const byDomain = new Map<string, WebRoute[]>();
  for (const route of customDomainRoutes) {
    const domain = route.customDomain as string;
    const existing = byDomain.get(domain) ?? [];
    existing.push(route);
    byDomain.set(domain, existing);
  }

  for (const [domain, domainRoutes] of byDomain) {
    const sorted = [...domainRoutes].sort((a, b) => b.path.length - a.path.length);
    lines.push('');
    lines.push(`${domain} {`);
    for (const route of sorted) {
      lines.push('');
      const block = generateCustomDomainRouteBlock(route);
      lines.push(...block.map((line) => `    ${line}`));
    }
    lines.push('');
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

/**
 * Route blocks inside a custom-domain site block differ from primary-domain
 * blocks in one key way: a static site at the root path ("/") uses a
 * catch-all handler instead of handle_path, since handle_path /* would
 * strip the leading slash and break asset references.
 */
function generateCustomDomainRouteBlock(route: WebRoute): string[] {
  const isRoot = route.path === '/';

  if (route.type === 'static') {
    if (isRoot) {
      return [
        `# ${route.slug} static site`,
        'handle {',
        `    root * /srv/www/${route.slug}`,
        '    try_files {path} /index.html',
        '    file_server',
        '}',
      ];
    }
    return [
      `# ${route.slug} static assets`,
      `handle_path ${route.path}/* {`,
      `    root * /srv/www/${route.slug}`,
      '    try_files {path} /index.html',
      '    file_server',
      '}',
    ];
  }

  // reverse_proxy
  if (isRoot) {
    return [
      `# ${route.slug} reverse proxy`,
      'handle {',
      `    reverse_proxy ${route.targetHost}:${route.targetPort}`,
      '}',
    ];
  }

  return [
    `# ${route.slug} reverse proxy`,
    `handle ${route.path}/* {`,
    `    reverse_proxy ${route.targetHost}:${route.targetPort}`,
    '}',
    `handle ${route.path} {`,
    `    reverse_proxy ${route.targetHost}:${route.targetPort}`,
    '}',
  ];
}
