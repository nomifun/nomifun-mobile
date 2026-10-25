import { expect, test } from 'bun:test';
import { ApiError } from '@/api/types';
import type { RequestOptions } from '@/api/transport-client';
import { createCompanionMemoryApi } from './memory-api';

test('memory edits, archive and restore compare the exact displayed revision', async () => {
  const calls: Array<{ path: string; options?: RequestOptions }> = [];
  const api = createCompanionMemoryApi(async <T>(path: string, options?: RequestOptions) => {
    calls.push({ path, options });
    return { memory_id: 'memory-a', revision: 8 } as T;
  });
  const saved = await api.updateMemory('memory-a', 'companion-a', 7, { content: 'new', pinned: true });
  expect(saved.revision).toBe(8);
  await api.updateMemory('memory-a', 'companion-a', 8, { status: 'archived' });
  await api.updateMemory('memory-a', 'companion-a', 9, { status: 'active' });
  expect(calls.map(call => call.options?.body)).toEqual([
    { companion_id: 'companion-a', expected_revision: 7, content: 'new', pinned: true },
    { companion_id: 'companion-a', expected_revision: 8, status: 'archived' },
    { companion_id: 'companion-a', expected_revision: 9, status: 'active' },
  ]);
  expect(calls.every(call => call.options?.method === 'PUT')).toBe(true);
});

test('memory deletion includes both actor and revision in the DELETE query', async () => {
  let target = '';
  let method = '';
  const api = createCompanionMemoryApi(async <T>(path: string, options?: RequestOptions) => {
    target = path; method = options?.method ?? ''; return undefined as T;
  });
  await api.deleteMemory('memory-a', 'companion-a', 12);
  const url = new URL(target, 'https://desktop.test');
  expect(url.pathname).toBe('/api/companion/memories/memory-a');
  expect(url.searchParams.get('companion_id')).toBe('companion-a');
  expect(url.searchParams.get('expected_revision')).toBe('12');
  expect(method).toBe('DELETE');
});

test('a concurrent Desktop change propagates the conflict without retrying or replacing the revision', async () => {
  let calls = 0;
  const conflict = new ApiError('memory revision changed', 409);
  const api = createCompanionMemoryApi(async () => { calls += 1; throw conflict; });
  expect(await api.updateMemory('memory-a', 'companion-a', 7, { content: 'draft' }).catch(error => error)).toBe(conflict);
  expect(calls).toBe(1);
});
