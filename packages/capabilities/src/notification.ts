/**
 * @celilo/capabilities - notification capability interface
 *
 * Shape of the notification capability: how celilo reaches a human, and —
 * for transports that support it — how a human replies.
 *
 * Transports are ORDINARY MODULES, not a separate service registry. A
 * self-hosted transport (signal-cli) needs a system; a credential-only
 * transport (an SMS or SMTP API) needs none, on the `modules/namecheap`
 * pattern. Both provide this capability, and the routing layer does not care
 * which. See openspec/changes/add-alerting/design.md D1.
 *
 * Recipient addresses do NOT live here. A transport holds exactly one
 * credential — its own sender identity — while recipients are addresses on
 * celilo's `routes` table. Putting recipients in module config would make
 * adding a person a module redeploy (design D8).
 */

/**
 * One outbound message.
 *
 * `token` is present only when a reply is meaningful and the transport is
 * bidirectional. It is minted per DELIVERY, not per alert, so an inbound
 * reply identifies both what is being answered and which route answered it
 * (design D10).
 */
export interface SendNotificationRequest {
  /** Transport-specific recipient address (phone number, email, topic). */
  address: string;
  /** Plain-text message body. Transports MUST NOT assume rich formatting. */
  body: string;
  /** Reply token to quote back. Omitted for unidirectional transports. */
  token?: string;
}

export interface SendNotificationResult {
  /**
   * Transport-assigned identifier for the sent message. Used for
   * troubleshooting only — celilo correlates replies by `token`, never by
   * this value.
   */
  messageId: string;
}

/**
 * One inbound message collected from a bidirectional transport.
 *
 * celilo authenticates an inbound action on two factors: a valid unexpired
 * token AND a `senderAddress` matching the route that token was issued to.
 * Transports therefore MUST report the true sender rather than a display
 * name (spec: *Inbound replies are authenticated by token and sender*).
 */
export interface InboundMessage {
  /** Sender's transport address, in the same form `routes.address` holds. */
  senderAddress: string;
  /** Raw message text. celilo parses the token and action from this. */
  body: string;
  /** When the transport received it (epoch ms). */
  receivedAt: number;
  /**
   * Transport-assigned message identifier. celilo uses it only to advance
   * its receive cursor; inbound processing is idempotent, so at-least-once
   * delivery is safe (design R4).
   */
  messageId: string;
}

/**
 * Public interface exposed by the `notification` capability to the
 * framework.
 *
 * Unlike most capabilities, the primary consumer is celilo itself (the
 * alert escalation path and the interview responder) rather than another
 * module.
 */
export interface NotificationCapability {
  /** Deliver one message. Throws on transport failure; celilo records it. */
  send(request: SendNotificationRequest): Promise<SendNotificationResult>;

  /**
   * Collect messages received since `cursor`, oldest first, and return the
   * cursor to pass next time.
   *
   * OPTIONAL — and its absence is the directionality flag. A transport that
   * omits `receive` is unidirectional, which the framework surfaces as
   * `routes.can_ack = false`: such a route can never acknowledge, so
   * escalation past it always proceeds (spec: *Unidirectional transport
   * cannot acknowledge*).
   *
   * `cursor` is null on first call. Its meaning is transport-defined;
   * celilo persists it opaquely.
   */
  receive?(cursor: string | null): Promise<ReceiveResult>;
}

export interface ReceiveResult {
  messages: InboundMessage[];
  /** Opaque cursor to pass to the next `receive` call. */
  cursor: string | null;
}
