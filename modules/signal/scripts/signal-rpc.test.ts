import { describe, expect, test } from 'bun:test';
import { composeBody } from './notification';
import {
  type JsonRpcTransport,
  SignalRpcError,
  type SignalRpcOptions,
  checkLinked,
  receiveMessages,
  sendMessage,
} from './signal-rpc';

const ACCOUNT = '+15551234567';

function transportReturning(payload: unknown, ok = true, status = 200): JsonRpcTransport {
  return async () => ({
    ok,
    status,
    text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload)),
  });
}

const options = (transport: JsonRpcTransport): SignalRpcOptions => ({
  endpoint: 'http://10.0.0.5:8080/api/v1/rpc',
  account: ACCOUNT,
  transport,
});

describe('sendMessage', () => {
  test('returns the message timestamp on success', async () => {
    const result = await sendMessage(
      options(transportReturning({ jsonrpc: '2.0', result: { timestamp: 1722200000000 } })),
      '+15559999999',
      'hello',
    );
    expect(result.timestamp).toBe(1722200000000);
  });

  test('sends the recipient and body signal-cli expects', async () => {
    let captured = '';
    const transport: JsonRpcTransport = async (_url, init) => {
      captured = init.body;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ result: { timestamp: 1 } }),
      };
    };
    await sendMessage(options(transport), '+15559999999', 'disk full');

    const sent = JSON.parse(captured);
    expect(sent.method).toBe('send');
    expect(sent.params.account).toBe(ACCOUNT);
    expect(sent.params.recipient).toEqual(['+15559999999']);
    expect(sent.params.message).toBe('disk full');
  });

  // THE trap. signal-cli reports failures as a JSON-RPC error member with HTTP
  // 200, so checking response.ok alone reports a message as sent that Signal
  // rejected — a page nobody received, recorded as delivered.
  test('a JSON-RPC error inside a 200 response still throws', async () => {
    const transport = transportReturning({
      jsonrpc: '2.0',
      error: { code: -1, message: 'Unregistered user' },
    });
    await expect(sendMessage(options(transport), '+15550000000', 'x')).rejects.toThrow(
      'Unregistered user',
    );
  });

  test('an HTTP failure throws with the status', async () => {
    const transport = transportReturning('upstream down', false, 502);
    await expect(sendMessage(options(transport), '+1', 'x')).rejects.toThrow('HTTP 502');
  });

  test('non-JSON output throws rather than being silently ignored', async () => {
    const transport = transportReturning('<html>gateway</html>');
    await expect(sendMessage(options(transport), '+1', 'x')).rejects.toThrow('non-JSON');
  });

  // A send that reports success but returns nothing identifiable is not a
  // success we should record.
  test('a result without a timestamp throws', async () => {
    const transport = transportReturning({ result: {} });
    await expect(sendMessage(options(transport), '+1', 'x')).rejects.toBeInstanceOf(SignalRpcError);
  });
});

describe('receiveMessages', () => {
  test('extracts sender, body and a stable message id', async () => {
    const transport = transportReturning({
      result: [
        {
          envelope: {
            sourceNumber: '+15559999999',
            timestamp: 1722200000000,
            dataMessage: { message: 'K7QM2X' },
          },
        },
      ],
    });
    const messages = await receiveMessages(options(transport));
    expect(messages).toEqual([
      {
        senderAddress: '+15559999999',
        body: 'K7QM2X',
        receivedAt: 1722200000000,
        messageId: '+15559999999:1722200000000',
      },
    ]);
  });

  // Receipts, typing indicators and sync messages are not replies. Passing
  // them through would have celilo interpret them as unrecognised inbound.
  test('drops envelopes with no data message', async () => {
    const transport = transportReturning({
      result: [
        { envelope: { sourceNumber: '+1', timestamp: 1, receiptMessage: { isDelivery: true } } },
        { envelope: { sourceNumber: '+1', timestamp: 2, typingMessage: { action: 'STARTED' } } },
        { envelope: { sourceNumber: '+1', timestamp: 3, dataMessage: { message: 'ack' } } },
      ],
    });
    const messages = await receiveMessages(options(transport));
    expect(messages).toHaveLength(1);
    expect(messages[0].body).toBe('ack');
  });

  test('falls back to source when sourceNumber is absent', async () => {
    const transport = transportReturning({
      result: [
        { envelope: { source: '+15558888888', timestamp: 5, dataMessage: { message: 'ok' } } },
      ],
    });
    expect((await receiveMessages(options(transport)))[0].senderAddress).toBe('+15558888888');
  });

  // #460: the transport enrols as a secondary device of the operator's OWN
  // account, so a solo operator's route points at their own number and every
  // reply is a note-to-self. Those never arrive as a dataMessage.
  test('accepts a note-to-self reply, which arrives only as a sync transcript', async () => {
    const transport = transportReturning({
      result: [
        {
          envelope: {
            sourceNumber: ACCOUNT,
            timestamp: 1722200000001,
            syncMessage: {
              sentMessage: {
                destinationNumber: ACCOUNT,
                timestamp: 1722200000000,
                message: 'K7QM2X',
              },
            },
          },
        },
      ],
    });
    expect(await receiveMessages(options(transport))).toEqual([
      {
        senderAddress: ACCOUNT,
        body: 'K7QM2X',
        receivedAt: 1722200000000,
        messageId: `${ACCOUNT}:1722200000000`,
      },
    ]);
  });

  // The exclusion this widening must not undo: a message the operator sent
  // from their phone to somebody else is also a sync transcript, and is not a
  // reply to anything celilo asked.
  test('still ignores a transcript of a message sent to a third party', async () => {
    const transport = transportReturning({
      result: [
        {
          envelope: {
            sourceNumber: ACCOUNT,
            timestamp: 2,
            syncMessage: {
              sentMessage: {
                destinationNumber: '+15559999999',
                timestamp: 1,
                message: 'dinner at 8',
              },
            },
          },
        },
      ],
    });
    expect(await receiveMessages(options(transport))).toEqual([]);
  });

  test('de-duplicates a reply that arrives as both a transcript and an envelope', async () => {
    const transport = transportReturning({
      result: [
        {
          envelope: {
            sourceNumber: ACCOUNT,
            timestamp: 99,
            syncMessage: {
              sentMessage: { destinationNumber: ACCOUNT, timestamp: 42, message: 'K7QM2X' },
            },
          },
        },
        { envelope: { sourceNumber: ACCOUNT, timestamp: 42, dataMessage: { message: 'K7QM2X' } } },
      ],
    });
    expect(await receiveMessages(options(transport))).toHaveLength(1);
  });

  test('an empty queue yields no messages', async () => {
    expect(await receiveMessages(options(transportReturning({ result: [] })))).toEqual([]);
  });

  test('a non-array result yields no messages rather than throwing', async () => {
    expect(await receiveMessages(options(transportReturning({ result: null })))).toEqual([]);
  });

  /**
   * The live failure this module shipped with. A daemon started WITHOUT
   * `--receive-mode=manual` is already receiving continuously, so it refuses
   * the read call entirely — as a JSON-RPC error inside an HTTP 200, like
   * every other signal-cli failure.
   *
   * This must THROW, never resolve to an empty list: a refusal that looks like
   * an empty queue is indistinguishable from nobody having replied, which is
   * exactly how the broken ack path stayed invisible through a week of polls
   * reporting "0 message(s)".
   */
  test('a daemon that refuses the read throws instead of reporting an empty queue', async () => {
    const transport = transportReturning({
      jsonrpc: '2.0',
      error: {
        code: -32001,
        message: 'Receive command cannot be used if messages are already being received.',
      },
    });

    await expect(receiveMessages(options(transport))).rejects.toThrow(SignalRpcError);
    await expect(receiveMessages(options(transport))).rejects.toThrow(/already being received/);
  });
});

describe('checkLinked', () => {
  // Reachability is not health: a device whose link was revoked from the
  // primary phone answers HTTP perfectly and can send nothing.
  test('linked when the account is present', async () => {
    const transport = transportReturning({ result: [{ number: ACCOUNT }] });
    expect(await checkLinked(options(transport))).toBe('linked');
  });

  // No accounts at all is a FRESH install waiting on the QR scan — an
  // expected state, not a broken transport. Reporting it as revoked would
  // fail every first deploy of this module.
  test('never_linked when no account has been set up', async () => {
    const transport = transportReturning({ result: [] });
    expect(await checkLinked(options(transport))).toBe('never_linked');
  });

  // An account exists but is not ours: the link was revoked from the primary
  // phone. This is the case worth waking someone for.
  test('revoked when a different account is linked', async () => {
    const transport = transportReturning({ result: [{ number: '+19998887777' }] });
    expect(await checkLinked(options(transport))).toBe('revoked');
  });

  test('handles the wrapped accounts shape', async () => {
    const transport = transportReturning({ result: { accounts: [{ number: ACCOUNT }] } });
    expect(await checkLinked(options(transport))).toBe('linked');
  });
});

describe('composeBody', () => {
  test('appends a bare reply instruction when a token is present', () => {
    expect(composeBody({ address: '+1', body: 'caddy is down', token: 'K7QM2X' })).toBe(
      'caddy is down\n\nreply K7QM2X',
    );
  });

  test('sends the body unchanged when no reply is possible', () => {
    expect(composeBody({ address: '+1', body: 'caddy is down' })).toBe('caddy is down');
  });
});
