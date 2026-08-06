import { describe, expect, test } from 'bun:test';
import { Buffer } from 'node:buffer';
import { PublishBodyError, parsePublishBody } from './publish-body';
import { computeIntegrity } from './storage';

const TARBALL = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 1, 2, 3, 4]);
const BASE64 = Buffer.from(TARBALL).toString('base64');
const INTEGRITY = computeIntegrity(TARBALL);

function publishDoc(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    _id: '@celilo/cli',
    name: '@celilo/cli',
    'dist-tags': { latest: '1.2.3' },
    versions: {
      '1.2.3': {
        name: '@celilo/cli',
        version: '1.2.3',
        dist: { integrity: INTEGRITY, tarball: 'https://x/cli-1.2.3.tgz' },
      },
    },
    _attachments: {
      'cli-1.2.3.tgz': {
        content_type: 'application/octet-stream',
        data: BASE64,
        length: TARBALL.byteLength,
      },
    },
    ...overrides,
  };
}

describe('parsePublishBody', () => {
  test('extracts name, version, tarball bytes, and declared integrity', () => {
    const parsed = parsePublishBody('@celilo/cli', publishDoc());
    expect(parsed.name).toBe('@celilo/cli');
    expect(parsed.version).toBe('1.2.3');
    expect(parsed.tarball).toEqual(TARBALL);
    expect(parsed.declaredIntegrity).toBe(INTEGRITY);
  });

  test('declaredIntegrity is undefined when the manifest omits dist.integrity', () => {
    const doc = publishDoc({
      versions: { '1.2.3': { name: '@celilo/cli', version: '1.2.3', dist: {} } },
    });
    expect(parsePublishBody('@celilo/cli', doc).declaredIntegrity).toBeUndefined();
  });

  test('rejects a body whose name disagrees with the URL package', () => {
    expect(() => parsePublishBody('@celilo/other', publishDoc())).toThrow(PublishBodyError);
  });

  test('rejects a non-object body', () => {
    expect(() => parsePublishBody('@celilo/cli', 'nope')).toThrow(PublishBodyError);
    expect(() => parsePublishBody('@celilo/cli', null)).toThrow(PublishBodyError);
  });

  test('rejects when versions carries not exactly one entry', () => {
    expect(() => parsePublishBody('@celilo/cli', publishDoc({ versions: {} }))).toThrow(
      /exactly one/,
    );
  });

  test('rejects when _attachments is missing', () => {
    const doc = publishDoc();
    delete doc._attachments;
    expect(() => parsePublishBody('@celilo/cli', doc)).toThrow(PublishBodyError);
  });

  test('rejects when attachment data is not a base64 string', () => {
    const doc = publishDoc({
      _attachments: { 'cli-1.2.3.tgz': { data: 123 } },
    });
    expect(() => parsePublishBody('@celilo/cli', doc)).toThrow(/base64/);
  });
});
