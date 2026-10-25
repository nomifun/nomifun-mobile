import { describe, expect, it } from 'bun:test';
import { projectInputQueue, inputDeliveryNotice, type InputQueueSnapshot } from '../input-queue';
import { mergeAcceptedMessageReceipt, reduceUserCreatedFrame } from '../user-created';
import type { SendMessageResult } from '../message-command';
import type { ChatMessage } from '../stream';

const delivery = (state: string, event_seq: number, placement = 'queued') => ({
  state, event_seq, placement, kind: 'root', order_seq: 10,
});
const liveSource = (): ChatMessage => ({ key: 'local-accepted', msgId: 'source-a', type: 'text', position: 'right',
  createdAt: 1000, content: { content: 'Pending input', input_delivery: delivery('pending', 12) } });
const frame = (state: string, seq: number, placement = 'queued') => ({ msg_id: 'source-a', content: 'Pending input',
  input_delivery: delivery(state, seq, placement) });
const emptyQueue: InputQueueSnapshot = { version: 20, items: [] };

describe('repeated accepted-input wire notifications', () => {
  it('removes an ACK-only live queued input after desktop cancel or discard with no history row', () => {
    for (const state of ['cancelled', 'discarded']) {
      const live = reduceUserCreatedFrame([liveSource()], { ...frame(state, 20), hidden: true }, 'unused', 2000);
      expect(projectInputQueue(live, emptyQueue)).toEqual([]);
      expect(live[0].content).toHaveProperty('input_delivery', delivery(state, 20));
    }
  });

  it('a queued terminal is hidden even if an old publisher omits the hidden flag', () => {
    const live = reduceUserCreatedFrame([liveSource()], frame('cancelled', 20), 'unused', 2000);
    expect(projectInputQueue(live, emptyQueue)).toEqual([]);
  });

  it('preserves a visible transcript source and updates its exact delivery state', () => {
    const live = reduceUserCreatedFrame([liveSource()], frame('cancelled', 20, 'transcript'), 'unused', 2000);
    const visible = projectInputQueue(live, emptyQueue);
    expect(visible).toHaveLength(1);
    expect(visible[0].key).toBe('local-accepted');
    expect(inputDeliveryNotice(visible[0].content)).toEqual({ state: 'cancelled' });
  });

  it('rejects late older pending notifications and stale queue snapshots after removal', () => {
    const removed = reduceUserCreatedFrame([liveSource()], frame('cancelled', 20), 'unused', 2000);
    const late = reduceUserCreatedFrame(removed, frame('pending', 12), 'unused', 2000);
    expect(late).toBe(removed);
    const oldQueue = { version: 12, items: [{ message_id: 'source-a', input: { content: 'Pending input' }, held: false,
      input_delivery: { state: 'pending', placement: 'queued', kind: 'root', event_seq: 12, order_seq: 10 } }] } as InputQueueSnapshot;
    expect(projectInputQueue(late, oldQueue)).toEqual([]);
    expect(projectInputQueue(late, emptyQueue)).toEqual([]);
  });

  it('does not create a visible bubble from a hidden terminal without a prior live source', () => {
    const removed = reduceUserCreatedFrame([], { ...frame('discarded', 20), hidden: true }, 'unused', 2000);
    expect(projectInputQueue(removed, emptyQueue)).toEqual([]);
    const late = reduceUserCreatedFrame(removed, frame('pending', 12), 'unused', 2000);
    expect(projectInputQueue(late, emptyQueue)).toEqual([]);
  });

  it('a late ACK bubble with the same source cannot bypass the hidden terminal marker', () => {
    const removed = reduceUserCreatedFrame([], frame('discarded', 20), 'unused', 2000);
    expect(projectInputQueue([liveSource(), ...removed], emptyQueue)).toEqual([]);
  });

  it('the production ACK merge preserves the same local bubble terminal fence before a late pending update', () => {
    const removed = reduceUserCreatedFrame([liveSource()], frame('cancelled', 20), 'unused', 2000);
    const receipt: SendMessageResult = { msg_id: 'source-a', replayed: false,
      input_delivery: { state: 'pending', placement: 'queued', kind: 'root', event_seq: 12, order_seq: 10 } };
    const acknowledged = mergeAcceptedMessageReceipt(removed, 'local-accepted', receipt, 'Pending input');
    expect(acknowledged).toHaveLength(1);
    expect(acknowledged[0].key).toBe('local-accepted');
    expect(acknowledged[0].hidden).toBe(true);
    expect(acknowledged[0].content).toHaveProperty('input_delivery', delivery('cancelled', 20));
    const late = reduceUserCreatedFrame(acknowledged, frame('pending', 15), 'unused', 2000);
    expect(late).toBe(acknowledged);
    expect(projectInputQueue(late, emptyQueue)).toEqual([]);
  });

  it('a terminal queued replay ACK never turns its local bubble into visible history', () => {
    const receipt: SendMessageResult = { msg_id: 'source-a', replayed: true,
      input_delivery: { state: 'discarded', placement: 'queued', kind: 'root', event_seq: 20, order_seq: 10 } };
    const acknowledged = mergeAcceptedMessageReceipt([liveSource()], 'local-accepted', receipt, 'Pending input');
    expect(projectInputQueue(acknowledged, emptyQueue)).toEqual([]);
    expect(inputDeliveryNotice(acknowledged[0].content)).toEqual({ state: 'discarded' });
  });
});
