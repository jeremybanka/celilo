import { describe, expect, test } from 'bun:test';
import {
  buildApplyTunnelCommand,
  buildEnsureKeyCommand,
  deriveServerAddress,
  parsePeerPublicKeys,
  renderTunnelBody,
} from './wireguard-config';

const PEER_A = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';
const PEER_B = 'AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=';

describe('deriveServerAddress', () => {
  test("takes the subnet's first host and keeps the prefix", () => {
    expect(deriveServerAddress('10.255.255.0/24')).toBe('10.255.255.1/24');
    expect(deriveServerAddress('172.16.8.0/22')).toBe('172.16.8.1/22');
  });

  test('rejects a non-CIDR rather than rendering something wrong onto the firewall', () => {
    expect(() => deriveServerAddress('10.255.255.0')).toThrow(/not a CIDR/);
    expect(() => deriveServerAddress('nonsense')).toThrow(/not a CIDR/);
  });
});

describe('renderTunnelBody', () => {
  const base = { interface: 'wg0', listen_port: 51820, client_subnet: '10.255.255.0/24' };

  test('renders addressing and peers with NO private key and NO [Interface] header', () => {
    const body = renderTunnelBody({
      ...base,
      peers: [{ name: 'laptop', public_key: PEER_A, allowed_ips: '10.255.255.2/32' }],
    });

    expect(body).toContain('Address = 10.255.255.1/24');
    expect(body).toContain('ListenPort = 51820');
    expect(body).toContain('[Peer]');
    expect(body).toContain(`PublicKey = ${PEER_A}`);
    // The two things celilo must never render: the key lives only on the host.
    expect(body).not.toContain('PrivateKey');
    expect(body).not.toContain('[Interface]');
  });

  test('honours an explicit server_address over the derived one', () => {
    const body = renderTunnelBody({ ...base, server_address: '10.255.255.9/24' });
    expect(body).toContain('Address = 10.255.255.9/24');
  });

  test('a disabled peer is not rendered — revocation without deletion', () => {
    const body = renderTunnelBody({
      ...base,
      peers: [
        { name: 'laptop', public_key: PEER_A, allowed_ips: '10.255.255.2/32' },
        { name: 'old-phone', public_key: PEER_B, allowed_ips: '10.255.255.3/32', enabled: false },
      ],
    });
    expect(body).toContain(PEER_A);
    expect(body).not.toContain(PEER_B);
  });

  // Adoption fidelity, from the live admin tunnel: its wg0.conf carries
  // PersistentKeepalive on every peer and three PostUp/PostDown lines. Rendering
  // a config that silently drops them would change the running state that D5
  // requires adoption to preserve.
  test('carries PersistentKeepalive, which a NATed peer depends on', () => {
    const body = renderTunnelBody({
      ...base,
      peers: [
        {
          name: 'laptop',
          public_key: PEER_A,
          allowed_ips: '10.255.255.10/32',
          persistent_keepalive: 25,
        },
      ],
    });
    expect(body).toContain('PersistentKeepalive = 25');
  });

  test('always enables forwarding, with no config needed to remember it', () => {
    // A gateway that does not forward comes up clean and routes nothing — the
    // silent-success failure this change exists to eliminate.
    expect(renderTunnelBody(base)).toContain('PostUp = sysctl -w net.ipv4.ip_forward=1');
  });

  test('carries PostUp/PostDown verbatim', () => {
    const body = renderTunnelBody({
      ...base,
      post_up: ['iptables -A FORWARD -i wg0 -j ACCEPT'],
      post_down: ['iptables -D FORWARD -i wg0 -j ACCEPT'],
    });
    expect(body).toContain('PostUp = iptables -A FORWARD -i wg0 -j ACCEPT');
    expect(body).toContain('PostDown = iptables -D FORWARD -i wg0 -j ACCEPT');
  });

  test('omits PersistentKeepalive when the peer declares none', () => {
    const body = renderTunnelBody({
      ...base,
      peers: [{ name: 'laptop', public_key: PEER_A, allowed_ips: '10.255.255.10/32' }],
    });
    expect(body).not.toContain('PersistentKeepalive');
  });

  test('is deterministic — an unchanged config renders unchanged bytes', () => {
    const config = {
      ...base,
      peers: [{ name: 'laptop', public_key: PEER_A, allowed_ips: '10.255.255.2/32' }],
    };
    expect(renderTunnelBody(config)).toBe(renderTunnelBody(config));
  });
});

describe('parsePeerPublicKeys', () => {
  test('reads every peer key out of a config', () => {
    const conf = `[Interface]\nPrivateKey = x\n\n[Peer]\nPublicKey = ${PEER_A}\n\n[Peer]\n  PublicKey = ${PEER_B}\n`;
    expect(parsePeerPublicKeys(conf)).toEqual([PEER_A, PEER_B]);
  });
});

describe('buildEnsureKeyCommand — adoption, not regeneration', () => {
  const cmd = buildEnsureKeyCommand('wg0');

  test('adopts the key from an existing config before generating one', () => {
    // Regenerating would change the server identity and invalidate every peer —
    // on the admin tunnel, that locks the operator out of the box being changed.
    const adoptIndex = cmd.indexOf('PrivateKey');
    const generateIndex = cmd.indexOf('wg genkey');
    expect(adoptIndex).toBeGreaterThan(-1);
    expect(generateIndex).toBeGreaterThan(adoptIndex);
  });

  test('never overwrites a key that already exists', () => {
    expect(cmd).toContain('if [ ! -s /etc/wireguard/wg0.key ]; then');
  });

  test('only ever touches the declared interface', () => {
    expect(cmd).not.toMatch(/wg1|wg\*/);
  });
});

describe('buildApplyTunnelCommand — adoption must not sever the tunnel', () => {
  test('syncs a live interface rather than bringing it down', () => {
    const cmd = buildApplyTunnelCommand('wg0', true);
    expect(cmd).toContain('wg syncconf wg0');
    // `wg-quick down` would drop the session this deploy may be running over.
    expect(cmd).not.toContain('wg-quick down');
  });

  test('brings the interface up only when it is not already present', () => {
    const cmd = buildApplyTunnelCommand('wg0', true);
    expect(cmd).toContain('if ip link show wg0 > /dev/null 2>&1; then');
    expect(cmd).toContain('wg-quick up wg0');
  });

  test('validates before activating', () => {
    const cmd = buildApplyTunnelCommand('wg0', true);
    expect(cmd).toContain('wg-quick strip');
    expect(cmd).toContain('CELILO_WG_INVALID');
  });

  // Found by e2e, and it cost a run: `wg-quick` refuses any config file not
  // named `<valid-interface-name>.conf`, so staging into a bare `mktemp` path
  // failed validation before the config was even parsed — reported as
  // "your config is invalid" when the config was fine.
  test('stages into a file named <interface>.conf, which wg-quick requires', () => {
    const cmd = buildApplyTunnelCommand('wg0', true);
    expect(cmd).toContain('TMP="$TMPD/wg0.conf"');
    expect(cmd).toContain('mktemp -d');
  });

  test('keeps the staged private key out of /tmp', () => {
    // The staging directory holds a file containing the server private key.
    const cmd = buildApplyTunnelCommand('wg0', true);
    expect(cmd).toContain('mktemp -d /etc/wireguard/');
  });

  test('reports what wg-quick actually said, not just that it failed', () => {
    const cmd = buildApplyTunnelCommand('wg0', true);
    expect(cmd).toContain('WG_ERR=');
    expect(cmd).toContain('CELILO_WG_INVALID: $WG_ERR');
  });

  test('cleans up the staging directory on both paths', () => {
    const cmd = buildApplyTunnelCommand('wg0', true);
    expect(cmd.match(/rm -rf "\$TMPD"/g)).toHaveLength(2);
  });

  test('with no declared peers, carries the running peers over', () => {
    // The first adoption deploy: an operator must not have to transcribe the
    // live peer list into config before celilo may own the tunnel.
    const cmd = buildApplyTunnelCommand('wg0', false);
    expect(cmd).toContain('sed -n');
    expect(cmd).toContain('/etc/wireguard/wg0.conf >> "$TMP"');
  });

  test('with declared peers, config is authoritative and the old peers are dropped', () => {
    const cmd = buildApplyTunnelCommand('wg0', true);
    expect(cmd).not.toContain('sed -n');
  });

  test('touches no interface other than the declared one', () => {
    const cmd = buildApplyTunnelCommand('wg0', true);
    expect(cmd).not.toContain('wg1');
  });
});
