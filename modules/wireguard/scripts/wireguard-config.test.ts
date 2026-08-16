import { describe, expect, test } from 'bun:test';
import {
  buildApplyTunnelCommand,
  buildEnsureKeyCommand,
  buildReadPeersCommand,
  deriveServerAddress,
  parseDeclaredPeers,
  parsePeerBlocks,
  parsePeerPublicKeys,
  planPeers,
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

describe('parsePeerBlocks', () => {
  test('reads whole peers, so an import does not lose the route', () => {
    const conf = [
      '[Interface]',
      'PrivateKey = secret',
      'Address = 10.255.255.1/24',
      '',
      '[Peer]',
      '# admin-laptop',
      `PublicKey = ${PEER_A}`,
      'AllowedIPs = 10.255.255.10/32',
      'PersistentKeepalive = 25',
      '',
      '[Peer]',
      `PublicKey = ${PEER_B}`,
      'AllowedIPs = 10.255.255.11/32',
    ].join('\n');

    expect(parsePeerBlocks(conf)).toEqual([
      {
        name: 'admin-laptop',
        public_key: PEER_A,
        allowed_ips: '10.255.255.10/32',
        persistent_keepalive: 25,
      },
      // A peer added by hand has no comment to name it, so it is named by key.
      { name: PEER_B.slice(0, 8), public_key: PEER_B, allowed_ips: '10.255.255.11/32' },
    ]);
  });

  // The shape a HAND-BUILT tunnel actually has, which is the only kind that gets
  // adopted: CRLF line endings, an interface section full of PostUp/PostDown
  // lines, multi-value AllowedIPs, and a peer nobody bothered to comment.
  test('reads a hand-built config: CRLF, PostUp lines, multi-value AllowedIPs', () => {
    const conf = [
      '[Interface]',
      'Address = 10.255.255.1/24',
      'PrivateKey = secret',
      'PostUp = sysctl -w net.ipv4.ip_forward=1',
      'PostDown = iptables -D FORWARD -i wg0 -j ACCEPT',
      '',
      '[Peer]',
      '# peba laptop',
      `PublicKey = ${PEER_A}`,
      'AllowedIPs = 10.255.255.10/32, 10.255.255.99/32',
      '',
      '[Peer]',
      `PublicKey = ${PEER_B}`,
      'AllowedIPs = 10.255.255.11/32',
    ].join('\r\n');

    expect(parsePeerBlocks(conf)).toEqual([
      // No stray `\r` on either field — a carriage return smuggled into
      // AllowedIPs renders a config wg-quick rejects.
      {
        name: 'peba laptop',
        public_key: PEER_A,
        allowed_ips: '10.255.255.10/32, 10.255.255.99/32',
      },
      { name: PEER_B.slice(0, 8), public_key: PEER_B, allowed_ips: '10.255.255.11/32' },
    ]);
  });

  test('an empty or peerless config yields no peers', () => {
    expect(parsePeerBlocks('')).toEqual([]);
    expect(parsePeerBlocks('[Interface]\nPrivateKey = secret\n')).toEqual([]);
  });

  test('skips a block with no key or no AllowedIPs rather than importing a broken peer', () => {
    expect(parsePeerBlocks('[Peer]\nAllowedIPs = 10.255.255.2/32\n')).toEqual([]);
    expect(parsePeerBlocks(`[Peer]\nPublicKey = ${PEER_A}\n`)).toEqual([]);
  });
});

describe('parseDeclaredPeers — absent is not empty (celilo#765)', () => {
  test('an unset key is undefined, and a declared empty list stays an empty list', () => {
    expect(parseDeclaredPeers(undefined)).toBeUndefined();
    expect(parseDeclaredPeers(null)).toBeUndefined();
    expect(parseDeclaredPeers([])).toEqual([]);
  });
});

describe('planPeers', () => {
  const laptop = { name: 'laptop', public_key: PEER_A, allowed_ips: '10.255.255.10/32' };
  const phone = { name: 'phone', public_key: PEER_B, allowed_ips: '10.255.255.11/32' };

  /** Narrows to the rendering branch, failing loudly instead of `as`-casting. */
  function planned(plan: ReturnType<typeof planPeers>) {
    if (plan.status !== 'plan') throw new Error(`expected a plan, got ${plan.status}`);
    return plan;
  }

  /**
   * THE RECURRENCE GATE for celilo#765.
   *
   * These two inputs differ only in absent-vs-empty, and they must not be
   * treated the same. Give `peers` a `default: []` in the manifest, or write
   * `config.peers ?? []` anywhere on the way here, and both collapse into the
   * first: the tunnel keeps its peers forever and the last one cannot be
   * revoked.
   */
  test('an ABSENT declaration adopts the box; a DECLARED-EMPTY one does not', () => {
    const absent = planned(
      planPeers({ declared: undefined, registered: undefined, onBox: [laptop] }),
    );
    expect(absent.render).toEqual([laptop]);
    expect(absent.claim).toEqual([laptop]);
    expect(absent.drift).toEqual([]);

    // Not rendered as an adoption — and on a tunnel celilo has never owned, not
    // silently obeyed either. See the ambiguity test below.
    const empty = planPeers({ declared: [], registered: undefined, onBox: [laptop] });
    expect(empty.status).toBe('ambiguous-empty-declaration');

    // Once celilo owns the tunnel the two are still different: absent renders
    // celilo's record, empty renders nothing beyond it.
    const owned = planned(planPeers({ declared: [], registered: [], onBox: [laptop] }));
    expect(owned.render).toEqual([]);
    expect(
      renderTunnelBody({
        interface: 'wg0',
        listen_port: 51820,
        client_subnet: '10.255.255.0/24',
        peers: absent.render,
      }),
    ).not.toBe(
      renderTunnelBody({
        interface: 'wg0',
        listen_port: 51820,
        client_subnet: '10.255.255.0/24',
        peers: owned.render,
      }),
    );
  });

  test('revoking the LAST peer actually removes it', () => {
    // The operator deletes the final entry from a tunnel celilo owns. Nothing is
    // left to render, and the box's copy is drift rather than something to carry
    // forward. This is the case that was impossible before: it rendered
    // `[laptop]` forever, and the operator saw a clean deploy.
    const plan = planned(planPeers({ declared: [], registered: [], onBox: [laptop] }));
    expect(plan.render).toEqual([]);
    expect(plan.drift).toEqual([laptop]);
  });

  /**
   * THE INSTALLED-BASE GUARD, and it is not hypothetical: the live fleet's
   * wireguard has a stored `peers = []` right now.
   *
   * celilo's own variable-default seeding (`variables/context.ts`) persists a
   * real config row for any declared `default:`, and the previous manifest gave
   * `peers` a `default: []`. So every install that never set peers — which is
   * exactly the adoption case — has an empty list on record that the OPERATOR
   * never typed. Reading it as "revoke everything" would take down the admin
   * tunnel on the next deploy, which is the way into the box being deployed to.
   */
  test('an empty list on a tunnel celilo has never owned is refused, not obeyed', () => {
    const plan = planPeers({ declared: [], registered: undefined, onBox: [laptop] });
    expect(plan.status).toBe('ambiguous-empty-declaration');
    if (plan.status !== 'ambiguous-empty-declaration') throw new Error('unreachable');
    expect(plan.onBox).toEqual([laptop]);
  });

  test('...but an empty list on an EMPTY un-owned tunnel is not ambiguous', () => {
    // Nothing to lose, so nothing to ask about.
    const plan = planned(planPeers({ declared: [], registered: undefined, onBox: [] }));
    expect(plan.render).toEqual([]);
    expect(plan.claim).toEqual([]);
  });

  test('claiming writes the key even when there is nothing to import', () => {
    // The key EXISTING is what ends adoption. Skip the write when the import is
    // empty and celilo can never tell "never owned" from "owned, no peers" —
    // which is the ambiguity above, made permanent.
    const plan = planned(planPeers({ declared: [laptop], registered: undefined, onBox: [] }));
    expect(plan.claim).toEqual([]);
  });

  test('adoption ENDS — a later deploy renders from celilo, not the box', () => {
    // Same absent declaration as the adoption deploy, but celilo now holds a
    // record, so the box is no longer consulted for the render and nothing is
    // written back.
    const plan = planned(planPeers({ declared: undefined, registered: [laptop], onBox: [laptop] }));
    expect(plan.render).toEqual([laptop]);
    expect(plan.claim).toBeNull();
  });

  test('a peer added by hand on the box is drift, not state', () => {
    const plan = planned(planPeers({ declared: [laptop], registered: [], onBox: [laptop, phone] }));
    expect(plan.render).toEqual([laptop]);
    expect(plan.drift).toEqual([phone]);
  });

  test('renders the union of what the operator declared and what celilo holds', () => {
    const plan = planned(
      planPeers({ declared: [laptop], registered: [phone], onBox: [laptop, phone] }),
    );
    expect(plan.render).toEqual([laptop, phone]);
    expect(plan.drift).toEqual([]);
  });

  test('the operator wins over celilo for the same key, and it is rendered once', () => {
    // Two keys exist so a machine can never rewrite what an operator typed (D2).
    const renamed = { ...laptop, name: 'operator-says-this' };
    const plan = planned(planPeers({ declared: [renamed], registered: [laptop], onBox: [] }));
    expect(plan.render).toEqual([renamed]);
  });

  test('an owned, empty tunnel with nothing declared stays empty and writes nothing', () => {
    const plan = planPeers({ declared: undefined, registered: [], onBox: [] });
    expect(plan).toEqual({ status: 'plan', render: [], claim: null, drift: [] });
  });
});

describe('buildReadPeersCommand', () => {
  test('a missing config is not an error — there is simply nothing to adopt', () => {
    expect(buildReadPeersCommand('wg0')).toBe('cat /etc/wireguard/wg0.conf 2>/dev/null || true');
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
    const cmd = buildApplyTunnelCommand('wg0');
    expect(cmd).toContain('wg syncconf wg0');
    // `wg-quick down` would drop the session this deploy may be running over.
    expect(cmd).not.toContain('wg-quick down');
  });

  test('brings the interface up only when it is not already present', () => {
    const cmd = buildApplyTunnelCommand('wg0');
    expect(cmd).toContain('if ip link show wg0 > /dev/null 2>&1; then');
    expect(cmd).toContain('wg-quick up wg0');
  });

  test('validates before activating', () => {
    const cmd = buildApplyTunnelCommand('wg0');
    expect(cmd).toContain('wg-quick strip');
    expect(cmd).toContain('CELILO_WG_INVALID');
  });

  // Found by e2e, and it cost a run: `wg-quick` refuses any config file not
  // named `<valid-interface-name>.conf`, so staging into a bare `mktemp` path
  // failed validation before the config was even parsed — reported as
  // "your config is invalid" when the config was fine.
  test('stages into a file named <interface>.conf, which wg-quick requires', () => {
    const cmd = buildApplyTunnelCommand('wg0');
    expect(cmd).toContain('TMP="$TMPD/wg0.conf"');
    expect(cmd).toContain('mktemp -d');
  });

  test('keeps the staged private key out of /tmp', () => {
    // The staging directory holds a file containing the server private key.
    const cmd = buildApplyTunnelCommand('wg0');
    expect(cmd).toContain('mktemp -d /etc/wireguard/');
  });

  test('reports what wg-quick actually said, not just that it failed', () => {
    const cmd = buildApplyTunnelCommand('wg0');
    expect(cmd).toContain('WG_ERR=');
    expect(cmd).toContain('CELILO_WG_INVALID: $WG_ERR');
  });

  test('cleans up the staging directory on both paths', () => {
    const cmd = buildApplyTunnelCommand('wg0');
    expect(cmd.match(/rm -rf "\$TMPD"/g)).toHaveLength(2);
  });

  // celilo#765. The command used to splice the previous config's `[Peer]` blocks
  // onto the rendered body whenever module config declared none — which made the
  // BOX the standing source of truth: the last peer could not be revoked, and a
  // peer added by hand on the firewall survived every deploy forever. Adoption
  // is an import now (`planPeers`), done before the render, so there is nothing
  // left for this command to decide.
  test('never splices the running config back in — the render is the whole peer set', () => {
    const cmd = buildApplyTunnelCommand('wg0');
    expect(cmd).not.toContain('sed -n');
    expect(cmd).not.toContain('[Peer]');
    // The body is the only thing appended to the staged config.
    expect(cmd.match(/>> "\$TMP"/g)).toHaveLength(2);
  });

  test('touches no interface other than the declared one', () => {
    const cmd = buildApplyTunnelCommand('wg0');
    expect(cmd).not.toContain('wg1');
  });
});
