/**
 * The `notification` capability, over signal-cli.
 *
 * `send` is required; `receive` is what makes this transport bidirectional —
 * its presence is how the framework knows routes here can acknowledge.
 *
 * Recipient addresses are NOT configured here. They arrive per call from
 * celilo's routes table, so adding a person never requires redeploying this
 * module (design D8).
 */

import { defineCapabilityFunction } from '@celilo/capabilities';
import type {
  HookLogger,
  InboundMessage,
  NotificationCapability,
  ReceiveResult,
  SendNotificationRequest,
  SendNotificationResult,
} from '@celilo/capabilities';
import type { SignalConfig } from '../celilo/types';
// The daemon address is derived from the deployed system, so it lives with the
// health check that first needed it. Without this import the factory throws
// `rpcEndpoint is not defined` the moment it is invoked — and the capability
// loader turns that into "signal does not provide the notification capability",
// which points at deployment rather than at the real cause.
import { rpcEndpoint } from './health-check';
import { type SignalRpcOptions, receiveMessages, sendMessage } from './signal-rpc';

interface SignalSecrets {
  account_number: string;
  [key: string]: string;
}

export interface CreateSignalNotifierDeps {
  rpc: SignalRpcOptions;
  logger: HookLogger;
}

/**
 * Compose the body actually sent.
 *
 * The token goes on its own line with a bare instruction. At 3am, on a phone,
 * the reply must be obvious without re-reading the message — so it is "reply
 * K7QM2X", not a menu.
 */
export function composeBody(request: SendNotificationRequest): string {
  if (!request.token) return request.body;
  return `${request.body}\n\nreply ${request.token}`;
}

export function createSignalNotifier(deps: CreateSignalNotifierDeps): NotificationCapability {
  return {
    async send(request: SendNotificationRequest): Promise<SendNotificationResult> {
      const body = composeBody(request);
      // Do not log the body: an interview answer or an alert detail may carry
      // more than belongs in a hook log.
      deps.logger.info(`Sending Signal message to ${request.address}`);
      const result = await sendMessage(deps.rpc, request.address, body);
      return { messageId: String(result.timestamp) };
    },

    async receive(cursor: string | null): Promise<ReceiveResult> {
      const received = await receiveMessages(deps.rpc);

      // signal-cli holds the read cursor server-side, so `cursor` is advisory
      // here. It is still returned (as the newest messageId) so the framework
      // has something stable to persist and so a future transport that DOES
      // need a client cursor slots in without a contract change.
      const messages: InboundMessage[] = received.map((message) => ({
        senderAddress: message.senderAddress,
        body: message.body,
        receivedAt: message.receivedAt,
        messageId: message.messageId,
      }));

      if (messages.length > 0) {
        deps.logger.info(`Received ${messages.length} Signal message(s)`);
      }

      return {
        messages,
        cursor: messages.length > 0 ? messages[messages.length - 1].messageId : cursor,
      };
    },
  };
}

export default defineCapabilityFunction<'notification', SignalConfig, SignalSecrets>({
  capability: 'notification',
  handler: ({ config, secrets, logger, systems }) =>
    createSignalNotifier({
      rpc: {
        endpoint: rpcEndpoint(systems, config.rpc_port, config.rpc_endpoint),
        account: secrets.account_number,
        transport: (url, init) => fetch(url, init),
      },
      logger,
    }),
});
