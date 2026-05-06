/**
 * Landing-page response for `GET /` (and `/index.html`) on the registry.
 *
 * This is the polite-301 from the design doc:
 * (apps/celilo/designs/REGISTRY_BROWSE_UI.md, decision D2). The response
 * carries `301 Moved Permanently` with `Location:` pointing at the
 * celilo.computer site's `/modules/` browse UI — interactive browsers
 * follow the redirect. Clients that don't follow by default (curl
 * without `-L`, naive bots, bare-bones HTTP libraries) see the body,
 * which carries the install one-liner, a link to the browse UI, and
 * the API endpoints they probably actually wanted.
 *
 * Single endpoint, no Astro dep, no client JS, no asset pipeline.
 */

/**
 * HTML-escape `<`, `>`, `&`, `"` so values interpolated into the body
 * can't inject markup. Operator-controlled values (publicUrl) are
 * trusted in practice, but defensive escaping costs nothing.
 */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Build the polite-301 response.
 *
 * @param publicUrl  The registry's public URL (typically
 *                   `https://celilo.computer/registry`). The site's
 *                   origin is derived by stripping the path. The
 *                   `/modules/` browse URL on that origin is the
 *                   redirect target.
 */
export function landingResponse(publicUrl: string): Response {
  const u = new URL(publicUrl);
  const siteOrigin = u.origin;
  const browseUrl = `${siteOrigin}/modules/`;
  const installUrl = `${siteOrigin}/install.sh`;
  const apiBase = publicUrl.replace(/\/$/, '');

  const body = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Celilo Module Registry</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
         max-width: 640px; margin: 4em auto; padding: 0 1em;
         line-height: 1.6; color: #222; }
  h1 { margin-bottom: 0.2em; }
  .lead { color: #666; margin-top: 0; }
  pre { background: #f5f5f5; padding: 0.8em 1em; border-radius: 6px;
        overflow-x: auto; font-size: 0.9em; }
  a { color: #0d72b9; }
  small { color: #888; }
</style>
</head>
<body>
<h1>Celilo Module Registry</h1>
<p class="lead">Home-lab orchestration modules — published, versioned, install via the Celilo CLI.</p>

<p>If you're a person, head to <a href="${escapeHtml(browseUrl)}">browse the modules →</a></p>

<p>Install the Celilo CLI:</p>
<pre><code>curl -fsSL ${escapeHtml(installUrl)} | bash</code></pre>

<p>If you're a tool, the JSON API is here:</p>
<pre><code>GET ${escapeHtml(apiBase)}/api/v1/modules
GET ${escapeHtml(apiBase)}/api/v1/modules/{name}
GET ${escapeHtml(apiBase)}/api/v1/modules/{name}/{version}/download</code></pre>

<p><small>This URL is a 301 to <a href="${escapeHtml(browseUrl)}">${escapeHtml(browseUrl)}</a>. Most browsers followed it before you saw this.</small></p>
</body>
</html>
`;

  return new Response(body, {
    status: 301,
    headers: {
      Location: browseUrl,
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  });
}
