/**
 * The `notification` capability factory.
 *
 * The factory is the one file in this module that celilo invokes through the
 * capability loader rather than as a hook, and it was the only script here
 * without a test. It shipped calling `rpcEndpoint(...)` without importing it,
 * so invoking it threw `rpcEndpoint is not defined` — which the loader converts
 * into `Module "signal" does not provide the notification capability`, an error
 * that points at deployment instead of at a missing import.
 *
 * Nothing caught it: the module has no tsconfig, so its TypeScript is never
 * typechecked, and module tests do not run in CI at all. These tests therefore
 * assert the thing that actually broke — that the factory can be CALLED, and
 * that calling it yields a usable capability.
 */

import { describe, expect, test } from 'bun:test';
import notificationFactory from './notification';

const SYSTEMS = [{ name: 'main', ipv4_address: '10.0.120.11', hostname: 'signal' }];

// The loader calls this factory with a framework-built context; the test
// mirrors its shape, not its full type, so it is cast to the factory's own
// parameter type rather than spelled out.
type FactoryContext = Parameters<typeof notificationFactory>[0];

function context(over: Record<string, unknown> = {}): FactoryContext {
  return {
    config: { rpc_port: 8080 },
    secrets: { account_number: '+15551234567' },
    systems: SYSTEMS,
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    ...over,
  } as unknown as FactoryContext;
}

describe('notification capability factory', () => {
  test('can be invoked — every identifier it references is in scope', () => {
    // The regression guard. Before the missing import was restored this threw
    // `ReferenceError: rpcEndpoint is not defined`.
    expect(() => notificationFactory(context())).not.toThrow();
  });

  test('produces a capability exposing send and receive', () => {
    const capability = notificationFactory(context());

    expect(typeof capability.send).toBe('function');
    // `receive` is what makes this transport bidirectional — the framework
    // reads its presence to decide whether routes here can acknowledge.
    expect(typeof capability.receive).toBe('function');
  });

  test('refuses to build when the module has no deployed system', () => {
    // The endpoint is derived from infrastructure, so there is nothing sensible
    // to fall back to — failing loudly beats sending nowhere.
    expect(() => notificationFactory(context({ systems: [] }))).toThrow(/no deployed system/);
  });
});
