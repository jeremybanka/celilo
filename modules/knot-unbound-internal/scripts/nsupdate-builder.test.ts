import { describe, expect, test } from 'bun:test';
import {
  buildAddUpdateLine,
  buildDeleteRrsetUpdateLine,
  buildDeleteUpdateLine,
  buildNsupdateCommand,
  buildNsupdateScript,
  fqdn,
} from './nsupdate-builder';

describe('fqdn', () => {
  test('appends trailing dot when missing', () => {
    expect(fqdn('www.example.org')).toBe('www.example.org.');
  });

  test('leaves already-qualified name unchanged', () => {
    expect(fqdn('www.example.org.')).toBe('www.example.org.');
  });

  test('handles empty string', () => {
    expect(fqdn('')).toBe('.');
  });
});

describe('buildAddUpdateLine', () => {
  test('defaults TTL to 300', () => {
    expect(buildAddUpdateLine({ host: 'www.example.org', type: 'A', value: '1.2.3.4' })).toBe(
      'update add www.example.org. 300 A 1.2.3.4',
    );
  });

  test('uses supplied TTL', () => {
    expect(
      buildAddUpdateLine({ host: 'www.example.org', type: 'A', value: '1.2.3.4', ttl: 60 }),
    ).toBe('update add www.example.org. 60 A 1.2.3.4');
  });

  test('qualifies unqualified host', () => {
    expect(buildAddUpdateLine({ host: 'api', type: 'A', value: '10.0.0.1' })).toBe(
      'update add api. 300 A 10.0.0.1',
    );
  });
});

describe('buildDeleteUpdateLine', () => {
  test('omits TTL', () => {
    expect(buildDeleteUpdateLine({ host: 'www.example.org', type: 'A', value: '1.2.3.4' })).toBe(
      'update delete www.example.org. A 1.2.3.4',
    );
  });
});

describe('buildDeleteRrsetUpdateLine', () => {
  test('deletes every current value for the host and type', () => {
    expect(buildDeleteRrsetUpdateLine({ host: 'www.example.org', type: 'A' })).toBe(
      'update delete www.example.org. A',
    );
  });
});

describe('buildNsupdateScript', () => {
  test('defaults to Knot port 5353', () => {
    const script = buildNsupdateScript({
      serverIp: '10.0.10.5',
      zone: 'example.org',
      updates: ['update add www.example.org. 300 A 1.2.3.4'],
    });

    expect(script.split('\n')).toEqual([
      'server 10.0.10.5 5353',
      'zone example.org.',
      'update add www.example.org. 300 A 1.2.3.4',
      'send',
      '',
    ]);
  });

  test('honors custom port', () => {
    const script = buildNsupdateScript({
      serverIp: '10.0.10.5',
      serverPort: 53,
      zone: 'example.org',
      updates: [],
    });

    expect(script.startsWith('server 10.0.10.5 53\n')).toBe(true);
  });

  test('preserves update order', () => {
    const script = buildNsupdateScript({
      serverIp: '10.0.10.5',
      zone: 'example.org',
      updates: ['update delete www. A 1.1.1.1', 'update add www. 300 A 2.2.2.2'],
    });

    const lines = script.split('\n');
    expect(lines[2]).toBe('update delete www. A 1.1.1.1');
    expect(lines[3]).toBe('update add www. 300 A 2.2.2.2');
  });

  test('always terminates with send + blank line', () => {
    const script = buildNsupdateScript({
      serverIp: '10.0.10.5',
      zone: 'example.org',
      updates: [],
    });

    expect(script.endsWith('send\n')).toBe(true);
  });
});

describe('buildNsupdateCommand', () => {
  test('builds hmac-sha256 TSIG invocation', () => {
    expect(buildNsupdateCommand({ keyName: 'celilo-key', keySecret: 'abc==' })).toBe(
      'nsupdate -y hmac-sha256:celilo-key:abc==',
    );
  });
});
