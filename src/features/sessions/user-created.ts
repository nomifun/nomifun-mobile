import { inputDeliveryResponse, type InputDelivery, type SendMessageResult } from './message-command';
import { dedupeKey, type ChatMessage } from './stream';

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The HTTP observer may return an older placement than a received WS update. */
export function mergeAcceptedMessageReceipt(
  live: ChatMessage[], localKey: string, receipt: SendMessageResult, content: string,
): ChatMessage[] {
  return live.map(message => {
    if (message.key !== localKey) return message;
    const prior = record(message.content) && record(message.content.input_delivery) ? message.content.input_delivery : undefined;
    const sameSource = !message.msgId || message.msgId === receipt.msg_id;
    if (sameSource && typeof prior?.event_seq === 'number' && prior.event_seq >= receipt.input_delivery.event_seq) {
      return { ...message, msgId: receipt.msg_id, pending: false };
    }
    const terminalQueued = receipt.input_delivery.placement === 'queued' &&
      (receipt.input_delivery.state === 'cancelled' || receipt.input_delivery.state === 'discarded');
    return { ...message, msgId: receipt.msg_id, pending: false, hidden: terminalQueued,
      content: { content, input_delivery: receipt.input_delivery } };
  });
}

/** Fold repeated accepted-input notifications, including queue removal updates. */
export function reduceUserCreatedFrame(
  live: ChatMessage[], payload: Record<string, unknown>, fallbackKey: string, fallbackCreatedAt: number,
): ChatMessage[] {
  const msgId = typeof payload.msg_id === 'string' ? payload.msg_id : undefined;
  const body = typeof payload.content === 'string' ? payload.content : '';
  let delivery: InputDelivery | undefined;
  if (payload.input_delivery !== undefined && payload.input_delivery !== null) {
    try { delivery = inputDeliveryResponse(payload.input_delivery); }
    catch { return live; } // The canonical queue/history read owns malformed updates.
  }
  const terminal = delivery?.state === 'cancelled' || delivery?.state === 'discarded';
  const hidden = payload.hidden === true || (terminal && delivery?.placement === 'queued');
  const matching = msgId ? live.filter(message => message.msgId === msgId && message.type === 'text') : [];
  const priorSequence = Math.max(0, ...matching.map(message =>
    record(message.content) && record(message.content.input_delivery) && typeof message.content.input_delivery.event_seq === 'number'
      ? message.content.input_delivery.event_seq : 0));
  if (matching.length > 0) {
    if (!delivery || delivery.event_seq <= priorSequence) return live;
    return live.map(message => message.msgId === msgId && message.type === 'text' ? {
      ...message, pending: false, hidden,
      content: { ...(record(message.content) ? message.content : {}),
        ...(body ? { content: body } : {}), input_delivery: delivery },
    } : message);
  }
  if (hidden && !terminal) return live;
  const pendingAt = !hidden ? live.findIndex(message => message.pending && message.position === 'right' &&
    (!body || (record(message.content) && message.content.content === body))) : -1;
  if (pendingAt >= 0) {
    const next = [...live];
    next[pendingAt] = { ...next[pendingAt], msgId, pending: false,
      content: { ...(record(next[pendingAt].content) ? next[pendingAt].content : {}),
        ...(delivery ? { input_delivery: delivery } : {}) } };
    return next;
  }
  // A hidden terminal marker is retained only in the local merge state. It
  // fences older queued notifications and never becomes a transcript bubble.
  return [...live, {
    key: msgId ? dedupeKey(msgId, 'text') : fallbackKey, msgId, type: 'text',
    content: { content: body, ...(delivery ? { input_delivery: delivery } : {}) },
    position: 'right', createdAt: typeof payload.created_at === 'number' ? payload.created_at : fallbackCreatedAt,
    ...(hidden ? { hidden: true } : {}),
  }];
}
