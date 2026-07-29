# Generic cPanel/SSH Hosting Provider

Provides the **`external_web`** capability: publishes a built static directory
to a subfolder of a domain served by a web host celilo **deploys to but does
not govern**.

## In-fleet vs off-fleet

| | `public_web` (caddy) | `external_web` (this module) |
|---|---|---|
| Who owns the domain/DNS/TLS | celilo | the host |
| TLS certificate | celilo obtains it | already installed |
| Public + split-horizon DNS | celilo registers | the host's |
| Firewall ingress | celilo opens | not celilo's to open |
| `idp` / reverse-proxy composition | yes | no |
| What celilo does | governs the box | places files on it |

Pick `external_web` when celilo *cannot* run a managed daemon, bind a port,
control the firewall, or put the host on a VPN there — e.g. an unprivileged,
CageFS-jailed cPanel account. If celilo can govern the box, use `public_web`.

## What it publishes

`publishStaticSite({ path, sourceDir, hostname, spaFallback? })` — the same
call `public_web` takes, so a content module targets whichever provider is
deployed:

```typescript
const web = capabilities.external_web ?? capabilities.public_web;
await web.publishStaticSite({ path: '/nexus', sourceDir: dist, hostname: 'example.com' });
```

- **Subfolder routes only.** `path: '/'` is rejected: the document root holds
  the host's own site (WordPress, typically) and publishing there would
  collide with it. The host serves `/nexus/` directly because the files exist
  on disk — WordPress's stock `.htaccess` has
  `RewriteCond %{REQUEST_FILENAME} !-d`, so a real directory wins before its
  front controller runs. No CMS configuration, no vhost, no SNI trick.
- **Build with `base` set to the route.** Otherwise asset URLs come out as
  `/app-*.js` and resolve against the docroot root — i.e. the host's CMS. That
  is the consumer's job, not the capability's.
- **Additive.** A re-publish overwrites `index.html` and adds new
  content-hashed chunks, leaving the previous build's chunks in place so a
  browser holding a stale index can still fetch what it references.
- **Authoritative.** After writing, it GETs the route and throws unless it
  returns 200. A publish that didn't reach clients is not a success.
- **`spaFallback: true`** (opt-in) writes a route-scoped `.htaccess` so a
  client-side router boots on direct navigation to a sub-route. Off by default
  because it turns a static site's genuine 404s into 200s.

## Onboarding an account

Nothing to do up front. The first time a consumer publishes to a hostname this
provider doesn't yet serve, it throws `MissingProviderInputError` and celilo
runs the `add_account` interview, asking for:

1. **SSH coordinates** — `user@host:port` (cPanel → SSH Access; A2 uses 7822).
2. **The account password** — used **once**.

celilo then `ssh-copy-id`s its own key onto the account, verifies key-based SSH
works, **discards the password**, and retries the publish. Every later publish
uses the key. If you already installed celilo's key through your host's control
panel, the bootstrap sees that and skips straight to discarding the password.

## Document roots

Resolved per publish, in order:

1. `docroot_overrides[hostname]` from module config — for a bare-SSH host with
   no cPanel metadata.
2. `documentroot` from `~/.cpanel/userdata/<hostname>` on the account — the
   authoritative answer on cPanel, and why a multi-domain account can't publish
   into the wrong domain.

```bash
celilo module config set generic-cpanel-hosting-provider \
  docroot_overrides.example.com /home/user/example.com
```

## One provider, many accounts

celilo resolves a capability to a single provider — there is no routing between
provider *instances* by domain. So multi-tenancy lives inside this one module:
the `accounts` secret map is keyed by hostname, exactly as namecheap keys
`ddns_passwords` by domain. Two domains on one account simply get two entries;
the actual credential (celilo's SSH key) is shared.

## Health check

Plumbing only: key-based SSH connects, and each resolved document root exists
and is writable. Whether the published *page* is right is the consuming
module's `health_check` — only it knows what healthy content looks like.
