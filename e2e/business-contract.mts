/**
 * Current Mobile task serializers and memory CAS writes against an isolated
 * Desktop HTTP host. Creates test-owned records only; never executes a model.
 * bun e2e/business-contract.mts --backend-url http://127.0.0.1:<port> --data-dir <isolated-directory>
 */
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createTransportClient } from '../src/api/transport-client';
import { ApiError, type AuthLoginResponse, type AuthStatusResponse, type ServerBinding } from '../src/api/types';
import { createConversationCommand } from '../src/features/sessions/commands';
import { createCompanionMemoryApi } from '../src/features/companions/memory-api';
import type { CompanionMemory, CompanionMemoryPage, CompanionProfile } from '../src/features/companions/types';
import type { CronJob } from '../src/features/tasks/types';
import { cronJobCreateBody } from '../src/features/tasks/wire';
import { filterCronJobs } from '../src/features/tasks/search';
import type { Requirement } from '../src/features/requirements/types';
import { buildAgentPatchBody, normalizeCsAgent, normalizeCsNote } from '../src/features/customerService/normalize';

const { values } = parseArgs({ options: {
  'backend-url': { type: 'string' }, 'data-dir': { type: 'string' },
  report: { type: 'string' }, help: { type: 'boolean' },
} });
if (values.help) {
  console.log('bun e2e/business-contract.mts --backend-url http://127.0.0.1:<port> --data-dir <isolated-directory> [--report <path>]');
  process.exit(0);
}
assert.ok(values['backend-url'] && values['data-dir']);
const baseUrl = new URL(values['backend-url']);
assert.equal(baseUrl.protocol, 'http:');
assert.equal(baseUrl.hostname, '127.0.0.1');
assert.equal(baseUrl.pathname, '/');
assert.equal(baseUrl.username + baseUrl.password + baseUrl.search + baseUrl.hash, '');
const dataDir = await realpath(resolve(values['data-dir']));
const repoRoot = resolve(import.meta.dirname, '..');
const tempRoots = process.platform === 'win32' ? [tmpdir()] : [tmpdir(), '/tmp'];
const isolatedRoots = [...await Promise.all(tempRoots.map(path => realpath(path))), resolve(repoRoot, '.tmp-e2e')];
assert.ok(isolatedRoots.some(root => {
  const path = relative(root, dataDir);
  return path !== '' && !path.startsWith('..') && !isAbsolute(path);
}), 'Only isolated data directories under the system temporary directory or .tmp-e2e/ are allowed.');
const announced = JSON.parse((await readFile(join(dataDir, 'port.json'), 'utf8')).replace(/^\uFEFF/, '')) as { host: string; port: number; pid: number };
assert.equal(announced.host, '127.0.0.1');
assert.equal(Number(baseUrl.port), announced.port);
assert.ok(Number.isInteger(announced.pid) && announced.pid > 0);
const reportPath = resolve(values.report ?? join(repoRoot, '.tmp-e2e/business-contract/report.json'));
const requests: Array<{ method: string; path: string; status?: number }> = [];
const report = {
  schema: 'nomifun.mobile-business-contract.v1', generated_at: new Date().toISOString(),
  backend_url: baseUrl.origin, backend_pid: announced.pid, data_dir: dataDir,
  scope: 'Production Mobile transport and task/memory serializers; isolated Cron, Companion memory CAS, Requirement and Customer Service CRUD; no model or Turn execution.',
  checks: [] as string[], requests, passed: false, cleanup_passed: true,
  failure: undefined as string | undefined, failed_check: undefined as string | undefined,
  failure_status: undefined as number | undefined, failure_code: undefined as string | undefined,
  cleanup_failures: [] as string[],
};
const epoch = 1;
let binding: ServerBinding = { baseUrl: baseUrl.origin, token: '', user: null };
const transport = createTransportClient({
  binding: () => binding, epoch: () => epoch, verified: () => true,
  markAuthExpired: () => { throw new Error('Isolated fixture credential expired'); },
  fetch: (async (url, options) => {
    const target = new URL(String(url));
    assert.equal(target.origin, baseUrl.origin);
    const entry = { method: options?.method ?? 'GET', path: target.pathname, status: undefined as number | undefined };
    requests.push(entry);
    const response = await fetch(url, options); entry.status = response.status; return response;
  }) as typeof fetch,
});
const api = transport.api;
const memoryApi = createCompanionMemoryApi(api);
const cleanup: Array<{ label: string; run: () => Promise<unknown> }> = [];
async function check(name: string, run: () => Promise<void>) {
  try { await run(); } catch (error) { report.failed_check = name; throw error; }
  report.checks.push(name); console.log(`PASS ${name}`);
}
const conflict = (error: unknown) => error instanceof ApiError && error.status === 409;
let companion: CompanionProfile;
let memory: CompanionMemory;
let memoryDeleted = false;

try {
  await check('isolated loopback identity and provider-free installation verified before data writes', async () => {
    const status = await transport.rawRequest<AuthStatusResponse>('/api/auth/status');
    if (!status.is_authenticated || status.needs_setup) {
      const login = await transport.rawRequest<AuthLoginResponse>(status.needs_setup ? '/api/auth/device-setup' : '/api/auth/device-login', {
        token: '', body: { username: 'mobile-business-contract', password: 'MobileBusiness-2026-fixture!',
          device_name: 'Mobile business contract', protocol_version: 2, installation_key: '3'.repeat(64) },
      });
      assert.equal(login.success, true); assert.ok(login.token && login.device?.device_id);
      binding = { ...binding, token: login.token, user: login.user ?? null };
    }
    const identity = await api<{ data_dir: string; storage_generation: string }>('/api/system/info');
    assert.equal(await realpath(identity.data_dir), dataDir);
    assert.ok(identity.storage_generation);
    assert.deepEqual(await api<unknown[]>('/api/providers'), []);
  });

  await check('current task create DTO binds an existing Session and preserves message, Agent and model metadata', async () => {
    const session = await createConversationCommand(api, () => epoch)('Mobile business task fixture', {
      expectedEpoch: epoch, idempotencyKey: `mobile-business-contract-${crypto.randomUUID()}`,
    });
    cleanup.push({ label: 'Session', run: () => api(`/api/agent-sessions/${session.conversation_id}`, { method: 'DELETE' }) });
    const body = cronJobCreateBody({
      name: 'Mobile compatibility task', schedule: { kind: 'cron', expr: '' },
      message: 'Test-only instructions; never execute', conversation_id: session.conversation_id,
      created_by: 'user', execution_mode: 'existing',
    });
    const task = await api<CronJob>('/api/cron/jobs', { body });
    cleanup.push({ label: 'Cron task', run: () => api(`/api/cron/jobs/${task.cron_job_id}`, { method: 'DELETE' }) });
    assert.equal(task.message, body.message); assert.equal(task.execution_mode, 'existing');
    assert.equal(task.metadata.conversation_id, session.conversation_id);
    assert.equal(typeof task.metadata.clear_context_each_run, 'boolean');
    assert.ok(!('agent_type' in task.metadata)); assert.ok(!('agent_config' in task.metadata));
    const updated = await api<CronJob>(`/api/cron/jobs/${task.cron_job_id}`, { method: 'PUT', body: { name: 'Renamed task fixture', message: 'Updated fixture prompt' } });
    assert.equal(updated.message, 'Updated fixture prompt');
    assert.equal(filterCronJobs([updated], 'updated fixture', 'all').length, 1);
    assert.deepEqual(await api(`/api/cron/jobs/${task.cron_job_id}/runs`), []);
  });

  await check('companion memory creation exposes its positive concurrency revision', async () => {
    companion = await api<CompanionProfile>('/api/companion/companions', { body: { name: 'Mobile CAS fixture', character: 'mochi' } });
    cleanup.push({ label: 'Companion', run: () => api(`/api/companion/companions/${companion.companion_id}`, { method: 'DELETE' }) });
    memory = await api<CompanionMemory>('/api/companion/memories', { body: {
      companion_id: companion.companion_id, kind: 'preference', content: 'Original fixture memory',
    } });
    cleanup.push({ label: 'Memory', run: () => memoryDeleted ? Promise.resolve() : memoryApi.deleteMemory(memory.memory_id, companion.companion_id, memory.revision) });
    assert.ok(Number.isInteger(memory.revision) && memory.revision > 0);
  });

  await check('editing and pinning use the inspected revision and return the committed next revision', async () => {
    const before = memory.revision;
    memory = await memoryApi.updateMemory(memory.memory_id, companion.companion_id, before, { content: 'Updated fixture memory', pinned: true });
    assert.equal(memory.content, 'Updated fixture memory'); assert.equal(memory.pinned, true);
    assert.ok(memory.revision > before);
  });

  await check('a stale edit is rejected with 409 and cannot overwrite the committed content', async () => {
    await assert.rejects(() => memoryApi.updateMemory(memory.memory_id, companion.companion_id, memory.revision - 1, { content: 'Stale overwrite' }), conflict);
    const page = await api<CompanionMemoryPage>(`/api/companion/memories?companion_id=${companion.companion_id}&status=active`);
    assert.equal(page.items.find(row => row.memory_id === memory.memory_id)?.content, 'Updated fixture memory');
  });

  await check('archive and restore compare the current revision and refresh status counters', async () => {
    memory = await memoryApi.updateMemory(memory.memory_id, companion.companion_id, memory.revision, { status: 'archived' });
    assert.equal(memory.status, 'archived');
    const status = await api<{ memories_active: number; memories_archived: number }>(`/api/companion/companions/${companion.companion_id}/status`);
    assert.equal(status.memories_active, 0); assert.equal(status.memories_archived, 1);
    memory = await memoryApi.updateMemory(memory.memory_id, companion.companion_id, memory.revision, { status: 'active' });
    assert.equal(memory.status, 'active');
  });

  await check('stale deletion is rejected and the current revision safely deletes the memory', async () => {
    await assert.rejects(() => memoryApi.deleteMemory(memory.memory_id, companion.companion_id, memory.revision - 1), conflict);
    await memoryApi.deleteMemory(memory.memory_id, companion.companion_id, memory.revision); memoryDeleted = true;
    const page = await api<CompanionMemoryPage>(`/api/companion/memories?companion_id=${companion.companion_id}&status=all`);
    assert.ok(!page.items.some(row => row.memory_id === memory.memory_id));
  });

  await check('Requirement creation, editing and explicit human status transitions remain compatible', async () => {
    const row = await api<Requirement>('/api/requirements', { body: { title: 'Mobile requirement fixture', content: 'Test only', tag: 'mobile-business-contract' } });
    cleanup.push({ label: 'Requirement', run: () => api(`/api/requirements/${row.requirement_id}`, { method: 'DELETE' }) });
    const edited = await api<Requirement>(`/api/requirements/${row.requirement_id}`, { method: 'PUT', body: { title: 'Edited fixture requirement' } });
    assert.equal(edited.title, 'Edited fixture requirement');
    const failed = await api<Requirement>(`/api/requirements/${row.requirement_id}/status`, { body: { status: 'failed', note: 'Fixture human verdict' } });
    assert.equal(failed.status, 'failed');
    const requeued = await api<Requirement>(`/api/requirements/${row.requirement_id}/status`, { body: { status: 'pending' } });
    assert.equal(requeued.status, 'pending');
    const done = await api<Requirement>(`/api/requirements/${row.requirement_id}/complete`, { body: { completion_note: 'Fixture completed without execution' } });
    assert.equal(done.status, 'done');
  });

  await check('Customer Service roster, double-option patch and scoped notes remain compatible', async () => {
    const agent = normalizeCsAgent(await api('/api/customer-service/agents', { body: { name: 'Mobile CS fixture' } }));
    cleanup.push({ label: 'CS agent', run: () => api(`/api/customer-service/agents/${agent.cs_agent_id}`, { method: 'DELETE' }) });
    const changed = normalizeCsAgent(await api(`/api/customer-service/agents/${agent.cs_agent_id}`, { method: 'PATCH', body: buildAgentPatchBody({ provider_id: null, model: null, enabled: false }) }));
    assert.equal(changed.provider_id, null); assert.equal(changed.model, null); assert.equal(changed.enabled, false);
    const note = normalizeCsNote(await api('/api/customer-service/notes', { body: { cs_agent_id: agent.cs_agent_id, kind: 'faq', content: 'Fixture question', enabled: true } }));
    cleanup.push({ label: 'CS note', run: () => api(`/api/customer-service/notes/${note.cs_note_id}`, { method: 'DELETE' }) });
    const notes = await api<unknown[]>(`/api/customer-service/notes?cs_agent_id=${agent.cs_agent_id}`);
    assert.ok(notes.map(normalizeCsNote).some(row => row.cs_note_id === note.cs_note_id));
  });

  await check('acceptance created no model providers or execution requests', async () => {
    assert.deepEqual(await api('/api/providers'), []);
    assert.ok(!requests.some(row => /\/(turns|warmup|execution|run)(\/|$)/.test(row.path)));
  });
  report.passed = true;
} catch (error) {
  report.failure = error instanceof Error ? error.message : String(error);
  if (error instanceof ApiError) { report.failure_code = error.code; report.failure_status = error.status; }
  process.exitCode = 1; console.error(report.failure);
} finally {
  for (const entry of cleanup.reverse()) {
    try { await entry.run(); }
    catch (error) {
      report.cleanup_passed = false; report.passed = false; process.exitCode = 1;
      report.cleanup_failures.push(`${entry.label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`Report: ${reportPath}`);
}
