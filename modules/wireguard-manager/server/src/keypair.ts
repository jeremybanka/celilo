/**
 * WireGuard keypair generation, in the BROWSER.
 *
 * This is the property the whole design is arranged around: the private key is
 * generated on the device that will use it and never leaves. The app, the
 * module and celilo only ever see the public half, so compromising this web app
 * does not compromise a single client's tunnel (design D5).
 *
 * WireGuard keys are Curve25519, which WebCrypto exposes as `X25519`. Nothing is
 * hand-rolled here — deriving a public key from a private one is exactly the
 * kind of arithmetic that is easy to get subtly and silently wrong.
 *
 * Extracting the RAW private key is the only awkward part. WebCrypto exports a
 * private key as PKCS#8 DER, and WireGuard wants the bare 32 bytes. For X25519
 * the DER prefix is a fixed 16 bytes (RFC 8410's CurvePrivateKey wrapper), so
 * the key is the last 32 — asserted rather than assumed, because a silent
 * off-by-N here yields a key that looks right, base64s to the right length, and
 * simply never completes a handshake.
 */

export interface Keypair {
  /** Base64, 44 characters. Sent to the server. */
  publicKey: string;
  /** Base64, 44 characters. NEVER sent anywhere. */
  privateKey: string;
}

export class KeypairUnsupportedError extends Error {}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Generate a keypair using the platform's own X25519 implementation.
 *
 * Throws `KeypairUnsupportedError` when the browser has no X25519 — which is a
 * real possibility on older builds. Failing loudly matters more than usual
 * here: the fallback everyone reaches for is "generate it on the server", and
 * that quietly discards the property this exists to hold.
 */
export async function generateKeypair(
  subtle: SubtleCrypto = globalThis.crypto?.subtle,
): Promise<Keypair> {
  if (!subtle?.generateKey) {
    throw new KeypairUnsupportedError(
      'this browser has no WebCrypto; a key cannot be generated here, and generating it on the server would mean the server holding your private key',
    );
  }

  let pair: CryptoKeyPair;
  try {
    pair = (await subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair;
  } catch (cause) {
    throw new KeypairUnsupportedError(
      'this browser cannot generate X25519 keys. Use a current Firefox, Chrome or Safari — the key must be generated here so that it never leaves your device.',
      { cause },
    );
  }

  const rawPublic = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  const pkcs8 = new Uint8Array(await subtle.exportKey('pkcs8', pair.privateKey));

  if (rawPublic.length !== 32) {
    throw new KeypairUnsupportedError(
      `expected a 32-byte X25519 public key, got ${rawPublic.length}`,
    );
  }
  // RFC 8410: the PKCS#8 wrapper around a 32-byte X25519 key is 16 bytes.
  // Checked rather than trusted — a different length means a different encoding,
  // and slicing blindly would produce a plausible key that never handshakes.
  if (pkcs8.length !== 48) {
    throw new KeypairUnsupportedError(
      `expected a 48-byte PKCS#8 X25519 private key, got ${pkcs8.length}; refusing to guess where the key starts`,
    );
  }

  return {
    publicKey: toBase64(rawPublic),
    privateKey: toBase64(pkcs8.slice(16)),
  };
}
