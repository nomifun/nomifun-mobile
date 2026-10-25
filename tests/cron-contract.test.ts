import { expect, test } from 'bun:test';
import { cronJobCreateBody } from '@/features/tasks/wire';
import { filterCronJobs } from '@/features/tasks/search';
import type { CronJob, CronJobCreate } from '@/features/tasks/types';

test('a continuing task sends the current message DTO without retired execution selectors', () => {
  const input = {
    name: '日报', description: '工作日上午', schedule: { kind: 'cron', expr: '0 0 9 * * MON-FRI' },
    message: '总结进度', conversation_id: 'session-a', conversation_title: '项目 A',
    created_by: 'user', execution_mode: 'existing',
    prompt: 'obsolete', agent_type: 'nomi', agent_config: { workspace: 'obsolete' },
  } satisfies CronJobCreate & Record<string, unknown>;
  expect(cronJobCreateBody(input)).toEqual({
    name: '日报', description: '工作日上午', schedule: input.schedule,
    message: '总结进度', conversation_id: 'session-a', conversation_title: '项目 A',
    created_by: 'user', execution_mode: 'existing',
  });
});

test('current task metadata is searchable without the removed agent_config projection', () => {
  const row: CronJob = {
    cron_job_id: 'job-a', name: '日报', enabled: true, schedule: { kind: 'every', every_ms: 60_000 },
    message: '总结进度', execution_mode: 'existing', state: { run_count: 0 },
    metadata: {
      created_by: 'user', created_at: 1, updated_at: 2, clear_context_each_run: true,
      agent_selection: { kind: 'template', template_key: 'coding.codex' },
      agent_label: '项目助手', model: { provider_id: 'provider-a', model: 'chat-model' },
    },
  };
  for (const query of ['coding.codex', '项目助手', 'provider-a', 'chat-model']) {
    expect(filterCronJobs([row], query, 'all')).toEqual([row]);
  }
});
