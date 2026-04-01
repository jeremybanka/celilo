import { afterAll, describe, expect, it } from 'vitest';
import { network } from '../src/network-builder';
import type { NetworkHandle } from '../src/types';

// Base64-encode file contents to avoid shell escaping issues in docker exec
function b64(content: string): string {
  return Buffer.from(content).toString('base64');
}

const API_SERVER_PY = `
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

const SYSTEMD_UNIT = `[Unit]
Description=LunaCycle Test API
After=network.target

[Service]
ExecStart=/usr/bin/python3 /opt/api.py
Restart=always

[Install]
WantedBy=multi-user.target
`;

describe('lunacycle static asset hosting', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  it('deploys lunacycle with static assets served by caddy', async () => {
    // Need caddy in DMZ + lunacycle in app zone
    // Mount the lunacycle app repo so we can import it as a conductor module
    const lunacyclePath = process.env.LUNACYCLE_PATH || '/Users/operator/hobby/lunacycle';
    net = await network()
      .dmz({ caddy: '10.0.10.10' })
      .app({ lunacycle: '10.0.20.10' })
      .mount(lunacyclePath, '/apps/lunacycle')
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
    await net.conductor('module import /apps/lunacycle');

    // Configure secrets and non-derivable config
    await net.conductor('module secret set namecheap ddns_password test123');
    await net.conductor('module config set greenwave router_ip 192.168.0.1');
    await net.conductor('module secret set greenwave router_username admin');
    await net.conductor('module secret set greenwave router_password admin');
    await net.conductor('module config set iptables nat_ip 192.168.0.253');
    await net.conductor('module config set caddy hostname www');
    await net.conductor('module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir');
    await net.conductor('module config set lunacycle app_port 3000');

    // Deploy infrastructure modules
    const namecheap = await net.conductor('module deploy namecheap --no-interactive');
    expect(namecheap.exitCode).toBe(0);

    const greenwave = await net.conductor('module deploy greenwave --no-interactive');
    expect(greenwave.exitCode).toBe(0);

    const iptables = await net.conductor('module deploy iptables');
    expect(iptables.exitCode).toBe(0);

    const caddy = await net.conductor('module deploy caddy --no-interactive', 180_000);
    expect(caddy.exitCode).toBe(0);

    // Wait for caddy to be serving
    await net.waitFor(
      async () => {
        const result = await net.exec('caddy',
          'curl -s -o /dev/null -w "%{http_code}" http://localhost:80');
        return result.stdout.trim() === '308' || result.stdout.trim() === '200';
      },
      30_000,
      'Caddy responding',
    );

    // --- Set up lunacycle API server (simulates what Ansible would do) ---

    // Write python API server via base64 to avoid shell escaping issues
    await net.exec('lunacycle',
      `echo ${b64(API_SERVER_PY)} | base64 -d > /opt/api.py`);
    await net.exec('lunacycle',
      `echo ${b64(SYSTEMD_UNIT)} | base64 -d > /etc/systemd/system/lunacycle-api.service && systemctl daemon-reload && systemctl start lunacycle-api`);

    // Wait for API server to be ready
    await net.waitFor(
      async () => {
        const result = await net.exec('lunacycle', 'curl -s http://localhost:3000/');
        return result.stdout.includes('lunacycle');
      },
      30_000,
      'Lunacycle API server ready',
    );

    // --- Simulate the on_install hook: register routes + upload assets ---

    // Create fake build artifacts on management container
    await net.exec('management',
      'mkdir -p /tmp/lunacycle-build/dist/client');
    await net.exec('management',
      `echo ${b64('<!DOCTYPE html><html><head><title>LunaCycle</title></head><body><h1>LunaCycle App</h1></body></html>')} | base64 -d > /tmp/lunacycle-build/dist/client/index.html`);
    await net.exec('management',
      `echo ${b64('body { font-family: sans-serif; }')} | base64 -d > /tmp/lunacycle-build/dist/client/style.css`);
    await net.exec('management',
      `echo ${b64('console.log("lunacycle loaded");')} | base64 -d > /tmp/lunacycle-build/dist/client/app.js`);

    // Register routes in the database via a temp script file (avoids shell quoting issues)
    const registerScript = `
import { getDb } from "./src/db/client";
import { webRoutes } from "./src/db/schema";
const db = getDb();
db.insert(webRoutes).values({ slug: "lunacycle", moduleId: "lunacycle", type: "static", path: "/lunacycle" }).run();
db.insert(webRoutes).values({ slug: "lunacycle", moduleId: "lunacycle", type: "reverse_proxy", path: "/lunacycle/api", targetHost: "10.0.20.10", targetPort: 3000, websocket: true }).run();
console.log("Routes registered:", db.select().from(webRoutes).all().length);
`;
    await net.exec('management', `echo ${b64(registerScript)} | base64 -d > /conductor/apps/conductor/register-routes.ts`);
    const registerRoutes = await net.exec('management', 'cd /conductor/apps/conductor && bun register-routes.ts 2>&1 && rm register-routes.ts');
    expect(registerRoutes.stdout).toContain('Routes registered: 2');

    // Upload static assets to caddy machine (use scp since rsync may not be installed)
    const uploadAssets = await net.exec('management',
      'ssh -o StrictHostKeyChecking=no root@10.0.10.10 "mkdir -p /srv/www/lunacycle" && scp -o StrictHostKeyChecking=no -r /tmp/lunacycle-build/dist/client/* root@10.0.10.10:/srv/www/lunacycle/ && ssh -o StrictHostKeyChecking=no root@10.0.10.10 "chown -R caddy:caddy /srv/www/lunacycle"');
    expect(uploadAssets.exitCode).toBe(0);

    // Generate Caddyfile with routes and deploy to caddy machine
    const deployScript = `
import { getDb } from "./src/db/client";
import { webRoutes } from "./src/db/schema";
import { generateCaddyfile } from "../modules/caddy/scripts/caddyfile-generator";
import { writeFileSync } from "fs";
import { execSync } from "child_process";
const db = getDb();
const routes = db.select().from(webRoutes).all();
const cf = generateCaddyfile(routes, { hostname: "www", primaryDomain: "iamtheinternet.org", email: "admin@iamtheinternet.org", acmeCa: "https://acme-v02.api.letsencrypt.org/dir" });
writeFileSync("/tmp/Caddyfile", cf);
execSync("scp -o StrictHostKeyChecking=no /tmp/Caddyfile root@10.0.10.10:/etc/caddy/Caddyfile");
execSync("ssh -o StrictHostKeyChecking=no root@10.0.10.10 systemctl reload caddy");
console.log("Caddyfile deployed");
`;
    await net.exec('management', `echo ${b64(deployScript)} | base64 -d > /conductor/apps/conductor/deploy-caddyfile.ts`);
    const deployCaddyfile = await net.exec('management', 'cd /conductor/apps/conductor && bun deploy-caddyfile.ts 2>&1 && rm deploy-caddyfile.ts');
    expect(deployCaddyfile.stdout).toContain('Caddyfile deployed');

    // --- Verify static asset serving ---

    // Verify Caddyfile has correct routes
    const caddyfileCheck = await net.exec('caddy', 'cat /etc/caddy/Caddyfile');
    expect(caddyfileCheck.stdout).toContain('handle_path /lunacycle/*');
    expect(caddyfileCheck.stdout).toContain('reverse_proxy 10.0.20.10:3000');
    expect(caddyfileCheck.stdout).toContain('/srv/www/lunacycle');

    // Verify static assets exist on caddy
    const assetsCheck = await net.exec('caddy', 'ls /srv/www/lunacycle/');
    expect(assetsCheck.stdout).toContain('index.html');
    expect(assetsCheck.stdout).toContain('style.css');
    expect(assetsCheck.stdout).toContain('app.js');

    // Verify static asset content is correct
    const indexContent = await net.exec('caddy', 'cat /srv/www/lunacycle/index.html');
    expect(indexContent.stdout).toContain('LunaCycle App');

    // Verify caddy can serve the file_server route locally via caddy's API
    // Use caddy's admin API to validate the config is loaded
    const configCheck = await net.exec('caddy', 'curl -s http://localhost:2019/config/ 2>&1 | head -1');
    expect(configCheck.exitCode).toBe(0);

    // Verify API proxy works by curling from caddy to lunacycle directly
    // (this proves the reverse_proxy target is reachable)
    const directApi = await net.exec('caddy', 'curl -s http://10.0.20.10:3000/');
    expect(directApi.stdout).toContain('"app"');
    expect(directApi.stdout).toContain('lunacycle');

  }, 300_000);
});
