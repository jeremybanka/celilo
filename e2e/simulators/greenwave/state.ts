import { execSync } from 'node:child_process';
import type { CgiObject, CgiParam, PortMapping, Session } from './types';

const VALID_USERNAME = process.env.ROUTER_USERNAME || 'admin';
const VALID_PASSWORD = process.env.ROUTER_PASSWORD || 'admin';
const PUBLIC_IP = process.env.ROUTER_PUBLIC_IP || '100.100.0.100';

// The network interface facing the ISP (isp-external network)
const EXTERNAL_INTERFACE = process.env.EXTERNAL_INTERFACE || 'eth1';

const sessions = new Map<string, Session>();
const portMappings: PortMapping[] = [];
let nextIndex = 1;

export function login(username: string, password: string): string | null {
  if (username !== VALID_USERNAME || password !== VALID_PASSWORD) {
    return null;
  }
  const sessionId = `sim-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  sessions.set(sessionId, { username, createdAt: Date.now() });
  return sessionId;
}

export function logout(sessionId: string): void {
  sessions.delete(sessionId);
}

export function isAuthenticated(sessionId: string | null): boolean {
  if (!sessionId) return false;
  return sessions.has(sessionId);
}

export function getPublicIp(): CgiObject {
  return {
    ObjName: 'Device.IP.Interface.3.IPv4Address.1.',
    Param: [{ ParamName: 'IPAddress', ParamValue: PUBLIC_IP }],
  };
}

export function listPortMappings(): CgiObject[] {
  return portMappings.map((pm) => ({
    ObjName: pm.objName,
    Param: mappingToParams(pm),
  }));
}

export function addPortMapping(params: Record<string, string>): CgiObject[] {
  const index = nextIndex++;
  const objName = `Device.NAT.PortMapping.${index}.`;

  const mapping: PortMapping = {
    objName,
    externalPort: params.ExternalPort || '',
    externalPortEndRange: params.ExternalPortEndRange || params.ExternalPort || '',
    internalPort: params.InternalPort || '',
    internalClient: params.InternalClient || '',
    enable: params.Enable || '1',
    description: params.Description || '',
    protocol: params.Protocol || 'TCP',
    via: params.X_GWS_Via || 'UI',
    remoteHost: params.RemoteHost || '',
  };

  portMappings.push(mapping);

  // Actually apply the iptables rule so port forwarding works
  applyIptablesRule(mapping);

  console.log(
    `[greenwave] Added port forward: ${mapping.externalPort} -> ${mapping.internalClient}:${mapping.internalPort} (${mapping.protocol})`,
  );

  return [{ ObjName: objName, Param: mappingToParams(mapping) }];
}

function applyIptablesRule(mapping: PortMapping): void {
  const proto = mapping.protocol === 'TCP/UDP' ? 'tcp' : mapping.protocol.toLowerCase();
  const extPort = mapping.externalPort;
  const intIp = mapping.internalClient;
  const intPort = mapping.internalPort;

  try {
    // DNAT incoming traffic on external interface destined for our public IP
    execSync(
      `iptables -t nat -A PREROUTING -i ${EXTERNAL_INTERFACE} -d ${PUBLIC_IP} -p ${proto} --dport ${extPort} -j DNAT --to-destination ${intIp}:${intPort}`,
      { timeout: 5000 },
    );
    // Allow forwarded traffic
    execSync(
      `iptables -A FORWARD -p ${proto} -d ${intIp} --dport ${intPort} -j ACCEPT`,
      { timeout: 5000 },
    );

    // If protocol is TCP/UDP, also add UDP rules
    if (mapping.protocol === 'TCP/UDP') {
      execSync(
        `iptables -t nat -A PREROUTING -i ${EXTERNAL_INTERFACE} -d ${PUBLIC_IP} -p udp --dport ${extPort} -j DNAT --to-destination ${intIp}:${intPort}`,
        { timeout: 5000 },
      );
      execSync(
        `iptables -A FORWARD -p udp -d ${intIp} --dport ${intPort} -j ACCEPT`,
        { timeout: 5000 },
      );
    }
  } catch (err) {
    console.error(`[greenwave] Failed to apply iptables rule:`, err);
  }
}

function mappingToParams(pm: PortMapping): CgiParam[] {
  return [
    { ParamName: 'ExternalPort', ParamValue: pm.externalPort },
    { ParamName: 'ExternalPortEndRange', ParamValue: pm.externalPortEndRange },
    { ParamName: 'InternalPort', ParamValue: pm.internalPort },
    { ParamName: 'InternalClient', ParamValue: pm.internalClient },
    { ParamName: 'Enable', ParamValue: pm.enable },
    { ParamName: 'Description', ParamValue: pm.description },
    { ParamName: 'Protocol', ParamValue: pm.protocol },
    { ParamName: 'X_GWS_Via', ParamValue: pm.via },
    { ParamName: 'RemoteHost', ParamValue: pm.remoteHost },
    { ParamName: 'X_LANTIQ_COM_INTERFACE', ParamValue: 'wan' },
    { ParamName: 'AllInterfaces', ParamValue: '0' },
  ];
}
