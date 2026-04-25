import { describe, expect, test } from 'bun:test';
import { clientIp, createRateLimiter } from './rate-limit';

describe('createRateLimiter', () => {
  test('allows up to max, then rejects', () => {
    const limiter = createRateLimiter({ max: 3, windowMs: 60_000, now: () => 0 });
    expect(limiter.take('1.1.1.1').ok).toBe(true);
    expect(limiter.take('1.1.1.1').ok).toBe(true);
    expect(limiter.take('1.1.1.1').ok).toBe(true);
    const over = limiter.take('1.1.1.1');
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.retryAfterSec).toBeGreaterThan(0);
  });

  test('distinct IPs are tracked separately', () => {
    const limiter = createRateLimiter({ max: 1, windowMs: 60_000, now: () => 0 });
    expect(limiter.take('1.1.1.1').ok).toBe(true);
    expect(limiter.take('2.2.2.2').ok).toBe(true); // different IP, fresh allowance
    expect(limiter.take('1.1.1.1').ok).toBe(false);
  });

  test('bucket resets after window elapses', () => {
    let t = 0;
    const limiter = createRateLimiter({ max: 1, windowMs: 1000, now: () => t });
    expect(limiter.take('1.1.1.1').ok).toBe(true);
    expect(limiter.take('1.1.1.1').ok).toBe(false);
    t = 1001;
    expect(limiter.take('1.1.1.1').ok).toBe(true);
  });

  test('retryAfterSec reflects remaining window', () => {
    const limiter = createRateLimiter({ max: 1, windowMs: 60_000, now: () => 0 });
    limiter.take('1.1.1.1');
    const r = limiter.take('1.1.1.1');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.retryAfterSec).toBeLessThanOrEqual(60);
      expect(r.retryAfterSec).toBeGreaterThan(0);
    }
  });
});

describe('clientIp', () => {
  function req(headers: Record<string, string>): Request {
    return new Request('http://x/', { headers });
  }
  const stubServer = {
    requestIP: () => ({ address: '10.0.0.1' }),
  };

  test('uses X-Forwarded-For first entry when present', () => {
    expect(clientIp(req({ 'x-forwarded-for': '1.1.1.1, 2.2.2.2' }), stubServer)).toBe('1.1.1.1');
  });

  test('falls back to Bun.Server.requestIP when XFF absent', () => {
    expect(clientIp(req({}), stubServer)).toBe('10.0.0.1');
  });

  test('returns "unknown" when neither available', () => {
    expect(clientIp(req({}), { requestIP: () => null })).toBe('unknown');
  });
});
