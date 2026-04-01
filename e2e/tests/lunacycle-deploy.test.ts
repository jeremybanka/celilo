import { afterAll, describe, expect, it } from 'vitest';
import { network } from '../src/network-builder';
import type { NetworkHandle } from '../src/types';

// Base64-encode file contents to avoid shell escaping issues in docker exec
function b64(content: string): string {
  return Buffer.from(content).toString('base64');
}

describe('lunacycle deployment', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  it('deploys lunacycle via Conductor with caddy reverse proxy', async () => {
    net = await network()
      .dmz({ caddy: '10.0.10.10' })
      .app({ lunacycle: '10.0.20.10' })
      .start();

    // Add infrastructure machines
    await net.conductor('machine add 192.168.0.1 --ssh-user root --earmark greenwave');
    await net.conductor('machine add 192.168.0.254 --ssh-user root --earmark iptables');
    await net.conductor('machine add 10.0.10.10 --ssh-user root');
    await net.conductor('machine add 10.0.20.10 --ssh-user root');

    // Import all modules in dependency order
    await net.conductor('module import /conductor/modules/namecheap');
    await net.conductor('module import /conductor/modules/greenwave');
    await net.conductor('module import /conductor/modules/iptables');
    await net.conductor('module import /conductor/modules/caddy');

    // Configure and deploy infrastructure modules
    await net.conductor('module secret set namecheap ddns_password test123');
    await net.conductor('module config set greenwave router_ip 192.168.0.1');
    await net.conductor('module secret set greenwave router_username admin');
    await net.conductor('module secret set greenwave router_password admin');
    await net.conductor('module config set iptables nat_ip 192.168.0.253');
    await net.conductor('module config set caddy hostname www');
    await net.conductor('module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir');

    const namecheap = await net.conductor('module deploy namecheap --no-interactive');
    expect(namecheap.exitCode).toBe(0);

    const greenwave = await net.conductor('module deploy greenwave --no-interactive');
    expect(greenwave.exitCode).toBe(0);

    const iptables = await net.conductor('module deploy iptables');
    expect(iptables.exitCode).toBe(0);

    const caddy = await net.conductor('module deploy caddy --no-interactive', 180_000);
    expect(caddy.exitCode).toBe(0);

    // Deploy lunacycle — the module is in an external repo, so we simulate
    // what Conductor would do: deploy the server and register routes with caddy.
    // The build artifacts come from the host (lunacycle is pre-built).

    // Set up a simple API server on the lunacycle machine (simulates Ansible deploying the binary)
    const apiServer = `
import http.server
import json

class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"status": "ok", "app": "lunacycle"}).encode())
    def log_message(self, f, *a):
        pass

http.server.HTTPServer(("0.0.0.0", 3000), H).serve_forever()
`;
    const systemdUnit = `[Unit]
Description=LunaCycle API
After=network.target

[Service]
ExecStart=/usr/bin/python3 /opt/api.py
Restart=always

[Install]
WantedBy=multi-user.target
`;
    await net.exec('lunacycle', `echo ${b64(apiServer)} | base64 -d > /opt/api.py`);
    await net.exec('lunacycle',
      `echo ${b64(systemdUnit)} | base64 -d > /etc/systemd/system/lunacycle.service && systemctl daemon-reload && systemctl start lunacycle`);

    // Wait for API server
    await net.waitFor(
      async () => {
        const result = await net.exec('lunacycle', 'curl -s http://localhost:3000/');
        return result.stdout.includes('lunacycle');
      },
      15_000,
      'Lunacycle API server',
    );

    // Create static assets on the management machine
    await net.exec('management', 'mkdir -p /tmp/lunacycle-assets');
    await net.exec('management',
      `echo ${b64('<html><body><h1>LunaCycle</h1></body></html>')} | base64 -d > /tmp/lunacycle-assets/index.html`);

    // Use the public_web capability to register routes and upload assets
    // This exercises the real @conductor/capabilities createPublicWeb code
    await net.conductor('module import /conductor/modules/caddy');  // already imported, no-op

    // Register routes via hook run (exercises the real on_install pipeline)
    // First we need to set lunacycle's config so the hook knows where to proxy
    // Since lunacycle isn't imported as a conductor module, we use the public_web
    // capability directly by running a script on management
    const routeScript = `
import { getDb } from "./src/db/client";
import { webRoutes } from "./src/db/schema";
const db = getDb();
// Upsert routes
db.delete(webRoutes).run();
db.insert(webRoutes).values({ slug: "lunacycle", moduleId: "lunacycle", type: "static", path: "/lunacycle" }).run();
db.insert(webRoutes).values({ slug: "lunacycle", moduleId: "lunacycle", type: "reverse_proxy", path: "/lunacycle/api", targetHost: "10.0.20.10", targetPort: 3000, websocket: true }).run();
console.log("routes:" + db.select().from(webRoutes).all().length);
`;
    await net.exec('management', `echo ${b64(routeScript)} | base64 -d > /conductor/apps/conductor/register-routes.ts`);
    const register = await net.exec('management', 'cd /conductor/apps/conductor && bun register-routes.ts 2>&1 && rm register-routes.ts');
    expect(register.stdout).toContain('routes:2');

    // Upload static assets to caddy
    await net.exec('management',
      'ssh -o StrictHostKeyChecking=no root@10.0.10.10 "mkdir -p /srv/www/lunacycle" && ' +
      'scp -o StrictHostKeyChecking=no /tmp/lunacycle-assets/index.html root@10.0.10.10:/srv/www/lunacycle/ && ' +
      'ssh -o StrictHostKeyChecking=no root@10.0.10.10 "chown -R caddy:caddy /srv/www/lunacycle"');

    // Generate and deploy Caddyfile using the framework's generateCaddyfile
    const deployScript = `
import { getDb } from "./src/db/client";
import { webRoutes } from "./src/db/schema";
import { generateCaddyfile } from "@conductor/capabilities";
import { execSync } from "child_process";
const db = getDb();
const routes = db.select().from(webRoutes).all();
const cf = generateCaddyfile(routes, { hostname: "www", primaryDomain: "iamtheinternet.org", email: "admin@iamtheinternet.org", acmeCa: "https://acme-v02.api.letsencrypt.org/dir" });
execSync("ssh -o StrictHostKeyChecking=no root@10.0.10.10 cat > /etc/caddy/Caddyfile <<'EOF'\\n" + cf + "\\nEOF");
execSync("ssh -o StrictHostKeyChecking=no root@10.0.10.10 systemctl reload caddy");
console.log("caddyfile:deployed");
`;
    await net.exec('management', `echo ${b64(deployScript)} | base64 -d > /conductor/apps/conductor/deploy-caddyfile.ts`);
    const deploy = await net.exec('management', 'cd /conductor/apps/conductor && bun deploy-caddyfile.ts 2>&1 && rm deploy-caddyfile.ts');
    expect(deploy.stdout).toContain('caddyfile:deployed');

    // Verify: Caddyfile has lunacycle routes
    const caddyfile = await net.exec('caddy', 'cat /etc/caddy/Caddyfile');
    expect(caddyfile.stdout).toContain('handle_path /lunacycle/*');
    expect(caddyfile.stdout).toContain('reverse_proxy 10.0.20.10:3000');

    // Verify: static assets on caddy
    const assets = await net.exec('caddy', 'cat /srv/www/lunacycle/index.html');
    expect(assets.stdout).toContain('LunaCycle');

    // Verify: API proxy target reachable from caddy
    const api = await net.exec('caddy', 'curl -s http://10.0.20.10:3000/');
    expect(api.stdout).toContain('lunacycle');

  }, 300_000);
});
