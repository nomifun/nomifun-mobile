/**
 * Wire types for `nomifun-cron` (定时任务).
 *
 * Mirrors `crates/backend/nomifun-api-types/src/cron.rs`. Both request DTOs are
 * `#[serde(deny_unknown_fields)]` on the server, so the payload builders in
 * `./api.ts` send exactly the documented keys — an extra field is a 400.
 */

export type CronRunStatus = 'ok' | 'error' | 'skipped' | 'missed';

/** `execution_mode` is immutable after creation. */
export type CronExecutionMode = 'existing' | 'new_conversation';

export type CronSchedule =
  | { kind: 'cron'; expr: string; tz?: string; description?: string }
  | { kind: 'every'; every_ms: number; description?: string }
  | { kind: 'at'; at_ms: number; description?: string };

export type CronAgentSelection =
  | { kind: 'preset'; preset_id: string }
  | { kind: 'template'; template_key: string };

export interface CronJobMetadata {
  /** Absent until the backend materializes the first conversation. */
  conversation_id?: string;
  conversation_title?: string;
  created_by: 'user' | 'agent' | string;
  created_at: number;
  updated_at: number;
  agent_selection?: CronAgentSelection;
  model?: { provider_id: string; model: string };
  agent_label?: string;
  clear_context_each_run: boolean;
}

export interface CronJobState {
  next_run_at_ms?: number;
  last_run_at_ms?: number;
  last_status?: CronRunStatus | string;
  last_error?: string;
  run_count: number;
  configuration_error?: string;
}

export interface CronJob {
  cron_job_id: string;
  name: string;
  description?: string;
  enabled: boolean;
  schedule: CronSchedule;
  /** The prompt handed to the agent on every trigger. */
  message: string;
  execution_mode: CronExecutionMode | string;
  metadata: CronJobMetadata;
  state: CronJobState;
}

/** One recorded run. The server keeps only the latest 7 per job. */
export interface CronJobRun {
  cron_job_run_id: string;
  cron_job_id: string;
  executed_at_ms: number;
  status: CronRunStatus | string;
  conversation_id?: string;
}

/** Exactly the keys `UpdateCronJobRequest` accepts (minus the ones we never send). */
export interface CronJobUpdate {
  name?: string;
  description?: string;
  enabled?: boolean;
  schedule?: CronSchedule;
  message?: string;
  conversation_title?: string;
}

/** Exactly the keys `CreateCronJobRequest` accepts that mobile ever sends. */
export interface CronJobCreate {
  name: string;
  description?: string;
  schedule: CronSchedule;
  message: string;
  conversation_id?: string;
  conversation_title?: string;
  created_by: 'user';
  execution_mode: CronExecutionMode;
}

/** Minimal projection of `GET /api/agent-sessions` used by the create picker. */
export interface CronConversationOption {
  conversation_id: string;
  name: string;
  type: string;
  modified_at: number;
}
