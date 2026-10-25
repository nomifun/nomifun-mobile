type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};

/** A closed Turn is not evidence of a reply: use its canonical public outcome. */
export function turnNotificationOutcome(value: unknown): 'done' | 'error' | undefined {
  const event = record(value);
  const kind = record(event.turn_outcome).kind;
  if (event.state === 'error' || kind === 'failed' || kind === 'unavailable') return 'error';
  if (kind === 'answered') return 'done';
  // Silent, cancelled, paused and input handoffs have no completed reply.
  return undefined;
}

/** Desktop emits ok/error/skipped; skipped never proves that a job ran. */
export function cronNotificationOutcome(value: unknown): 'done' | 'error' | undefined {
  const status = record(value).status;
  if (status === 'ok') return 'done';
  if (status === 'error') return 'error';
  return undefined;
}
