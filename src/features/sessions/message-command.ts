import { ApiError, StaleConnectionError } from '@/api/types';
import type { SessionRequest } from './commands';

export interface InputDelivery {
  state: 'pending' | 'blocked' | 'claimed' | 'discarded' | 'cancelled';
  placement: 'queued' | 'steering' | 'transcript';
  kind: 'root' | 'steering';
  event_seq: number;
  order_seq: number;
  reason?: string;
  turn_id?: string;
}

export interface SendMessageResult {
  msg_id: string;
  replayed: boolean;
  input_delivery: InputDelivery;
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function inputDeliveryResponse(value: unknown): InputDelivery {
  if (!record(value) || !['pending', 'blocked', 'claimed', 'discarded', 'cancelled'].includes(String(value.state)) ||
      !['queued', 'steering', 'transcript'].includes(String(value.placement)) ||
      !['root', 'steering'].includes(String(value.kind)) ||
      !Number.isSafeInteger(value.event_seq) || Number(value.event_seq) < 1 ||
      !Number.isSafeInteger(value.order_seq) || Number(value.order_seq) < 1 ||
      (value.reason !== undefined && typeof value.reason !== 'string') ||
      (value.turn_id !== undefined && typeof value.turn_id !== 'string')) {
    throw new ApiError('Invalid Session input delivery projection', 200, 'INVALID_API_RESPONSE');
  }
  return value as unknown as InputDelivery;
}

/** An accepted input is durable; it does not prove a Turn started or completed. */
export function acceptedMessageResponse(value: unknown, sessionId: string): SendMessageResult {
  const delivery = record(value) && record(value.input_delivery) ? value.input_delivery : undefined;
  if (!record(value) || value.agent_session_id !== sessionId || value.status !== 'accepted' ||
      typeof value.message_id !== 'string' || !value.message_id.trim() || typeof value.replayed !== 'boolean' ||
      !delivery) {
    throw new ApiError('Invalid accepted Session input receipt', 200, 'INVALID_API_RESPONSE');
  }
  return { msg_id: value.message_id, replayed: value.replayed, input_delivery: inputDeliveryResponse(delivery) };
}

export function sendMessageCommand(request: SessionRequest, currentEpoch: () => number) {
  return async (sessionId: string, content: string, files: readonly string[], idempotencyKey: string, expectedEpoch: number): Promise<SendMessageResult> => {
    if (currentEpoch() !== expectedEpoch) throw new StaleConnectionError();
    const input = { content, ...(files.length ? { files: [...files] } : {}) };
    const result = await request<unknown>(`/api/agent-sessions/${encodeURIComponent(sessionId)}/messages`, {
      body: { input, idempotency_key: idempotencyKey }, expectedEpoch,
    });
    if (currentEpoch() !== expectedEpoch) throw new StaleConnectionError();
    return acceptedMessageResponse(result, sessionId);
  };
}
