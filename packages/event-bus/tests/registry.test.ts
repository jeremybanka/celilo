import { describe, expect, it } from 'bun:test';
import { z } from 'zod';
import { defineEvents } from '../src/registry';
import { must } from './helpers';

describe('defineEvents', () => {
  it('accepts a raw zod schema as shorthand for the payload', () => {
    const events = defineEvents({
      'cert.rotated': z.object({ domain: z.string() }),
    });
    expect(events.has('cert.rotated')).toBe(true);
    expect(events.has('does.not.exist')).toBe(false);
    const schema = must(events.payloadSchema('cert.rotated'), 'a payload schema');
    expect(() => schema.parse({ domain: 'foo.com' })).not.toThrow();
    expect(() => schema.parse({ domain: 123 })).toThrow();
  });

  it('accepts {payload, replies} for query events', () => {
    const events = defineEvents({
      'domain.handler': {
        payload: z.object({ domain: z.string() }),
        replies: z.object({ module: z.string(), expires: z.number() }),
      },
    });
    expect(events.payloadSchema('domain.handler')).toBeDefined();
    expect(events.replySchema('domain.handler')).toBeDefined();
  });

  it('returns undefined replySchema when none declared', () => {
    const events = defineEvents({
      'cert.rotated': z.object({ domain: z.string() }),
    });
    expect(events.replySchema('cert.rotated')).toBeUndefined();
  });
});
