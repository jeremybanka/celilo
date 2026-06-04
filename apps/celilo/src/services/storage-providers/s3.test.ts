/**
 * Recurrence gate for ISS-0016: the S3 provider's upload() must send a
 * self-describing, replayable Buffer body — NOT a one-shot Node read stream.
 *
 * The original bug passed `createReadStream(localPath)` as PutObject Body with
 * no ContentLength; AWS SDK v3 fell back to aws-chunked streaming and failed
 * with "The request body terminated unexpectedly" (and couldn't replay the
 * stream across S3's retries/redirects). The verify path used a string body
 * (length known) and so never exercised the broken path — every real S3 backup
 * silently failed. These tests upload a REAL on-disk file and assert the body
 * is a Buffer, so a regression back to a stream is caught here.
 *
 * No live S3 / MinIO harness exists, so we intercept S3Client.prototype.send
 * and inspect the command the provider builds.
 */

import { type Mock, afterEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { type S3StorageConfig, createS3StorageProvider } from './s3';

const CONFIG: S3StorageConfig = {
  bucket: 'test-bucket',
  region: 'us-east-1',
  endpoint: 'http://localhost:9000',
  accessKeyId: 'test-key',
  secretAccessKey: 'test-secret',
};

describe('s3 storage provider (ISS-0016)', () => {
  let dir: string | undefined;
  // biome-ignore lint/suspicious/noExplicitAny: send() is heavily overloaded; the test only reads .input.
  let sendSpy: Mock<(command: any) => Promise<unknown>> | undefined;

  afterEach(() => {
    sendSpy?.mockRestore();
    sendSpy = undefined;
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  it('uploads a real on-disk file as a self-describing Buffer body, not a stream', async () => {
    dir = mkdtempSync(join(tmpdir(), 's3-upload-'));
    const file = join(dir, 'envelope.tar.gz');
    // A multi-KB real file — the case that broke against live S3.
    const bytes = Buffer.from('celilo backup envelope payload — '.repeat(2000));
    writeFileSync(file, bytes);

    // biome-ignore lint/suspicious/noExplicitAny: capturing the built command.
    const sent: any[] = [];
    sendSpy = spyOn(S3Client.prototype, 'send').mockImplementation(async (command: unknown) => {
      sent.push(command);
      return {};
    });

    const provider = createS3StorageProvider(CONFIG);
    await provider.upload(file, 'celilo-mgmt/2026/envelope.tar.gz');

    expect(sent).toHaveLength(1);
    const command = sent[0];
    expect(command).toBeInstanceOf(PutObjectCommand);

    const body = command.input.Body;
    // The regression gate: a Node read stream (the original bug) is not a Buffer.
    expect(Buffer.isBuffer(body)).toBe(true);
    expect(body instanceof Readable).toBe(false);
    // Self-describing length == the whole file: the SDK derives ContentLength
    // and can replay the body across retries/redirects.
    expect(body.length).toBe(bytes.length);
    expect(Buffer.compare(body, bytes)).toBe(0);
    // Key is prefixed with the backup namespace.
    expect(command.input.Key).toBe('celilo-backups/celilo-mgmt/2026/envelope.tar.gz');
    expect(command.input.Bucket).toBe('test-bucket');
  });

  it('downloads a multi-chunk response body to disk intact (short-read safe)', async () => {
    dir = mkdtempSync(join(tmpdir(), 's3-download-'));
    const out = join(dir, 'restored.bin');
    const chunks = [Buffer.from('chunk-1-'), Buffer.from('chunk-2-'), Buffer.from('chunk-3')];
    const expected = Buffer.concat(chunks);

    sendSpy = spyOn(S3Client.prototype, 'send').mockImplementation(async (command: unknown) => {
      expect(command).toBeInstanceOf(GetObjectCommand);
      const body = new Readable({ read() {} });
      // Push several chunks separately to model short reads over the wire.
      for (const chunk of chunks) body.push(chunk);
      body.push(null);
      return { Body: body };
    });

    const provider = createS3StorageProvider(CONFIG);
    await provider.download('celilo-mgmt/2026/envelope.tar.gz', out);

    expect(readFileSync(out)).toEqual(expected);
  });
});
