import { describe, expect, it } from 'bun:test';
import { ApiError } from '@/api/types';
import { inputQueueResponse, projectInputQueue, inputDeliveryNotice } from '../input-queue';
import type { ChatMessage } from '../stream';

const queued = (id = 'source-a') => ({ message_id: id, input: { content: 'Original accepted input' }, held: false,
  input_delivery: { state: 'pending', placement: 'queued', kind: 'root', event_seq: 12, order_seq: 10 } });

describe('canonical input queue presentation', () => {
  it('restores pending/blocked input after reconnect even when history has no visible row', () => {
    const item = queued();
    item.input_delivery.state = 'blocked';
    const queue = inputQueueResponse({ version: 12, items: [item] });
    const messages = projectInputQueue([], queue);
    expect(messages).toHaveLength(1);
    expect(messages[0].msgId).toBe('source-a');
    expect(messages[0].timestampKnown).toBe(false);
    expect(messages[0].content).toEqual({ content: 'Original accepted input', input_delivery: item.input_delivery, input_held: false });
  });

  it('updates the same historical source once and preserves its durable render identity', () => {
    const history: ChatMessage = { key: 'durable-projection', messageId: 'durable-projection', msgId: 'source-a',
      type: 'text', content: { content: 'Original accepted input' }, position: 'right', createdAt: 1010 };
    const messages = projectInputQueue([history], inputQueueResponse({ version: 12, items: [queued()] }));
    expect(messages).toHaveLength(1);
    expect(messages[0].messageId).toBe('durable-projection');
    expect(messages[0].key).toBe('durable-projection');
    expect(inputDeliveryNotice(messages[0].content)).toEqual({ state: 'queued' });
    expect(history.content).toEqual({ content: 'Original accepted input' });
  });

  it('keeps queue-only sources after existing history in the host queue order', () => {
    const history: ChatMessage = { key: 'history', type: 'text', content: 'Answer', position: 'left', createdAt: 2000 };
    const queue = inputQueueResponse({ version: 12, items: [queued('source-b'), queued('source-a')] });
    const messages = projectInputQueue([history], queue);
    expect(messages.map(message => message.key)).toEqual(['history', 'input:source-b', 'input:source-a']);
    expect(messages.slice(1).every(message => message.timestampKnown === false)).toBe(true);
  });

  it('an older in-flight queue snapshot cannot resurrect a later cancelled source', () => {
    const history: ChatMessage = { key: 'durable', msgId: 'source-a', type: 'text', position: 'right', createdAt: 1000,
      content: { content: 'Original accepted input', input_delivery: { ...queued().input_delivery, state: 'cancelled', event_seq: 20 } } };
    const messages = projectInputQueue([history], inputQueueResponse({ version: 12, items: [queued()] }));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toBe(history);
    expect(inputDeliveryNotice(messages[0].content)).toEqual({ state: 'cancelled' });
  });

  it('shows host pending placement and holds without claiming that execution completed', () => {
    expect(inputDeliveryNotice({ input_delivery: { state: 'pending', placement: 'transcript' } })).toEqual({ state: 'preparing' });
    expect(inputDeliveryNotice({ input_delivery: { state: 'pending', placement: 'queued' }, input_held: true })).toEqual({ state: 'held' });
    expect(inputDeliveryNotice({ input_delivery: { state: 'blocked', reason: 'CHAT_MODEL_UNASSIGNED' } })).toEqual({ state: 'blocked', reason: 'CHAT_MODEL_UNASSIGNED' });
    expect(inputDeliveryNotice({ input_delivery: { state: 'claimed' } })).toBeUndefined();
    expect(inputDeliveryNotice({ input_delivery: { state: 'cancelled' } })).toEqual({ state: 'cancelled' });
  });

  it('rejects duplicate source identities or malformed queue data', () => {
    for (const value of [{ version: 1, items: [queued(), queued()] }, { version: '1', items: [] },
      { version: 1, items: [{ ...queued(), input: {} }] }, { version: 1, items: [{ ...queued(), input_delivery: {} }] }]) {
      expect(() => inputQueueResponse(value)).toThrow(ApiError);
    }
  });
});
