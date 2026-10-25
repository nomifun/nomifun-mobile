import { describe, expect, it } from 'bun:test';
import { ApiError, StaleConnectionError } from '@/api/types';
import type { SessionRequest } from '../commands';
import { acceptedMessageResponse, sendMessageCommand } from '../message-command';

const receipt = () => ({ agent_session_id: 'session', message_id: 'accepted-input', status: 'accepted', replayed: false,
  input_delivery: { state: 'pending', placement: 'queued', kind: 'root', event_seq: 3, order_seq: 3 } });

describe('ordinary Session input', () => {
  it('uses the composer intake route with the same key, files and originating connection', async () => {
    const calls: unknown[] = [];
    const request: SessionRequest = async <T>(path: string, options?: Parameters<SessionRequest>[1]) => {
      calls.push({ path, options });
      return receipt() as T;
    };
    const send = sendMessageCommand(request, () => 7);
    const accepted = await send('session', 'Hello', ['/desktop/image.png'], 'original-intent', 7);
    expect(calls).toEqual([{ path: '/api/agent-sessions/session/messages', options: {
      body: { input: { content: 'Hello', files: ['/desktop/image.png'] }, idempotency_key: 'original-intent' }, expectedEpoch: 7,
    } }]);
    expect(accepted).toEqual({ msg_id: 'accepted-input', replayed: false, input_delivery: receipt().input_delivery });
    expect('completed' in accepted).toBe(false);
  });

  it('retains replayed blocked/discarded input as acceptance without fabricating a new Turn', () => {
    for (const state of ['blocked', 'discarded', 'cancelled']) {
      const value = receipt();
      value.replayed = true;
      value.input_delivery.state = state;
      const result = acceptedMessageResponse(value, 'session');
      expect(result.replayed).toBe(true);
      expect(result.input_delivery.state).toBe(state);
      expect('completed' in result).toBe(false);
    }
  });

  it('rejects a different Session, old domain Turn receipt or malformed placement', () => {
    for (const value of [{ ...receipt(), agent_session_id: 'other' }, { ...receipt(), status: 'running' },
      { ...receipt(), input_delivery: undefined }, { ...receipt(), replayed: undefined },
      { ...receipt(), input_delivery: { ...receipt().input_delivery, event_seq: 0 } }]) {
      expect(() => acceptedMessageResponse(value, 'session')).toThrow(ApiError);
    }
  });

  it('a stale submit cannot issue input to a newly selected desktop', async () => {
    let calls = 0;
    const request: SessionRequest = async <T>() => { calls += 1; return receipt() as T; };
    let failure: unknown;
    try { await sendMessageCommand(request, () => 8)('session', 'Hello', [], 'intent', 7); }
    catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(StaleConnectionError);
    expect(calls).toBe(0);
  });
});
