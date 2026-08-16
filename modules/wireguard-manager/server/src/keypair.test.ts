import { describe, expect, test } from 'bun:test';
import { KeypairUnsupportedError, generateKeypair } from './keypair';

/**
 * Bun implements WebCrypto, so this exercises the REAL X25519 path rather than a
 * mock. That matters: the whole risk in this file is the PKCS#8 slice, and a
 * mocked `exportKey` would return whatever the test author assumed the encoding
 * was — proving only that the assumption is self-consistent.
 */
describe('generateKeypair (real WebCrypto)', () => {
  test('produces two distinct 44-character base64 keys', async () => {
    const pair = await generateKeypair();
    expect(pair.publicKey).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(pair.privateKey).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(pair.publicKey).not.toBe(pair.privateKey);
  });

  test('generates a different key every time', async () => {
    const [a, b] = await Promise.all([generateKeypair(), generateKeypair()]);
    expect(a.privateKey).not.toBe(b.privateKey);
    expect(a.publicKey).not.toBe(b.publicKey);
  });

  /**
   * 32 bytes → 44 base64 characters. This is what catches a wrong PKCS#8 slice:
   * taking too much or too little still base64s to *something*, and a key of the
   * wrong length is the failure that presents as "the tunnel just never
   * connects" rather than as an error anyone can act on.
   */
  test('both keys decode to exactly 32 bytes', async () => {
    const pair = await generateKeypair();
    for (const key of [pair.publicKey, pair.privateKey]) {
      expect(Uint8Array.from(atob(key), (c) => c.charCodeAt(0))).toHaveLength(32);
    }
  });

  test('refuses when the platform has no WebCrypto, rather than falling back', async () => {
    // The tempting fallback is "generate it on the server", which silently
    // discards the property this file exists to hold. Refusing is the feature.
    //
    // `null`, not `undefined`: a default parameter fires only on `undefined`, so
    // passing that would quietly exercise the REAL implementation and the test
    // would pass while proving nothing.
    await expect(generateKeypair(null as unknown as SubtleCrypto)).rejects.toThrow(
      KeypairUnsupportedError,
    );
  });

  test('refuses when X25519 is unavailable, and says why it matters', async () => {
    const noX25519 = {
      generateKey: async () => {
        throw new Error('Unrecognized algorithm name');
      },
    } as unknown as SubtleCrypto;

    await expect(generateKeypair(noX25519)).rejects.toThrow(/never leaves your device/);
  });

  /**
   * The guard against a different PKCS#8 encoding. If a platform ever wraps the
   * key differently, slicing at a fixed offset would yield a plausible-looking
   * key that never handshakes — so the length is asserted and the code refuses
   * to guess.
   */
  test('refuses an unexpected private-key encoding instead of slicing blindly', async () => {
    const realPair = await generateKeypair();
    expect(realPair.privateKey).toBeTruthy();

    const oddEncoding = {
      generateKey: async () => ({ publicKey: {}, privateKey: {} }) as CryptoKeyPair,
      exportKey: async (format: string) =>
        format === 'raw' ? new ArrayBuffer(32) : new ArrayBuffer(64),
    } as unknown as SubtleCrypto;

    await expect(generateKeypair(oddEncoding)).rejects.toThrow(/refusing to guess/);
  });
});
