/** Isolated hook harness: module mocks must not leak into other Bun tests. */
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

const listeners = [];
const snapshots = new Map();
const refreshed = new Set();
let serverVersion = 0;
const row = { cs_agent_id: 'cs-a', name: 'CS fixture' };

mock.module('@/hooks/use-ws', () => ({
  useWsTopic(topics, handler) { listeners.push({ topics: Array.isArray(topics) ? topics : [topics], handler }); },
}));
mock.module('@/hooks/use-connection', () => ({ useConnection: () => ({ epoch: 1 }) }));
mock.module('@/api/connection', () => ({ connectionStore: { epoch: () => 1, binding: () => null }, connectionStorageKey: key => key }));
mock.module('@/api/client', () => ({ api: async () => [] }));
mock.module('@/components/ui', () => ({ toast: { success() {}, error() {} } }));
mock.module('react-i18next', () => ({ useTranslation: () => ({ t: key => key }) }));
mock.module('react-native', () => ({ Alert: { alert() {} }, Platform: { OS: 'web' } }));
mock.module('@react-native-async-storage/async-storage', () => ({ default: {
  getItem: async () => null, setItem: async () => {}, removeItem: async () => {},
} }));

function refreshKey(key) {
  if (key === null) return Promise.resolve();
  refreshed.add(key);
  snapshots.set(key, serverVersion);
  return Promise.resolve();
}
mock.module('swr', () => ({
  default(key) {
    if (key !== null && !snapshots.has(key)) snapshots.set(key, 0);
    const data = key === 'cs:agents' ? [row] : undefined;
    return { data, isLoading: false, error: undefined, mutate: () => refreshKey(key) };
  },
  useSWRConfig: () => ({ cache: snapshots, mutate: key => {
    if (typeof key === 'function') return Promise.all([...snapshots.keys()].filter(key).map(refreshKey));
    return refreshKey(key);
  } }),
}));

const models = await import('../src/features/models/hooks.ts');
const companions = await import('../src/features/companions/hooks.ts');
const tasks = await import('../src/features/tasks/hooks.ts');
const requirements = await import('../src/features/requirements/hooks.ts');
const cs = await import('../src/features/customerService/hooks.ts');

function Reader() {
  models.useProviders(); models.useProviderModels('provider-a');
  models.useClientDefaults(); models.useProviderConnections('provider-a');
  companions.useCompanionRoster(); companions.useCompanionDetail('companion-a');
  companions.useCompanionExtras('companion-a');
  companions.useCompanionMemories({ companionId: 'companion-a', status: 'active' });
  tasks.useCronJobs(); tasks.useCronJob('cron-a'); tasks.useCronJobRuns('cron-a');
  tasks.useCronConversationOptions(true);
  requirements.useRequirementList({}); requirements.useRequirementTags();
  requirements.useRequirement('requirement-a'); requirements.useRequirementsLive();
  cs.useCsAgents(); cs.useCsAgent('cs-a'); cs.useCsNotes('cs-a');
  cs.useCsDialogues('cs-a'); cs.useCsDialogueMessages('dialogue-a');
  cs.useKnowledgeBases(); cs.useCsBotPool();
  return null;
}
renderToString(createElement(Reader));
const expectedKeys = [...snapshots.keys()];
assert.ok(expectedKeys.length >= 20, 'The harness must cover all durable business surfaces');

async function emit(topic, payload) {
  for (const listener of listeners) if (listener.topics.includes(topic)) listener.handler(payload);
  // Requirement invalidations intentionally coalesce at 250 ms.
  await new Promise(resolve => setTimeout(resolve, 300));
}

// HTTP snapshots completed before the socket opened. A server change during
// that gap cannot be replayed; ws.ready must reconcile every active reader.
serverVersion = 1;
await emit('ws.ready');
assert.deepEqual(expectedKeys.filter(key => !refreshed.has(key)), [], 'First socket readiness missed durable readers');
assert.ok(expectedKeys.every(key => snapshots.get(key) === 1));

// Reconnect/resync reconciliation must continue to work after this addition.
refreshed.clear(); serverVersion = 2;
await emit('ws.reconnected');
assert.deepEqual(expectedKeys.filter(key => !refreshed.has(key)), [], 'Reconnect reconciliation was removed');
assert.ok(expectedKeys.every(key => snapshots.get(key) === 2));

// Keep ordinary domain events, rather than relying exclusively on readiness.
refreshed.clear(); serverVersion = 3;
await emit('providers.changed');
assert.ok(refreshed.has('/api/providers'));
console.log(`Verified first-ready and reconnect reconciliation for ${expectedKeys.length} durable cache keys`);
