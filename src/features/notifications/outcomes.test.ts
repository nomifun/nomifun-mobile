import { expect, test } from 'bun:test';
import { cronNotificationOutcome, turnNotificationOutcome } from './outcomes';

test('only a canonical answer produces a finished-reply notification', () => {
  expect(turnNotificationOutcome({ conversation_id: 's', status: 'finished', state: 'ai_waiting_input',
    turn_outcome: { kind: 'answered', message_ids: ['reply'] } })).toBe('done');
  for (const kind of ['silent', 'input_required', 'waiting', 'cancelled', 'paused', 'future_outcome']) {
    expect(turnNotificationOutcome({ status: 'finished', state: 'ai_waiting_input', turn_outcome: { kind } })).toBeUndefined();
  }
  expect(turnNotificationOutcome({ status: 'finished', runtime: { state: 'idle' } })).toBeUndefined();
});

test('canonical failed/unavailable outcomes and dispatch failures remain errors', () => {
  for (const kind of ['failed', 'unavailable']) {
    expect(turnNotificationOutcome({ state: 'ai_waiting_input', turn_outcome: { kind } })).toBe('error');
  }
  expect(turnNotificationOutcome({ state: 'error', detail: 'dispatch failed' })).toBe('error');
});

test('cron skipped events cannot be shown as successful executions', () => {
  expect(cronNotificationOutcome({ cron_job_id: 'job', status: 'ok' })).toBe('done');
  expect(cronNotificationOutcome({ cron_job_id: 'job', status: 'error', error: 'failed' })).toBe('error');
  for (const status of ['skipped', 'running', '', undefined]) {
    expect(cronNotificationOutcome({ status })).toBeUndefined();
  }
  for (const value of [null, [], 'ok']) expect(cronNotificationOutcome(value)).toBeUndefined();
});
