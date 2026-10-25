import { ApiError } from '@/api/types';
import { inputDeliveryResponse, type InputDelivery } from './message-command';
import type { ChatMessage } from './stream';

export interface InputQueueItem {
  message_id: string;
  input: { content: string; [key: string]: unknown };
  held: boolean;
  input_delivery: InputDelivery;
}
export interface InputQueueSnapshot { version: number; items: InputQueueItem[] }

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function inputQueueResponse(value: unknown): InputQueueSnapshot {
  if (!record(value) || !Number.isSafeInteger(value.version) || Number(value.version) < 0 || !Array.isArray(value.items)) {
    throw new ApiError('Invalid Session input queue', 200, 'INVALID_API_RESPONSE');
  }
  const seen = new Set<string>();
  for (const item of value.items) {
    if (!record(item) || typeof item.message_id !== 'string' || !item.message_id.trim() || seen.has(item.message_id) ||
        !record(item.input) || typeof item.input.content !== 'string' || typeof item.held !== 'boolean') {
      throw new ApiError('Invalid Session input queue item', 200, 'INVALID_API_RESPONSE');
    }
    inputDeliveryResponse(item.input_delivery);
    seen.add(item.message_id);
  }
  return value as unknown as InputQueueSnapshot;
}

/** Queued inputs are not necessarily in history. Render the host's exact source once. */
export function projectInputQueue(messages: readonly ChatMessage[], queue: InputQueueSnapshot | undefined): ChatMessage[] {
  const hiddenSources = new Set(messages.filter(message => message.hidden === true && message.msgId).map(message => message.msgId));
  const visible = (message: ChatMessage) => message.hidden !== true && (!message.msgId || !hiddenSources.has(message.msgId));
  if (!queue) return messages.filter(visible);
  const items = new Map(queue.items.map(item => [item.message_id, item]));
  const out = messages.map(message => {
    if (message.position !== 'right' || !message.msgId) return message;
    const item = items.get(message.msgId);
    if (!item) return message;
    items.delete(message.msgId);
    const priorDelivery = record(message.content) && record(message.content.input_delivery) ? message.content.input_delivery : undefined;
    if (typeof priorDelivery?.event_seq === 'number' && priorDelivery.event_seq > item.input_delivery.event_seq) return message;
    return { ...message, content: { ...item.input, input_delivery: item.input_delivery, input_held: item.held } };
  });
  for (const item of items.values()) {
    out.push({ key: `input:${item.message_id}`, msgId: item.message_id, type: 'text', position: 'right',
      content: { ...item.input, input_delivery: item.input_delivery, input_held: item.held },
      createdAt: 0, timestampKnown: false });
  }
  return out.filter(visible);
}

export function inputDeliveryNotice(content: unknown): { state: 'blocked' | 'queued' | 'preparing' | 'held' | 'cancelled' | 'discarded'; reason?: string } | undefined {
  if (!record(content) || !record(content.input_delivery)) return undefined;
  const delivery = content.input_delivery;
  if (delivery.state === 'blocked') return { state: 'blocked', ...(typeof delivery.reason === 'string' ? { reason: delivery.reason } : {}) };
  if (delivery.state === 'cancelled' || delivery.state === 'discarded') return { state: delivery.state };
  if (delivery.state !== 'pending') return undefined;
  return { state: content.input_held === true ? 'held' : delivery.placement === 'transcript' ? 'preparing' : 'queued' };
}
