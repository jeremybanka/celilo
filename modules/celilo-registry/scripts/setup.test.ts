import { describe, expect, test } from 'bun:test';
import { createMockRunner, createSilentLogger } from '@celilo/capabilities';
import type {
  CreateOidcClientRequest,
  CreateOidcClientResult,
  DeployedSystem,
  IdpCapability,
  PublicWebCapability,
  RegisterReverseProxyRequest,
} from '@celilo/capabilities';
import type { CeliloRegistryConfig } from '../celilo/types';
import { registrySetup } from './setup';

const baseConfig = {
  hostname: 'registry',
  domain: 'celilo.computer',
  path_prefix: '/registry',
  idp_auth_url: 'https://auth.celilo.computer',
} as unknown as CeliloRegistryConfig;

const baseSystems: DeployedSystem[] = [
  {
    name: 'main',
    hostname: 'registry',
    ipv4_address: '10.0.20.5',
    zone: 'app',
    infrastructure: { type: 'container_service' },
  },
];

function makePublicWeb(): PublicWebCapability & {
  reverseProxyCalls: Array<Record<string, unknown>>;
} {
  const reverseProxyCalls: Array<Record<string, unknown>> = [];
  return {
    reverseProxyCalls,
    defaultHostname: 'celilo.computer',
    async publishStaticSite() {
      throw new Error('not used in this test');
    },
    async registerReverseProxy(req: RegisterReverseProxyRequest) {
      reverseProxyCalls.push({ ...req });
      return { success: true, path: req.path };
    },
    async register_route() {
      return { success: true };
    },
    async upload_static_assets() {
      return { success: true, filesUploaded: 0, contentHash: '' };
    },
    async unregister_routes() {},
    async getServerIp() {
      return '10.0.20.5';
    },
  };
}

function makeIdp(): IdpCapability & { calls: CreateOidcClientRequest[] } {
  const calls: CreateOidcClientRequest[] = [];
  return {
    calls,
    async create_oidc_client(req: CreateOidcClientRequest): Promise<CreateOidcClientResult> {
      calls.push(req);
      return {
        client_id: 'celilo-registry-web',
        client_secret: 'super-secret-value',
        provider_id: 42,
        application_slug: 'celilo-registry',
      };
    },
    async revoke_oidc_client() {},
    async create_user() {
      return { user_id: 1, created: true };
    },
    async create_token() {
      return { token: 't', created: true };
    },
    async list_tokens() {
      return [];
    },
    async revoke_token() {
      return { revoked: true };
    },
  };
}

/** A run mock that accepts the applyRenderedConfig converge script. */
function makeConvergeRunner() {
  return createMockRunner([
    {
      match: 'celilo-registry-oidc.env',
      result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' },
    },
  ]);
}

function collectSecrets() {
  const stored: Record<string, string> = {};
  const setSecret = async (name: string, value: string) => {
    stored[name] = value;
  };
  return { stored, setSecret };
}

describe('registrySetup', () => {
  test('throws when public_web is missing', async () => {
    await expect(
      registrySetup({
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: {},
      }),
    ).rejects.toThrow(/public_web capability not available/);
  });

  test('throws when no system deployed', async () => {
    await expect(
      registrySetup({
        config: baseConfig,
        systems: [],
        logger: createSilentLogger(),
        capabilities: { public_web: makePublicWeb() },
      }),
    ).rejects.toThrow('No deployed system found');
  });

  test('throws clearly when idp capability is missing', async () => {
    await expect(
      registrySetup({
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: { public_web: makePublicWeb() },
        setSecret: collectSecrets().setSecret,
        run: makeConvergeRunner().run,
      }),
    ).rejects.toThrow(/idp capability not available/);
  });

  test('registers reverse proxy on port 3000 using the deployed system ipv4_address', async () => {
    const public_web = makePublicWeb();
    await registrySetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { public_web, idp: makeIdp() },
      setSecret: collectSecrets().setSecret,
      run: makeConvergeRunner().run,
    });

    expect(public_web.reverseProxyCalls).toEqual([
      { path: '/registry', targetHost: '10.0.20.5', targetPort: 3000, hostname: 'celilo.computer' },
    ]);
  });

  test('falls back to default domain when config.domain is empty', async () => {
    const public_web = makePublicWeb();
    await registrySetup({
      config: { ...baseConfig, domain: '' } as unknown as CeliloRegistryConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { public_web, idp: makeIdp() },
      setSecret: collectSecrets().setSecret,
      run: makeConvergeRunner().run,
    });

    expect(public_web.reverseProxyCalls[0].hostname).toBe('celilo.computer');
  });

  test('provisions a confidential introspection OIDC client (no redirect flow)', async () => {
    const idp = makeIdp();
    await registrySetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { public_web: makePublicWeb(), idp },
      setSecret: collectSecrets().setSecret,
      run: makeConvergeRunner().run,
    });

    expect(idp.calls).toHaveLength(1);
    expect(idp.calls[0]).toEqual({
      client_name: 'celilo-registry',
      redirect_uris: [],
      client_type: 'confidential',
      scopes: ['openid', 'profile', 'groups'],
    });
  });

  test('stores provisioned client id/secret as module secrets', async () => {
    const { stored, setSecret } = collectSecrets();
    await registrySetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { public_web: makePublicWeb(), idp: makeIdp() },
      setSecret,
      run: makeConvergeRunner().run,
    });

    expect(stored.oidc_client_id).toBe('celilo-registry-web');
    expect(stored.oidc_client_secret).toBe('super-secret-value');
  });

  test('converges issuer + introspection endpoint + creds onto the box and restarts', async () => {
    const runner = makeConvergeRunner();
    await registrySetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { public_web: makePublicWeb(), idp: makeIdp() },
      setSecret: collectSecrets().setSecret,
      run: runner.run,
    });

    const converge = runner.calls.find((c) => c.cmd.includes('celilo-registry-oidc.env'));
    expect(converge).toBeDefined();
    // env content rides stdin (never argv) — secret must not be in the command.
    expect(converge?.cmd).not.toContain('super-secret-value');
    expect(converge?.input).toContain(
      'OIDC_ISSUER=https://auth.celilo.computer/application/o/celilo-registry/',
    );
    expect(converge?.input).toContain(
      'OIDC_INTROSPECTION_ENDPOINT=https://auth.celilo.computer/application/o/introspect/',
    );
    expect(converge?.input).toContain('OIDC_CLIENT_ID=celilo-registry-web');
    expect(converge?.input).toContain('OIDC_CLIENT_SECRET=super-secret-value');
    expect(converge?.cmd).toContain('systemctl restart celilo-registry');
  });

  test('throws when idp_auth_url is not derived', async () => {
    await expect(
      registrySetup({
        config: { ...baseConfig, idp_auth_url: undefined } as unknown as CeliloRegistryConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: { public_web: makePublicWeb(), idp: makeIdp() },
        setSecret: collectSecrets().setSecret,
        run: makeConvergeRunner().run,
      }),
    ).rejects.toThrow(/idp_auth_url/);
  });
});
