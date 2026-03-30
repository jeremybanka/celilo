import { stringify } from 'yaml';
import type { MachineSpec, NetworkConfig } from './types';

const NETWORK_DRIVER_OPTS = {
  'com.docker.network.bridge.enable_ip_masquerade': 'false',
  'com.docker.network.endpoint.sysctls': 'net.ipv4.conf.IFNAME.rp_filter=0',
};

const ROUTER_SYSCTLS = {
  'net.ipv4.ip_forward': '1',
  'net.ipv4.conf.all.rp_filter': '0',
};

function networkDef(subnet: string, gateway: string) {
  return {
    driver: 'bridge',
    driver_opts: NETWORK_DRIVER_OPTS,
    ipam: { config: [{ subnet, gateway }] },
  };
}

function baseService(opts: {
  build?: { context: string; dockerfile: string };
  image?: string;
  networks: Record<string, { ipv4_address: string }>;
  cap_add?: string[];
  sysctls?: Record<string, string>;
  volumes?: string[];
  command?: string;
  depends_on?: string[];
  environment?: Record<string, string>;
  tmpfs?: string[];
  privileged?: boolean;
}) {
  return {
    ...opts,
    restart: 'unless-stopped',
  };
}

export function generateComposeYaml(config: NetworkConfig, conductorRoot = '..'): string {
  const networks: Record<string, unknown> = {
    internal: networkDef('192.168.0.0/24', '192.168.0.250'),
    dmz: networkDef('10.0.10.0/24', '10.0.10.250'),
    app: networkDef('10.0.20.0/24', '10.0.20.250'),
    secure: networkDef('10.0.30.0/24', '10.0.30.250'),
    'isp-external': networkDef('100.100.0.0/24', '100.100.0.250'),
    'internet-external': networkDef('100.64.0.0/24', '100.64.0.250'),
    // real-internet: masquerade ENABLED — gives apt-cache actual internet access
    'real-internet': {
      driver: 'bridge',
      ipam: { config: [{ subnet: '172.30.0.0/24' }] },
    },
  };

  const volumes: Record<string, unknown> = {
    'ssh-keys': { driver: 'local' },
    'apt-cache': { driver: 'local' },
  };

  const services: Record<string, unknown> = {};

  // --- Fixed infrastructure ---

  services.management = baseService({
    build: { context: '.', dockerfile: 'docker/Dockerfile.management' },
    networks: { internal: { ipv4_address: '192.168.0.100' } },
    cap_add: ['NET_ADMIN'],
    volumes: [
      `${conductorRoot}:/conductor`,
      'ssh-keys:/ssh-keys',
    ],
    environment: {
      DDNS_ENDPOINT: 'http://100.64.0.55:8080/update',
    },
  });

  services['fw-main'] = baseService({
    build: { context: '.', dockerfile: 'docker/Dockerfile.firewall' },
    networks: {
      internal: { ipv4_address: '192.168.0.254' },
      dmz: { ipv4_address: '10.0.10.1' },
      app: { ipv4_address: '10.0.20.1' },
      secure: { ipv4_address: '10.0.30.1' },
    },
    cap_add: ['NET_ADMIN', 'SYS_ADMIN'],
    sysctls: ROUTER_SYSCTLS,
    volumes: ['ssh-keys:/ssh-keys:ro'],
  });

  services['fw-isp'] = baseService({
    build: { context: '.', dockerfile: 'docker/Dockerfile.greenwave-sim' },
    networks: {
      internal: { ipv4_address: '192.168.0.1' },
      'isp-external': { ipv4_address: '100.100.0.100' },
    },
    cap_add: ['NET_ADMIN', 'SYS_ADMIN'],
    sysctls: ROUTER_SYSCTLS,
    volumes: ['ssh-keys:/ssh-keys:ro'],
  });

  services['fw-ext'] = baseService({
    build: { context: '.', dockerfile: 'docker/Dockerfile.router' },
    networks: {
      'isp-external': { ipv4_address: '100.100.0.101' },
      'internet-external': { ipv4_address: '100.64.0.1' },
      'real-internet': { ipv4_address: '172.30.0.5' },
    },
    cap_add: ['NET_ADMIN', 'SYS_ADMIN'],
    sysctls: ROUTER_SYSCTLS,
  });

  services['comcast-resolver'] = baseService({
    build: { context: '.', dockerfile: 'docker/Dockerfile.resolver' },
    networks: {
      'isp-external': { ipv4_address: '100.100.0.1' },
      'real-internet': { ipv4_address: '172.30.0.4' },
    },
    cap_add: ['NET_ADMIN'],
  });

  services['root-dns'] = baseService({
    build: { context: '.', dockerfile: 'docker/Dockerfile.authoritative-dns' },
    networks: { 'internet-external': { ipv4_address: '100.64.0.53' } },
    cap_add: ['NET_ADMIN'],
    volumes: [
      './config/dns/knot-root.conf:/config/knot.conf:ro',
      './config/dns/root.zone:/config/root.zone:ro',
    ],
  });

  services['tld-dns'] = baseService({
    build: { context: '.', dockerfile: 'docker/Dockerfile.authoritative-dns' },
    networks: { 'internet-external': { ipv4_address: '100.64.0.54' } },
    cap_add: ['NET_ADMIN'],
    volumes: [
      './config/dns/knot-tld.conf:/config/knot.conf:ro',
      './config/dns/com.zone:/config/com.zone:ro',
      './config/dns/org.zone:/config/org.zone:ro',
    ],
  });

  services['namecheap-dns'] = baseService({
    build: { context: '.', dockerfile: 'docker/Dockerfile.namecheap-dns' },
    networks: { 'internet-external': { ipv4_address: '100.64.0.55' } },
    cap_add: ['NET_ADMIN'],
    volumes: [
      './config/dns/knot-namecheap.conf:/config/knot.conf:ro',
      './config/dns/iamtheinternet.org.zone:/config/iamtheinternet.org.zone',
      './config/dns/park-your-domain.com.zone:/config/park-your-domain.com.zone',
    ],
  });

  services['apt-cache'] = baseService({
    build: { context: '.', dockerfile: 'docker/Dockerfile.apt-cache' },
    networks: {
      'internet-external': { ipv4_address: '100.64.0.2' },
      'real-internet': { ipv4_address: '172.30.0.2' },
    },
    cap_add: ['NET_ADMIN'],
    volumes: ['apt-cache:/var/cache/apt-cacher-ng'],
  });

  services.letsencrypt = baseService({
    build: { context: '.', dockerfile: 'docker/Dockerfile.pebble' },
    networks: { 'internet-external': { ipv4_address: '100.64.0.100' } },
    cap_add: ['NET_ADMIN'],
    command: '-config /config/pebble-config.json -dnsserver 100.100.0.1:53',
    volumes: [
      './config/pebble/pebble-config.json:/config/pebble-config.json:ro',
      './config/pebble/pebble-tls.crt:/config/pebble-tls.crt:ro',
      './config/pebble/pebble-tls.key:/config/pebble-tls.key:ro',
    ],
  });

  // --- Dynamic test machines ---

  const allMachines = [
    ...config.dmzMachines,
    ...config.appMachines,
    ...config.secureMachines,
  ];

  for (const machine of allMachines) {
    const zoneNetwork = machine.zone;
    const gateway =
      machine.zone === 'dmz'
        ? '10.0.10.1'
        : machine.zone === 'app'
          ? '10.0.20.1'
          : '10.0.30.1';

    services[machine.name] = baseService({
      build: { context: '.', dockerfile: 'docker/Dockerfile.target-machine' },
      networks: { [zoneNetwork]: { ipv4_address: machine.ip } },
      privileged: true,
      volumes: [
        'ssh-keys:/ssh-keys:ro',
      ],
      environment: { GATEWAY: gateway },
      tmpfs: ['/run', '/run/lock', '/tmp'],
    });
  }

  const compose = { networks, volumes, services };
  return stringify(compose, { lineWidth: 120 });
}

export function getAllMachines(config: NetworkConfig): MachineSpec[] {
  return [...config.dmzMachines, ...config.appMachines, ...config.secureMachines];
}
