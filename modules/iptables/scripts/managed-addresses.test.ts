import { describe, expect, test } from 'bun:test';
import { createMockRunner } from '@celilo/capabilities';
import {
  persistManagedAddresses,
  renderManagedAddressesScript,
  renderManagedAddressesUnit,
} from './managed-addresses';

describe('managed firewall addresses', () => {
  test('orders the boot reconciler after networking and before dnsmasq', () => {
    const unit = renderManagedAddressesUnit();

    expect(unit).toContain('Wants=network-online.target');
    expect(unit).toContain('After=network-online.target');
    expect(unit).toContain('Before=dnsmasq.service');
    expect(unit).toContain('ExecStart=/bin/sh /etc/celilo/iptables-managed-addresses.sh');
    expect(unit).toContain('WantedBy=multi-user.target');
  });

  test('renders a stable desired set and only withdraws addresses in Celilo ownership state', () => {
    const script = renderManagedAddressesScript([
      { ip: '10.77.30.11', iface: 'enp5s0' },
      { ip: '10.77.20.253', iface: 'enp3s0' },
      { ip: '10.77.30.11', iface: 'enp5s0' },
    ]);

    expect(script.match(/10\.77\.30\.11 enp5s0/g)).toHaveLength(1);
    expect(script.indexOf('10.77.20.253 enp3s0')).toBeLessThan(
      script.indexOf('10.77.30.11 enp5s0'),
    );
    expect(script).toContain('ip addr replace "$address/32" dev "$iface"');
    expect(script).toContain('done < "$state_file"');
    expect(script).toContain('ip addr del "$address/32" dev "$iface"');
    expect(script.indexOf('ip addr replace')).toBeLessThan(script.indexOf('ip addr del'));
    expect(script).not.toContain('ip -o addr show');
  });

  test('installs the unit and reconciler through rendered-config primitives', () => {
    const { run, calls } = createMockRunner([
      {
        match: 'iptables-managed-addresses.sh',
        result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' },
      },
      {
        match: 'celilo-iptables-addresses.service',
        result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' },
      },
    ]);

    persistManagedAddresses(run, '10.77.20.1', [{ ip: '10.77.20.253', iface: 'enp3s0' }]);

    expect(calls).toHaveLength(2);
    expect(calls[0].cmd).toContain('systemd-analyze verify');
    expect(calls[0].cmd).toContain('systemctl daemon-reload');
    expect(calls[0].cmd).toContain('systemctl enable celilo-iptables-addresses.service');
    expect(calls[1].cmd).toContain('sh -n');
    expect(calls[1].cmd).toContain('systemctl restart celilo-iptables-addresses.service');
    expect(calls[1].input).toContain('10.77.20.253 enp3s0');
  });

  test('does not render the script when the unit install fails', () => {
    const { run, calls } = createMockRunner([
      {
        match: 'celilo-iptables-addresses.service',
        result: { ok: false, stdout: '', stderr: 'unit rejected' },
      },
    ]);

    expect(() => persistManagedAddresses(run, '10.77.20.1', [])).toThrow(
      /managed-address unit converge failed: unit rejected/,
    );
    expect(calls).toHaveLength(1);
  });
});
