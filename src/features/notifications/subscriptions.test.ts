import { expect, test } from 'bun:test';
import { createNotificationSubscriptions } from './subscriptions';

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
};

test('logout during notification preparation cannot leave listeners behind', async () => {
  const preparation = deferred(); let registrations = 0;
  const lifecycle = createNotificationSubscriptions(() => preparation.promise, () => { registrations++; return []; });
  const starting = lifecycle.start(); lifecycle.stop(); preparation.resolve(); await starting;
  expect(registrations).toBe(0);
});

test('a stopped start cannot duplicate subscriptions after the next connection starts', async () => {
  const first = deferred(), second = deferred(); let preparations = 0, registrations = 0, cleanups = 0;
  const lifecycle = createNotificationSubscriptions(() => (++preparations === 1 ? first : second).promise,
    () => { registrations++; return [() => { cleanups++; }]; });
  const old = lifecycle.start(); lifecycle.stop(); const current = lifecycle.start();
  second.resolve(); await current; first.resolve(); await old; await lifecycle.start();
  expect(registrations).toBe(1); lifecycle.stop(); lifecycle.stop(); expect(cleanups).toBe(1);
});

test('failed preparation allows a later explicit start to retry', async () => {
  let attempts = 0, registrations = 0;
  const lifecycle = createNotificationSubscriptions(async () => { if (++attempts === 1) throw new Error('unavailable'); },
    () => { registrations++; return []; });
  expect(await lifecycle.start().catch(error => error.message)).toBe('unavailable');
  await lifecycle.start(); expect(registrations).toBe(1); lifecycle.stop();
});
