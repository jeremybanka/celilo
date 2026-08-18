import { describe, expect, test } from 'bun:test';

const templatePath = new URL(
  '../ansible/roles/dns_internal/templates/unbound.conf.j2',
  import.meta.url,
);

describe('Unbound configuration template', () => {
  test('does not collide with Ubuntu systemd-resolved stub listeners', async () => {
    const template = await Bun.file(templatePath).text();

    expect(template).toContain('interface: 127.0.0.1');
    expect(template).toContain("interface: {{ target_ip | regex_replace('/.*', '') }}");
    expect(template).not.toContain('interface: 0.0.0.0');
  });
});
